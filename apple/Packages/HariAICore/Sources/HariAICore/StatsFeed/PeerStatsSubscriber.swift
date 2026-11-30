// Built by Hari - MIT License
import Foundation

/// The encrypted sync session to one connected PC, as the stats feed needs it. `recv` waits as long as it takes and
/// throws when the session is gone.
public protocol StatsSession: Sendable {
    func send(_ v: JSONValue) async throws
    func recv() async throws -> JSONValue
    func close() async
}

/// Wraps the existing SecureChannel (sync-protocol.md section 6).
public final class SecureChannelStatsSession: StatsSession, @unchecked Sendable {
    private let channel: SecureChannel
    private let conn: FramedConnection
    public init(channel: SecureChannel, conn: FramedConnection) { self.channel = channel; self.conn = conn }
    public func send(_ v: JSONValue) async throws { try await channel.send(v) }
    /// One long wait, no retry loop. A PC without PC Manager sends nothing for a long time, and that is normal: the
    /// watchdog turns the silence into stale and offline. The timeout closes the connection (NWFramedConnection does
    /// that itself, MemoryConnection stores it as the permanent error), so retrying would only spin on a dead link.
    /// 7 days is long enough to count as "never", short enough to avoid overflow in the nanosecond conversion.
    public func recv() async throws -> JSONValue { try await channel.recv(timeout: 7 * 24 * 3600) }
    public func close() async { conn.close() }
}

public enum StatsTiming {
    public static let liveIntervalMs = 5000
    public static let idleIntervalMs = 30000
    public static let offlineAfter: TimeInterval = 60
    public static let staleAfterIntervals = 2.0
}

/// Subscribes to one PC's feed, keeps the store current and judges staleness.
/// Lifecycle: `start()` sends stats-sub, `run()` reads until the session ends, `setMode` sends stats-mode,
/// `stop()` sends stats-unsub. `evaluate()` is the watchdog; `run(tick:)` calls it every `tick` seconds.
public actor PeerStatsSubscriber {
    public let deviceID: String
    private let session: StatsSession
    private let store: PeerStatsStore
    private let clock: @Sendable () -> Date
    private var mode: StatsMode
    private var subscribedAt: Date?
    private var lastSeq = 0
    private var terminal = false      // refused or ended: no more watchdog changes
    private var stopped = false

    public init(deviceID: String, session: StatsSession, store: PeerStatsStore,
                mode: StatsMode = .live, clock: @escaping @Sendable () -> Date = { Date() }) {
        self.deviceID = deviceID; self.session = session; self.store = store; self.mode = mode; self.clock = clock
    }

    public func start() async throws {
        subscribedAt = clock()
        store.update(deviceID) { $0.link = .connecting; $0.mode = mode; $0.intervalMs = nil }
        try await session.send(StatsMessage.sub(mode).json)
    }

    /// Dock became active (live) or idle. Only sends when it changes.
    public func setMode(_ m: StatsMode) async throws {
        guard m != mode, !terminal, !stopped else { return }
        mode = m
        store.update(deviceID) { $0.mode = m }
        try await session.send(StatsMessage.mode(m).json)
    }

    /// Ask the PC to stop, then close. The store entry stays (as ended/unsub) until `StatsManager` drops it.
    public func stop() async {
        guard !stopped else { return }
        stopped = true
        if !terminal { try? await session.send(StatsMessage.unsub.json) }
        terminal = true
        store.update(deviceID) { $0.link = .ended(.unsub) }
        await session.close()
    }

    /// Read until the session closes. A refused/malformed message never changes the last good snapshot.
    public func run(tick: TimeInterval? = 1) async {
        var watchdog: Task<Void, Never>?
        if let tick = tick {
            watchdog = Task { [weak self] in
                let seconds = tick.isNaN ? 1 : min(max(tick, 0.05), 3600)    // never a trap for 0, negative or NaN
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                    if Task.isCancelled { break }
                    await self?.evaluate()
                }
            }
        }
        while !stopped {
            guard let raw = try? await session.recv() else { break }
            handle(raw)
        }
        watchdog?.cancel()
        sessionClosed()
    }

    /// Apply one inbound message (public for tests and for a hub that already demultiplexes).
    public func handle(_ raw: JSONValue) {
        guard let msg = try? StatsMessage.decode(raw) else { return }   // refused: ignored, state untouched
        let now = clock()
        switch msg {
        case .stats(let s):
            guard !terminal, s.seq > lastSeq else { return }            // replay / reorder
            lastSeq = s.seq
            store.update(deviceID) { $0.latest = s; $0.receivedAt = now; $0.link = .live }
        case .reply(let r):
            if r.ok {
                store.update(deviceID) { d in
                    d.intervalMs = r.intervalMs
                    if let p = r.pcm { d.pcmPresent = p }
                }
            } else {
                terminal = true
                store.update(deviceID) { $0.link = .refused(r.code ?? .bad_request) }
            }
        case .event(let e):
            store.update(deviceID) { $0.pcmPresent = (e == .pcm_present) }
        case .end(let reason):
            terminal = true
            store.update(deviceID) { $0.link = .ended(reason) }
        case .sub, .mode, .unsub:
            break                                                        // hub -> PC only
        }
    }

    /// Live -> stale after 2 missed intervals, -> offline after 60 s. Silence before the first snapshot counts from
    /// subscribe time. Any fresh snapshot brings the link back to live.
    public func evaluate() {
        guard !terminal, !stopped else { return }
        let now = clock()
        let since = store.device(deviceID)?.receivedAt ?? subscribedAt ?? now
        let silence = now.timeIntervalSince(since)
        let intervalMs = store.device(deviceID)?.intervalMs ?? (mode == .live ? StatsTiming.liveIntervalMs : StatsTiming.idleIntervalMs)
        let staleAt = min(Double(intervalMs) / 1000 * StatsTiming.staleAfterIntervals, StatsTiming.offlineAfter)
        let hasSnapshot = store.device(deviceID)?.latest != nil
        store.update(deviceID) { d in
            if silence >= StatsTiming.offlineAfter { d.link = .offline }
            else if silence > staleAt { d.link = .stale }
            else if hasSnapshot { d.link = .live }
        }
    }

    private func sessionClosed() {
        guard !terminal else { return }
        terminal = true
        store.update(deviceID) { $0.link = .offline }
    }
}

/// One subscriber per connected PC. The hub calls `deviceConnected` when a PC's session is up and
/// `deviceDisconnected` when it goes away; a PC that comes back gets a fresh subscription (seq restarts at 1).
public actor StatsManager {
    public nonisolated let store: PeerStatsStore
    private var subs: [String: PeerStatsSubscriber] = [:]
    private var tasks: [String: Task<Void, Never>] = [:]
    private var mode: StatsMode = .live
    private let clock: @Sendable () -> Date

    public init(store: PeerStatsStore = PeerStatsStore(), clock: @escaping @Sendable () -> Date = { Date() }) {
        self.store = store; self.clock = clock
    }

    public func deviceConnected(_ id: String, session: StatsSession, tick: TimeInterval? = 1) async {
        await deviceDisconnected(id, drop: false)
        let sub = PeerStatsSubscriber(deviceID: id, session: session, store: store, mode: mode, clock: clock)
        subs[id] = sub
        do { try await sub.start() } catch {
            await session.close()                                  // do not leak the connection
            if subs[id] === sub { subs[id] = nil; store.update(id) { $0.link = .offline } }   // never clobber a newer subscriber
            return
        }
        guard subs[id] === sub else { await sub.stop(); return }   // a newer deviceConnected replaced us while we were starting
        tasks[id] = Task { await sub.run(tick: tick) }
    }

    public func deviceDisconnected(_ id: String, drop: Bool = true) async {
        tasks[id]?.cancel(); tasks[id] = nil
        if let s = subs[id] { await s.stop(); subs[id] = nil }
        if drop { store.remove(id) }
    }

    /// Dock active (live) or idle: applies to every connected PC and to PCs that connect later.
    public func setMode(_ m: StatsMode) async {
        mode = m
        for s in subs.values { try? await s.setMode(m) }
    }

    public func connectedDevices() -> [String] { Array(subs.keys).sorted() }
}
