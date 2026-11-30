// Built by Hari - MIT License
import Foundation

/// Portable pieces of the hub listener's hardening, so they are tested on Windows. HubListener (Network.framework, Mac only) uses them.
public enum HubTimeouts {
    /// A client that sends nothing for this long while we read its request is dropped.
    /// The whole request (head and body) must arrive within this long, however slowly the bytes trickle in.
    public static let requestRead: TimeInterval = 15
    public static let readIdle: TimeInterval = 30
    /// While streaming an answer, no line for this long (the model is silent or the phone is gone) ends the connection.
    public static let streamIdle: TimeInterval = 120
    /// Hard cap for one connection, whatever happens.
    public static let hardCap: TimeInterval = 600
}

/// A thread-safe one-way flag ("the request has been read").
public final class HubFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var on = false
    public init() {}
    public func set() { lock.lock(); on = true; lock.unlock() }
    public var isSet: Bool { lock.lock(); defer { lock.unlock() }; return on }
}

public enum HubConnectionLimits {
    /// Open connections in total (each one is a single HTTP request). Tailnet devices are few; this stops a flood.
    public static let maxOpen = 16
    public static let maxOpenPerAddress = 6
}

/// Counts open connections, in total and per remote address. `acquire` returns false when a limit is reached (the caller closes the socket).
public final class HubConnectionLimiter: @unchecked Sendable {
    private let lock = NSLock()
    private var total = 0
    private var perAddress: [String: Int] = [:]
    public let maxOpen: Int
    public let maxPerAddress: Int

    public init(maxOpen: Int = HubConnectionLimits.maxOpen, maxPerAddress: Int = HubConnectionLimits.maxOpenPerAddress) {
        self.maxOpen = maxOpen; self.maxPerAddress = maxPerAddress
    }

    public func acquire(_ address: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard total < maxOpen, perAddress[address, default: 0] < maxPerAddress else { return false }
        total += 1; perAddress[address, default: 0] += 1
        return true
    }

    public func release(_ address: String) {
        lock.lock(); defer { lock.unlock() }
        guard let n = perAddress[address], n > 0 else { return }
        total = max(0, total - 1)
        if n == 1 { perAddress[address] = nil } else { perAddress[address] = n - 1 }
    }

    public var open: Int { lock.lock(); defer { lock.unlock() }; return total }
}

/// Idle tracking for one connection: `touch()` on every byte in or out; `expired` once nothing happened for `limit` seconds.
public final class HubIdleWatch: @unchecked Sendable {
    private let lock = NSLock()
    private var last: Date
    private var limit: TimeInterval
    private let started: Date
    private let hardCap: TimeInterval

    public init(limit: TimeInterval = HubTimeouts.readIdle, hardCap: TimeInterval = HubTimeouts.hardCap, now: Date = Date()) {
        self.limit = limit; self.hardCap = hardCap; last = now; started = now
    }

    public func touch(now: Date = Date()) { lock.lock(); last = now; lock.unlock() }
    public func setLimit(_ seconds: TimeInterval, now: Date = Date()) { lock.lock(); limit = seconds; last = now; lock.unlock() }

    public func expired(now: Date = Date()) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return now.timeIntervalSince(last) >= limit || now.timeIntervalSince(started) >= hardCap
    }
}

/// Restart delays for a listener that failed after it was ready: 1, 2, 4, 8, 16, 30 s, then it gives up (status = failed).
public struct HubRestartBackoff: Sendable, Equatable {
    public static let delays: [TimeInterval] = [1, 2, 4, 8, 16, 30]
    public private(set) var attempt = 0
    public init() {}
    /// The next delay, or nil when the attempts are used up.
    public mutating func next() -> TimeInterval? {
        guard attempt < Self.delays.count else { return nil }
        defer { attempt += 1 }
        return Self.delays[attempt]
    }
    /// Call once the listener is ready again.
    public mutating func reset() { attempt = 0 }
}

public enum HubListenerStatus: Equatable, Sendable {
    case stopped
    case ready([String])
    case restarting(attempt: Int, inSeconds: Double)
    case failed(String)

    /// One line for Settings > Devices.
    public var line: String {
        switch self {
        case .stopped: return "Home hub is off."
        case .ready(let a): return "Home hub is listening on \(a.joined(separator: ", "))."
        case .restarting(let n, let s): return "Home hub lost its network address. Trying again in \(Int(s)) s (attempt \(n))."
        case .failed(let why): return "Home hub stopped: \(why). Turn Devices off and on to retry."
        }
    }
}
