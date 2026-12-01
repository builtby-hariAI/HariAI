// Built by Hari - MIT License
import Foundation

/// Commute time for the dock and the briefing. Only the numbers below ever leave a source; the origin and
/// destination addresses live in `CommuteSettings`, stay on this device, and are never part of this value.
public struct CommuteETA: Equatable, Sendable, Codable {
    /// Expected drive time now. nil means there is no data.
    public var minutes: Int?
    /// Drive time with typical traffic, when the source can say.
    public var typicalMinutes: Int?
    /// Short words from the source, such as "Heavy traffic". Optional.
    public var delayText: String?
    public var updatedAt: Date?

    public init(minutes: Int? = nil, typicalMinutes: Int? = nil, delayText: String? = nil, updatedAt: Date? = nil) {
        self.minutes = minutes; self.typicalMinutes = typicalMinutes; self.delayText = delayText; self.updatedAt = updatedAt
    }

    public static let notConnectedText = "Not connected"
    public static let none = CommuteETA()
    public var hasData: Bool { minutes != nil && updatedAt != nil }

    /// Older than this is shown as stale (the cache refreshes every 5 minutes, so 15 is three misses).
    public static let staleAfter: TimeInterval = 15 * 60

    public func isStale(now: Date) -> Bool {
        guard let u = updatedAt else { return false }
        return now.timeIntervalSince(u) > Self.staleAfter
    }

    /// "18 min, 6 min longer than usual" / "18 min, usual traffic" / "Stale, 18 min" / "Not connected".
    public func text(now: Date) -> String {
        guard let m = minutes, hasData else { return Self.notConnectedText }
        var out = "\(max(0, m)) min"
        if isStale(now: now) { return "Stale, " + out }
        if let t = typicalMinutes {
            let d = m - t
            if d >= 2 { out += ", \(d) min longer than usual" }
            else if d <= -2 { out += ", \(-d) min faster than usual" }
            else { out += ", usual traffic" }
        } else if let w = delayText, !w.isEmpty {
            out += ", " + w
        }
        return out
    }
}

public protocol CommuteSource: Sendable {
    /// Never throws and never returns an invented number: no data is `CommuteETA.none`.
    func current() async -> CommuteETA
}

/// Fixed answer, for tests, previews and the Windows build.
public struct StubCommuteSource: CommuteSource {
    public var eta: CommuteETA
    public init(_ eta: CommuteETA = .none) { self.eta = eta }
    public func current() async -> CommuteETA { eta }
}

/// Origin and destination. Device-only: held in `CommuteSettingsStore`, never put in a sync payload,
/// the hub hello, a log line or a hard-coded default.
public struct CommuteSettings: Codable, Equatable, Sendable {
    public var enabled: Bool = false
    public var origin: String = ""
    public var destination: String = ""
    public init(enabled: Bool = false, origin: String = "", destination: String = "") {
        self.enabled = enabled; self.origin = origin; self.destination = destination
    }
    public var isConfigured: Bool {
        enabled && !origin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !destination.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// Reads and writes `CommuteSettings` in one local file the caller chooses (outside any synced folder).
public final class CommuteSettingsStore: @unchecked Sendable {
    private let url: URL
    private let lock = NSLock()
    public init(fileURL: URL) { url = fileURL }

    public func load() -> CommuteSettings {
        lock.lock(); defer { lock.unlock() }
        guard let d = try? Data(contentsOf: url), let s = try? JSONDecoder().decode(CommuteSettings.self, from: d) else { return CommuteSettings() }
        return s
    }

    public func save(_ s: CommuteSettings) {
        lock.lock(); defer { lock.unlock() }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let d = try? JSONEncoder().encode(s) { try? d.write(to: url, options: .atomic) }
    }
}

/// Wraps a source: answers from cache for 5 minutes, and after a failed (no data) answer waits a minute
/// before asking again, so a dock redraw loop can never hammer the map service.
public actor CachedCommuteSource: CommuteSource {
    public static let ttl: TimeInterval = 5 * 60
    public static let retryAfterFailure: TimeInterval = 60

    private let base: CommuteSource
    private let clock: @Sendable () -> Date
    private var cached: CommuteETA = .none
    private var lastAsk: Date?
    private var lastAskFailed = false
    public private(set) var upstreamCalls = 0

    public init(_ base: CommuteSource, clock: @escaping @Sendable () -> Date = { Date() }) {
        self.base = base; self.clock = clock
    }

    public func current() async -> CommuteETA {
        let now = clock()
        if let last = lastAsk {
            let wait = lastAskFailed ? Self.retryAfterFailure : Self.ttl
            if now.timeIntervalSince(last) < wait { return cached }
        }
        lastAsk = now
        upstreamCalls += 1
        let fresh = await base.current()
        if fresh.hasData { cached = fresh; lastAskFailed = false }
        else { lastAskFailed = true }   // keep the older cached value; it ages into "Stale" by itself
        return cached
    }
}

public enum CommuteTypical {
    /// The next Monday to Friday after `date`, at the same wall-clock time (Friday, Saturday and Sunday give
    /// Monday). Whole days are added with the calendar, so a daylight saving change does not move the clock time.
    public static func nextWeekday(after date: Date, calendar: Calendar = .current) -> Date {
        var d = date
        for _ in 0..<7 {
            d = calendar.date(byAdding: .day, value: 1, to: d) ?? d.addingTimeInterval(86_400)
            let wd = calendar.component(.weekday, from: d)   // 1 = Sunday ... 7 = Saturday
            if wd != 1 && wd != 7 { break }
        }
        return d
    }
}
