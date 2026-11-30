// Built by Hari - MIT License
import Foundation

/// Where HariAI keeps its files. Matches the layout in the master plan:
/// ~/Library/Application Support/BuiltByHari/HariAI/
public struct AppPaths: Sendable {
    public let root: URL

    public init(root: URL) { self.root = root }

    public static func standard(appName: String = "HariAI") -> AppPaths {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return AppPaths(root: base.appendingPathComponent("BuiltByHari", isDirectory: true)
            .appendingPathComponent(appName, isDirectory: true))
    }

    public var memoryFile: URL { root.appendingPathComponent("memory.md") }
    public var actionsLog: URL { root.appendingPathComponent("actions.log") }
    public var notesDir: URL { root.appendingPathComponent("notes", isDirectory: true) }
    public var syncDir: URL { root.appendingPathComponent("sync", isDirectory: true) }
    public var settingsFile: URL { root.appendingPathComponent("settings.json") }
    public var timersFile: URL { root.appendingPathComponent("timers.json") }
    public var historyFile: URL { root.appendingPathComponent("history.jsonl") }

    public func ensure() throws {
        for dir in [root, notesDir, syncDir] {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
    }
}

/// Time helpers. actions.log uses ISO 8601 with the local UTC offset (CONVENTIONS).
public enum TimeStamp {
    public static func now(_ date: Date = Date(), timeZone: TimeZone = .current) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        f.timeZone = timeZone
        return f.string(from: date)
    }

    /// yyyy-MM-dd in UTC, used by memory tombstones (same as the Node side).
    public static func utcDay(ms: Double) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    /// yyyyMMdd-HHmmss in UTC, used in conflict-copy names.
    public static func compactUTC(ms: Double) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyyMMdd-HHmmss"
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    public static func localDay(_ date: Date = Date()) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }
}

extension String {
    /// Compare like JavaScript's default string sort (UTF-16 code units), so Swift and Node order identically.
    func jsLess(than other: String) -> Bool { self.utf16.lexicographicallyPrecedes(other.utf16) }
}
