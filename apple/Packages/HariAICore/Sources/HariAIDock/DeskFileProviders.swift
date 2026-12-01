// Built by Hari - MIT License
import Foundation

// File-backed watchlist and earnings providers for the trading desk. READ-ONLY market information: a watchlist file that
// carries anything looking like a position (quantity, cost, P&L, balances...) is refused whole, never partly read.

public enum DeskFiles {
    public static let defaultTickers = ["SPY", "QQQ", "IWM", "VIX"]
    public static let maxAge: TimeInterval = 7 * 24 * 3600
    public static let maxFileBytes = 256 * 1024
    static let forbiddenTokens = ["position", "quantity", "qty", "shares", "cost", "equity", "pnl", "profit", "loss", "value", "balance", "account", "order", "basis", "holding", "lot"]

    static func isForbiddenKey(_ k: String) -> Bool {
        let l = k.lowercased()
        return forbiddenTokens.contains { l.contains($0) }
    }

    /// True when any dictionary key anywhere in the JSON tree looks like a position field (case-insensitive).
    static func hasPositionKey(_ node: Any) -> Bool {
        if let d = node as? [String: Any] {
            for (k, v) in d { if isForbiddenKey(k) || hasPositionKey(v) { return true } }
        } else if let a = node as? [Any] {
            for v in a where hasPositionKey(v) { return true }
        }
        return false
    }

    /// Upper-cased ticker; letters, digits and . - ^ = allowed (so ES=F works); nil otherwise.
    static func cleanSymbol(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespaces).uppercased()
        guard !s.isEmpty, s.count <= 15 else { return nil }
        let ok = s.unicodeScalars.allSatisfy { ($0.value < 128) && (CharacterSet.alphanumerics.contains($0) || ".-^=".unicodeScalars.contains($0)) }
        return ok ? s : nil
    }

    static func parseISO(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s)
    }

    static func json(at url: URL) -> Any? {
        guard let size = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber,
              size.int64Value <= Int64(maxFileBytes),
              let data = try? Data(contentsOf: url), data.count <= maxFileBytes else { return nil }
        return try? JSONSerialization.jsonObject(with: data)
    }
}

public struct FileWatchlist: WatchlistProvider {
    public let url: URL
    public var maxAge: TimeInterval
    private let now: @Sendable () -> Date

    public init(url: URL, maxAge: TimeInterval = DeskFiles.maxAge, now: @escaping @Sendable () -> Date = { Date() }) {
        self.url = url; self.maxAge = maxAge; self.now = now
    }

    /// File symbols, or DeskFiles.defaultTickers when the file is missing, stale, refused or empty.
    public func symbols() -> [String] {
        let s = fileSymbols()
        return s.isEmpty ? DeskFiles.defaultTickers : s
    }

    /// {"symbols":[...],"updated":"<iso>"}. Empty when missing, unreadable, too big, older than maxAge, or any position-like key exists.
    func fileSymbols() -> [String] {
        guard let root = DeskFiles.json(at: url), let obj = root as? [String: Any] else { return [] }
        if DeskFiles.hasPositionKey(root) { return [] }
        guard let u = obj["updated"] as? String, let updated = DeskFiles.parseISO(u) else { return [] }
        if now().timeIntervalSince(updated) > maxAge { return [] }
        var seen = Set<String>(); var out: [String] = []
        for case let raw as String in (obj["symbols"] as? [Any] ?? []) {
            if let s = DeskFiles.cleanSymbol(raw), seen.insert(s).inserted { out.append(s) }
        }
        return out
    }
}

public struct FileEarnings: EarningsProvider {
    public let url: URL
    public init(url: URL) { self.url = url }

    /// {"earnings":[{"symbol","date":"yyyy-MM-dd","when":"bmo"|"amc"}]}. Dates are Eastern days. Empty when missing or unreadable.
    public func earnings(from: Date, to: Date) -> [DeskEarning] {
        guard let root = DeskFiles.json(at: url), !DeskFiles.hasPositionKey(root),
              let obj = root as? [String: Any], let rows = obj["earnings"] as? [Any] else { return [] }
        let cal = MarketClock.easternCalendar
        let f = DateFormatter()
        f.calendar = cal; f.timeZone = cal.timeZone; f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        var out: [DeskEarning] = []
        for case let r as [String: Any] in rows {
            guard let sym = (r["symbol"] as? String).flatMap(DeskFiles.cleanSymbol),
                  let ds = r["date"] as? String, let day = f.date(from: ds) else { continue }
            let w = (r["when"] as? String)?.lowercased()
            let timing = w == "bmo" ? "BMO" : w == "amc" ? "AMC" : ""
            if day >= from && day < to { out.append(DeskEarning(symbol: sym, date: day, timing: timing)) }
        }
        return out.sorted { $0.date < $1.date }
    }
}
