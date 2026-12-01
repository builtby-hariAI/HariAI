// Built by Hari - MIT License
import Foundation
#if canImport(Network)

struct HubReject: Error { let status: Int; let code: HubErrorCode }
import Network

/// The Mac's front door for the hub: NWListener bound to the Tailscale address only (plus private LAN addresses only when
/// LAN mode is on, never a wildcard). Each connection is one HTTP request; `HubCore` decides everything.
/// Not compiled on Windows. Reviewed against SyncService's listener; build and test on the Mac (docs/handoff/home-hub.md).
public final class HubListener: @unchecked Sendable {
    public typealias StatusProvider = @Sendable () async throws -> TailscaleStatus

    private let core: HubCore
    private let port: UInt16
    private let lanMode: Bool
    private let lanAddresses: @Sendable () -> [String]
    private let tailscaleStatus: StatusProvider
    private let queue = DispatchQueue(label: "hariai.hub")
    private let lock = NSLock()
    private var listeners: [NWListener] = []
    public private(set) var boundAddresses: [String] = []
    private let limiter = HubConnectionLimiter()
    private var backoff = HubRestartBackoff()
    private var stopped = true
    private var restartTask: Task<Void, Never>?
    private var startInFlight = false
    /// Called on every status change (ready, restarting, failed, stopped) so Settings can show it.
    public var onStatus: (@Sendable (HubListenerStatus) -> Void)?

    public init(core: HubCore, port: UInt16 = HubLimits.defaultPort, lanMode: Bool = false,
                lanAddresses: @escaping @Sendable () -> [String] = { [] }, tailscaleStatus: @escaping StatusProvider) {
        self.core = core; self.port = port; self.lanMode = lanMode; self.lanAddresses = lanAddresses; self.tailscaleStatus = tailscaleStatus
    }

    #if os(macOS)
    public convenience init(core: HubCore, port: UInt16 = HubLimits.defaultPort, lanMode: Bool = false) {
        self.init(core: core, port: port, lanMode: lanMode, tailscaleStatus: { try await Tailscale.status() })
    }
    #endif

    /// Throws `SyncError.tailscaleNotRunning` when Tailscale is off: the hub then simply does not start.
    public func start() async throws {
        // two concurrent start() calls must not double-bind
        let go: Bool = lock.withLock {
            if !listeners.isEmpty || startInFlight { return false }
            startInFlight = true; stopped = false
            return true
        }
        if !go { return }
        defer { lock.withLock { startInFlight = false } }
        try await startListeners()
    }

    private func startListeners() async throws {
        let addresses = try HubAddress.bindAddresses(status: try await tailscaleStatus(), lanMode: lanMode, lanAddresses: lanAddresses())
        guard let p = NWEndpoint.Port(rawValue: port) else { throw SyncError.noAddress }
        var started: [NWListener] = []
        do {
            for host in addresses {
                let params = NWParameters.tcp
                params.requiredLocalEndpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: p)
                let l = try NWListener(using: params)
                l.newConnectionHandler = { [weak self] conn in self?.accept(conn) }
                try await ready(l)
                started.append(l)
                // After ready, a failed or waiting listener (address gone, Tailscale restarted) triggers a restart with backoff.
                l.stateUpdateHandler = { [weak self, weak l] state in
                    guard let self, let l else { return }
                    switch state {
                    case .failed, .waiting: self.listenerLost(l)
                    default: break
                    }
                }
            }
        } catch {
            started.forEach { $0.cancel() }
            throw error
        }
        lock.withLock { listeners = started; boundAddresses = addresses }
        await core.setBound(addresses, port: port)
        onStatus?(.ready(addresses))
    }

    public func stop() {
        lock.lock(); stopped = true; let all = listeners; listeners = []; boundAddresses = []
        let t = restartTask; restartTask = nil; lock.unlock()
        t?.cancel()
        all.forEach { $0.cancel() }
        onStatus?(.stopped)
    }

    private func listenerLost(_ l: NWListener) {
        lock.lock()
        guard !stopped, restartTask == nil, listeners.contains(where: { $0 === l }) else { lock.unlock(); return }
        let all = listeners; listeners = []; boundAddresses = []
        restartTask = Task { [weak self] in await self?.restartLoop() }
        lock.unlock()
        all.forEach { $0.cancel() }
    }

    private func restartLoop() async {
        while !Task.isCancelled {
            let (next, attempt) = lock.withLock { () -> (TimeInterval?, Int) in let n = backoff.next(); return (n, backoff.attempt) }
            guard let delay = next else {
                onStatus?(.failed("the network address did not come back"))
                finishRestart()
                return
            }
            onStatus?(.restarting(attempt: attempt, inSeconds: delay))
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            if Task.isCancelled { return }
            do {
                try await startListeners()
                lock.withLock { backoff.reset() }
                finishRestart()
                return
            } catch { continue }
        }
    }

    private func finishRestart() { lock.lock(); restartTask = nil; lock.unlock() }

    private func ready(_ l: NWListener) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            let gate = NSLock(); var done = false
            l.stateUpdateHandler = { state in
                gate.lock(); defer { gate.unlock() }
                guard !done else { return }
                switch state {
                case .ready: done = true; cont.resume()
                case .failed(let e): done = true; cont.resume(throwing: e)
                case .cancelled: done = true; cont.resume(throwing: SyncError.closed)
                default: break
                }
            }
            l.start(queue: queue)
        }
    }

    // MARK: one connection

    private static func remoteAddress(_ c: NWConnection) -> String {
        guard case .hostPort(let host, _) = c.endpoint else { return "" }
        var s = "\(host)"
        if let pct = s.firstIndex(of: "%") { s = String(s[..<pct]) }   // IPv6 scope id
        return s
    }

    private func accept(_ conn: NWConnection) {
        let remote = Self.remoteAddress(conn)
        // Too many open connections (in total or from one address): close at once, answer nothing.
        guard limiter.acquire(remote) else { conn.cancel(); return }
        let idle = HubIdleWatch()
        let requestRead = HubFlag()
        let limiter = self.limiter
        let work = Task { [core] in
            defer { conn.cancel(); limiter.release(remote) }
            guard let req = await Self.readRequest(conn, remote: remote, idle: idle) else { return }
            requestRead.set()
            idle.setLimit(HubTimeouts.streamIdle)
            switch req {
            case .failure(let reject):
                let (status, code) = (reject.status, reject.code)
                await Self.send(conn, HubHTTP.serialize(status: status, body: HubJSON.error(code)), final: true)
            case .success(let request):
                switch await core.handle(request) {
                case .drop: return
                case .json(let status, let body, let headers):
                    await Self.send(conn, HubHTTP.serialize(status: status, body: body, headers: headers), final: true)
                case .stream(let lines):
                    guard await Self.send(conn, HubHTTP.streamHead(), final: false) else { return }
                    for await line in lines {
                        // A phone that went away makes the send fail; leaving the loop cancels the model.
                        if Task.isCancelled { return }
                        guard await Self.send(conn, Data(line.utf8), final: false) else { return }
                        idle.touch()
                    }
                }
            }
        }
        conn.stateUpdateHandler = { state in
            switch state { case .failed, .cancelled: work.cancel(); default: break }
        }
        conn.start(queue: queue)
        // A slow or silent client must not hold a connection open: 30 s idle while reading, 120 s without a streamed line, 10 min total.
        // Slow-loris: the 15 s read deadline is enforced by a timer that closes the socket, because a receive that never
        // returns would never get to check a deadline inside the read loop.
        queue.asyncAfter(deadline: .now() + HubTimeouts.requestRead) {
            if !requestRead.isSet { work.cancel(); conn.cancel() }
        }
        func watch() {
            queue.asyncAfter(deadline: .now() + 5) {
                if idle.expired() { work.cancel(); conn.cancel(); return }
                if conn.state != .cancelled { watch() }
            }
        }
        watch()
    }

    private static func readRequest(_ conn: NWConnection, remote: String, idle: HubIdleWatch) async -> Result<HubRequest, HubReject>? {
        var buffer = Data()
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline, !Task.isCancelled {
            switch HubHTTP.parse(buffer, remoteAddress: remote) {
            case .request(let r): return .success(r)
            case .reject(let status, let code): return .failure(HubReject(status: status, code: code))
            case .needMore: break
            }
            guard let chunk = await receive(conn) else { return nil }
            idle.touch()
            buffer.append(chunk)
        }
        return nil
    }

    private static func receive(_ conn: NWConnection) async -> Data? {
        await withCheckedContinuation { (cont: CheckedContinuation<Data?, Never>) in
            conn.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { data, _, isComplete, error in
                if let data, !data.isEmpty { cont.resume(returning: data) }
                else { cont.resume(returning: nil); _ = (isComplete, error) }
            }
        }
    }

    @discardableResult
    private static func send(_ conn: NWConnection, _ data: Data, final: Bool) async -> Bool {
        await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
            conn.send(content: data, contentContext: final ? .finalMessage : .defaultMessage, isComplete: final,
                      completion: .contentProcessed { cont.resume(returning: $0 == nil) })
        }
    }
}
#endif
