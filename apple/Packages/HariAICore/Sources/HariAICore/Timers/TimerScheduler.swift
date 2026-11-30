// Built by Hari - MIT License
import Foundation

public struct HariTimer: Codable, Equatable, Sendable, Identifiable {
    public enum State: String, Codable, Sendable { case running, ringing }
    public var id: String
    public var label: String
    public var seconds: Int
    public var startedAt: Date
    /// Wall-clock moment it goes off. Comparing against the clock (not counting seconds) is what lets it survive sleep.
    public var endsAt: Date
    public var state: State
}

public enum TimerError: Error, Equatable, Sendable {
    case invalidSeconds
    case tooMany
    case notFound
    case ambiguous([String])
    var message: String {
        switch self {
        case .invalidSeconds: return "A timer must be between 1 second and 24 hours."
        case .tooMany: return "Too many timers are running."
        case .notFound: return "No such timer."
        case .ambiguous(let names): return "Which timer? " + names.joined(separator: ", ") + "."
        }
    }
}

/// Plays the ringing sound until told to stop. Apple: looping AVAudioPlayer.
public protocol TimerAlarm: Sendable {
    func startRinging(_ timer: HariTimer)
    func stopRinging(id: String)
}

/// A system notification as a backup in case the app is not running when the timer ends.
public protocol TimerBackupNotifier: Sendable {
    func schedule(_ timer: HariTimer)
    func cancel(id: String)
}

public protocol TimerPersistence: Sendable {
    func load() -> [HariTimer]
    func save(_ timers: [HariTimer])
}

public struct NoTimerAlarm: TimerAlarm {
    public init() {}
    public func startRinging(_ timer: HariTimer) {}
    public func stopRinging(id: String) {}
}
public struct NoTimerNotifier: TimerBackupNotifier {
    public init() {}
    public func schedule(_ timer: HariTimer) {}
    public func cancel(id: String) {}
}

public final class MemoryTimerPersistence: TimerPersistence, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [HariTimer] = []
    public init() {}
    public func load() -> [HariTimer] { lock.lock(); defer { lock.unlock() }; return stored }
    public func save(_ timers: [HariTimer]) { lock.lock(); stored = timers; lock.unlock() }
}

/// timers.json in the app support folder. Contains only labels and times.
public struct FileTimerPersistence: TimerPersistence {
    public let url: URL
    public init(url: URL) { self.url = url }
    public func load() -> [HariTimer] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        let d = JSONDecoder(); d.dateDecodingStrategy = .secondsSince1970
        return (try? d.decode([HariTimer].self, from: data)) ?? []
    }
    public func save(_ timers: [HariTimer]) {
        let e = JSONEncoder(); e.dateEncodingStrategy = .secondsSince1970
        guard let data = try? e.encode(timers) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }
}

/// Wall-clock timers. A timer is "due" when `clock() >= endsAt`, so sleeping the Mac or relaunching the app
/// cannot make it late by more than the time it was asleep. Once due it rings until `dismiss`/`cancel`.
/// Call `wake()` when the system wakes and `restore()` once at launch.
public actor TimerScheduler {
    public static let maxSeconds = 86_400
    public static let maxActive = 20

    private var timers: [HariTimer] = []
    private let clock: @Sendable () -> Date
    private let alarm: TimerAlarm
    private let notifier: TimerBackupNotifier
    private let persistence: TimerPersistence
    private let makeID: @Sendable () -> String
    private let autoPoll: Bool
    private var loop: Task<Void, Never>?
    private var onRing: (@Sendable (HariTimer) -> Void)?

    public init(clock: @escaping @Sendable () -> Date = { Date() }, alarm: TimerAlarm = NoTimerAlarm(),
                notifier: TimerBackupNotifier = NoTimerNotifier(), persistence: TimerPersistence = MemoryTimerPersistence(),
                makeID: @escaping @Sendable () -> String = { String(UUID().uuidString.prefix(8)).lowercased() },
                autoPoll: Bool = true) {
        self.clock = clock; self.alarm = alarm; self.notifier = notifier
        self.persistence = persistence; self.makeID = makeID; self.autoPoll = autoPoll
    }

    /// Called whenever a timer starts ringing (the app can show a banner or speak).
    public func setOnRing(_ f: (@Sendable (HariTimer) -> Void)?) { onRing = f }

    @discardableResult
    public func start(seconds: Int, label: String? = nil) throws -> HariTimer {
        guard (1...Self.maxSeconds).contains(seconds) else { throw TimerError.invalidSeconds }
        guard timers.count < Self.maxActive else { throw TimerError.tooMany }
        let now = clock()
        let cleaned = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let t = HariTimer(id: makeID(), label: cleaned.isEmpty ? "Timer" : String(cleaned.prefix(100)), seconds: seconds,
                          startedAt: now, endsAt: now.addingTimeInterval(Double(seconds)), state: .running)
        timers.append(t)
        persistence.save(timers)
        notifier.schedule(t)
        ensureLoop()
        return t
    }

    public func now() -> Date { clock() }

    public func list() -> [HariTimer] { timers.sorted { $0.endsAt < $1.endsAt } }

    /// Cancel a running timer or silence a ringing one. Pick by id or label; with neither, works if only one exists.
    @discardableResult
    public func cancel(id: String? = nil, label: String? = nil) throws -> HariTimer {
        let target = try resolve(id: id, label: label)
        remove(target)
        return target
    }

    /// Silence every ringing timer. Returns how many.
    @discardableResult
    public func dismissAllRinging() -> Int {
        let ringing = timers.filter { $0.state == .ringing }
        for t in ringing { remove(t) }
        return ringing.count
    }

    /// Fire everything that is due. Returns the timers that started ringing now.
    @discardableResult
    public func tick() -> [HariTimer] {
        let now = clock()
        var fired: [HariTimer] = []
        for i in timers.indices where timers[i].state == .running && timers[i].endsAt <= now {
            timers[i].state = .ringing
            fired.append(timers[i])
        }
        if !fired.isEmpty {
            persistence.save(timers)
            for t in fired { alarm.startRinging(t); onRing?(t) }
        }
        return fired
    }

    /// The system woke up: check straight away instead of waiting for the next poll.
    public func wake() { tick(); ensureLoop() }

    /// Launch: load saved timers, ring any that ended while the app was closed, resume the rest.
    public func restore() {
        let now = clock()
        // The saved file is only trusted after a check: sane seconds, a end time no further out than the longest timer,
        // at most `maxActive` entries, no duplicate ids.
        var seen = Set<String>()
        timers = persistence.load().filter { t in
            guard (1...Self.maxSeconds).contains(t.seconds), !t.id.isEmpty, seen.insert(t.id).inserted else { return false }
            return t.endsAt.timeIntervalSince(now) <= Double(Self.maxSeconds) + 60
        }
        if timers.count > Self.maxActive { timers = Array(timers.prefix(Self.maxActive)) }
        for t in timers {
            if t.state == .ringing { alarm.startRinging(t) } else if t.endsAt > now { notifier.schedule(t) }
        }
        tick()
        ensureLoop()
    }

    public func nextDue() -> Date? { timers.filter { $0.state == .running }.map(\.endsAt).min() }

    public func stop() { loop?.cancel(); loop = nil }

    // MARK: internals

    private func resolve(id: String?, label: String?) throws -> HariTimer {
        if let id, let t = timers.first(where: { $0.id == id }) { return t }
        if let label = label?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !label.isEmpty {
            let hits = timers.filter { $0.label.lowercased() == label }
            let pool = hits.isEmpty ? timers.filter { $0.label.lowercased().contains(label) } : hits
            if pool.count == 1 { return pool[0] }
            if pool.count > 1 { throw TimerError.ambiguous(pool.map { "\($0.label) (\($0.id))" }) }
            throw TimerError.notFound
        }
        if id != nil { throw TimerError.notFound }
        let ringing = timers.filter { $0.state == .ringing }
        if ringing.count == 1 { return ringing[0] }
        if timers.count == 1 { return timers[0] }
        if timers.isEmpty { throw TimerError.notFound }
        throw TimerError.ambiguous(list().map { "\($0.label) (\($0.id))" })
    }

    private func remove(_ t: HariTimer) {
        timers.removeAll { $0.id == t.id }
        if t.state == .ringing { alarm.stopRinging(id: t.id) }
        notifier.cancel(id: t.id)
        persistence.save(timers)
    }

    private func ensureLoop() {
        guard autoPoll, loop == nil, nextDue() != nil else { return }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                guard let pause = await self.step() else { return }
                try? await Task.sleep(nanoseconds: UInt64(pause * 1_000_000_000))
            }
        }
    }

    /// One poll. Returns seconds to sleep, or nil when nothing is left to wait for (the loop ends).
    private func step() -> Double? {
        tick()
        guard let next = nextDue() else { loop = nil; return nil }
        // Never sleep long: a sleeping Mac stops the sleep clock, so re-check the wall clock often.
        return min(5, max(0.2, next.timeIntervalSince(clock())))
    }
}

public enum DurationText {
    /// "90" -> "1 minute 30 seconds". Short, for speaking.
    public static func spoken(_ seconds: Int) -> String {
        let h = seconds / 3600, m = (seconds % 3600) / 60, s = seconds % 60
        var parts: [String] = []
        if h > 0 { parts.append("\(h) hour" + (h == 1 ? "" : "s")) }
        if m > 0 { parts.append("\(m) minute" + (m == 1 ? "" : "s")) }
        if s > 0 { parts.append("\(s) second" + (s == 1 ? "" : "s")) }
        return parts.isEmpty ? "0 seconds" : parts.joined(separator: " ")
    }
}
