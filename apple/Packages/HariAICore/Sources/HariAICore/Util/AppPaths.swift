// Built by Hari - MIT License
import Foundation

/// Where HariAI keeps its files. Matches the layout in the master plan:
/// ~/Library/Application Support/BuiltByHari/HariAI/
public struct AppPaths: Sendable {
    public let root: URL

    public init(root: URL) { self.root = root }

    /// Data folder override: `--hariai-data-dir <path>` / `--hariai-data-dir=<path>` (launch argument) wins over the
    /// HARIAI_DATA_DIR environment variable. Empty values are ignored. Used by live tests so real data is never touched.
    public static func dataDirOverride(environment: [String: String], arguments: [String]) -> URL? {
        let flag = "--hariai-data-dir"
        var found: String?
        for (i, a) in arguments.enumerated() {
            if a == flag, i + 1 < arguments.count { found = arguments[i + 1]; break }
            if a.hasPrefix(flag + "=") { found = String(a.dropFirst(flag.count + 1)); break }
        }
        let raw = (found?.isEmpty == false ? found : nil) ?? environment["HARIAI_DATA_DIR"]
        guard let d = raw?.trimmingCharacters(in: .whitespaces), !d.isEmpty else { return nil }
        return URL(fileURLWithPath: (d as NSString).expandingTildeInPath, isDirectory: true)
    }

    public static func standard(appName: String = "HariAI",
                                environment: [String: String] = ProcessInfo.processInfo.environment,
                                arguments: [String] = CommandLine.arguments) -> AppPaths {
        if let d = dataDirOverride(environment: environment, arguments: arguments) { return AppPaths(root: d) }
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
