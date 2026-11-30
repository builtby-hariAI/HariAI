// Built by Hari - MIT License
import Foundation

/// memory.md format (hari-app-kit docs/CONVENTIONS.md):
///   - <fact> (source: claude|local|owner, date: YYYY-MM-DD)
public enum MemorySource: String, Codable, Sendable, CaseIterable {
    case claude, local, owner

    var rank: Int {
        switch self { case .owner: return 3; case .claude: return 2; case .local: return 1 }
    }
}

public struct MemoryEntry: Equatable, Sendable {
    public var fact: String
    public var source: MemorySource
    public var date: String
    public init(fact: String, source: MemorySource, date: String) { self.fact = fact; self.source = source; self.date = date }
}

public struct Tombstone: Codable, Equatable, Sendable {
    public var d: Double      // deleted at (ms since 1970)
    public var r: Double      // restored at (0 = never)
    public var h: String?     // sha256 of a deleted note
    public init(d: Double, r: Double = 0, h: String? = nil) { self.d = d; self.r = r; self.h = h }
    public var isActive: Bool { d > r }
}

public struct ParsedMemory: Sendable {
    public var entries: [MemoryEntry]
    public var other: [String]
}

public struct MemoryMergeResult: Sendable {
    public var text: String
    public var removed: [MemoryEntry]
    public var revived: [String]
}

public enum MemoryFormat {
    private static let lineRegex = try! NSRegularExpression(
        pattern: #"^- (.+) \(source: (claude|local|owner), date: (\d{4}-\d{2}-\d{2})\)\s*$"#)
    private static let secretRegex = try! NSRegularExpression(
        pattern: #"(password|passwd|api[_-]?key|secret|token)\s*[:=]|\b\d{13,19}\b"#, options: [.caseInsensitive])
    private static let dateRegex = try! NSRegularExpression(pattern: #"^\d{4}-\d{2}-\d{2}$"#)
    public static let maxFact = 500

    public static func parse(_ text: String) -> ParsedMemory {
        var entries: [MemoryEntry] = []
        var other: [String] = []
        // Split by Character: "\r\n" is ONE Character in Swift, and components(separatedBy: "\n") does not split it on every platform.
        for raw in text.split(maxSplits: Int.max, omittingEmptySubsequences: false, whereSeparator: { $0 == "\n" || $0 == "\r\n" }) {
            var line = String(raw)
            if line.hasSuffix("\r") { line.removeLast() }
            let ns = line as NSString
            let range = NSRange(location: 0, length: ns.length)
            if let m = lineRegex.firstMatch(in: line, range: range), let src = MemorySource(rawValue: ns.substring(with: m.range(at: 2))) {
                entries.append(MemoryEntry(fact: ns.substring(with: m.range(at: 1)), source: src, date: ns.substring(with: m.range(at: 3))))
            } else if !line.trimmingCharacters(in: .whitespaces).isEmpty {
                other.append(line)
            }
        }
        return ParsedMemory(entries: entries, other: other)
    }

    public static func format(_ e: MemoryEntry) -> String { "- \(e.fact) (source: \(e.source.rawValue), date: \(e.date))" }

    /// Returns an error message, or nil when the entry is fine. Memory never stores secrets.
    public static func validate(_ e: MemoryEntry) -> String? {
        if e.fact.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "fact is required" }
        if e.fact.count > maxFact || e.fact.contains("\n") || e.fact.contains("\r") { return "fact must be one line, max 500 chars" }
        let ns = e.fact as NSString
        if secretRegex.firstMatch(in: e.fact, range: NSRange(location: 0, length: ns.length)) != nil {
            return "fact looks like a secret; memory never stores those"
        }
        let d = e.date as NSString
        if dateRegex.firstMatch(in: e.date, range: NSRange(location: 0, length: d.length)) == nil { return "date must be YYYY-MM-DD" }
        return nil
    }

    /// Same-fact key (kit spec memory-and-actions.md): trim and collapse ONLY U+0020 and U+0009 (a no-break space is an ordinary
    /// character), then Unicode default lower-casing. Works on scalars, so a space followed by a combining mark is not glued.
    public static func factKey(_ fact: String) -> String {
        var out = String.UnicodeScalarView()
        var pendingSpace = false
        for u in fact.unicodeScalars {
            if u == " " || u == "\u{9}" { pendingSpace = !out.isEmpty; continue }
            if pendingSpace { out.append(" "); pendingSpace = false }
            out.append(u)
        }
        return String(out).lowercased()
    }

    private static func better(_ a: MemoryEntry, _ b: MemoryEntry) -> MemoryEntry {
        if a.date != b.date { return a.date > b.date ? a : b }
        if a.source.rank != b.source.rank { return a.source.rank > b.source.rank ? a : b }
        return (a.fact == b.fact || a.fact.byteLess(than: b.fact)) ? a : b
    }

    /// Union by fact; newer date wins, tie goes owner > claude > local. Deterministic output (non-entry lines first,
    /// then entries newest first) so both devices converge on identical bytes. Tombstones drop deleted facts unless
    /// a later re-add has a newer date.
    public static func merge(local: String, remote: String, tombs: [String: Tombstone] = [:]) -> MemoryMergeResult {
        let l = parse(local), r = parse(remote)
        var byKey: [String: MemoryEntry] = [:]
        var order: [String] = []   // first-seen order, so `removed` and `revived` come out in the same order as the Node side
        for e in l.entries + r.entries {
            let k = factKey(e.fact)
            if let cur = byKey[k] { byKey[k] = better(cur, e) } else { byKey[k] = e; order.append(k) }
        }
        var removed: [MemoryEntry] = []
        var revived: [String] = []
        for k in order {
            guard let e = byKey[k], let t = tombs[k], t.d > t.r else { continue }
            if e.date > TimeStamp.utcDay(ms: t.d) { revived.append(k) } else { byKey[k] = nil; removed.append(e) }
        }
        let entries = byKey.values.sorted { a, b in
            if a.date != b.date { return a.date > b.date }
            return a.fact.byteLess(than: b.fact)
        }
        let other = Array(Set(l.other + r.other)).sorted { $0.byteLess(than: $1) }
        var lines = other
        if !other.isEmpty { lines.append("") }
        lines += entries.map(format)
        return MemoryMergeResult(text: lines.isEmpty ? "" : lines.joined(separator: "\n") + "\n", removed: removed, revived: revived)
    }
}

/// memory.md on disk. Writes are atomic and keep a .bak of the previous version.
public final class MemoryStore: @unchecked Sendable {
    public let url: URL
    private let lock = NSLock()

    public init(url: URL) { self.url = url }

    public func read() -> String {
        lock.lock(); defer { lock.unlock() }
        return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }

    public func entries() -> [MemoryEntry] { MemoryFormat.parse(read()).entries }

    /// Returns true when the file changed.
    @discardableResult
    public func write(_ text: String) throws -> Bool {
        lock.lock(); defer { lock.unlock() }
        return try writeLocked(text)
    }

    /// Read, transform and write under ONE lock, so a fact added by `remember` between a sync's read and its write is merged, not lost.
    /// Returns true when the file changed.
    @discardableResult
    public func update(_ transform: (String) -> String) throws -> Bool {
        lock.lock(); defer { lock.unlock() }
        let cur = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        return try writeLocked(transform(cur))
    }

    private func writeLocked(_ text: String) throws -> Bool {
        let fm = FileManager.default
        let cur = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        if cur == text { return false }
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !cur.isEmpty {
            let bak = url.appendingPathExtension("bak")
            try? fm.removeItem(at: bak)
            try? fm.copyItem(at: url, to: bak)
        }
        try text.write(to: url, atomically: true, encoding: .utf8)
        return true
    }

    /// Append one fact. Throws if the fact is invalid (too long, secret-like, multi-line).
    public func remember(_ fact: String, source: MemorySource, date: String = TimeStamp.localDay()) throws {
        let entry = MemoryEntry(fact: fact.trimmingCharacters(in: .whitespacesAndNewlines), source: source, date: date)
        if let problem = MemoryFormat.validate(entry) { throw MemoryError.invalid(problem) }
        lock.lock(); defer { lock.unlock() }
        let cur = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let prefix = (!cur.isEmpty && !cur.hasSuffix("\n")) ? "\n" : ""
        try (cur + prefix + MemoryFormat.format(entry) + "\n").write(to: url, atomically: true, encoding: .utf8)
    }

    /// The facts, newest first, for the system prompt.
    public func promptSection(limit: Int = 40) -> String {
        let facts = entries().sorted { $0.date > $1.date }.prefix(limit).map { "- \($0.fact)" }
        return facts.joined(separator: "\n")
    }
}

public enum MemoryError: Error, Equatable { case invalid(String) }
