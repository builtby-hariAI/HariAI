// Built by Hari - MIT License
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// DELAYED QUOTES: read-only market quotes (symbol, price, change, timestamp, delay, source) and nothing else.
// No positions, quantities, P&L, balances, accounts or orders exist here. No keys, no broker code.
//
// Source terms (checked 2026-12-01):
//  - Stooq: https://stooq.com/robots.txt says "User-agent: *  Disallow: /" (only Googlebot/Bingbot allowed), and no
//    terms page allowing automated personal use was found, so StooqSource is a STUB that always reports unavailable.
//    The CSV parser is kept (pure, fixture-tested) in case that changes.
//  - CBOE: https://www.cboe.com/en/terms/ allows viewing "for your personal non-commercial use" and forbids storing or
//    redistributing without consent; robots.txt only blocks /book/ and volume reports. The CDN endpoint sits behind a
//    bot challenge, which this code never tries to bypass: a non-JSON reply simply means "unavailable".
//    Quotes are kept in memory only and never re-served.

public struct Quote: Equatable, Sendable {
    public let symbol: String
    public let last: Double
    public let change: Double
    public let changePct: Double
    public let prevClose: Double
    public let afterHours: Double?
    public let ts: Date
    public let delayedMinutes: Int?
    public let source: String
    public init(symbol: String, last: Double, change: Double, changePct: Double, prevClose: Double,
                afterHours: Double? = nil, ts: Date, delayedMinutes: Int? = 15, source: String) {
        self.symbol = symbol; self.last = last; self.change = change; self.changePct = changePct
        self.prevClose = prevClose; self.afterHours = afterHours; self.ts = ts
        self.delayedMinutes = delayedMinutes; self.source = source
    }
}

public enum QuoteState: Equatable, Sendable { case live, stale, closed, noData }

public enum DelayedQuoteRules {
    public static let symbols = ["SPY", "QQQ", "IWM", "VIX", "ES", "NQ"]
    public static let pollingFloorSeconds = 60.0
    public static let requestTimeoutSeconds = 5.0
    public static let staleAfterSeconds = 15.0

    /// Letters, digits and . ^ = - _ only (so ES=F and NQ=F are fine), 1 to 12 characters.
    public static func isValidSymbol(_ s: String) -> Bool {
        guard (1...12).contains(s.count) else { return false }
        let extra = Set(".^=-_".unicodeScalars)
        return s.unicodeScalars.allSatisfy { u in
            u.value < 128 && (CharacterSet.alphanumerics.contains(u) || extra.contains(u))
        }
    }

    public static func delayLabel(_ q: Quote) -> String {
        guard let m = q.delayedMinutes else { return "Delay unknown" }
        return "Delayed \(m) min"
    }

    /// Closed market wins (last close shown with a closed flag), then stale, else live.
    public static func state(lastSuccessfulFetch: Date?, now: Date, marketClosed: Bool, staleAfter: Double = staleAfterSeconds) -> QuoteState {
        guard let f = lastSuccessfulFetch else { return .noData }
        if marketClosed { return .closed }
        return now.timeIntervalSince(f) > staleAfter ? .stale : .live
    }

    public static func clampedPollInterval(_ requested: Double) -> Double { max(requested, pollingFloorSeconds) }
}

// MARK: Parsers

public enum QuoteParsers {
    /// Stooq CSV, e.g. "Symbol,Date,Time,Open,High,Low,Close,Volume". The timestamp is read as US Eastern. A "Prev"
    /// column is used if present, else Open stands in for the previous close.
    public static func parseStooqCSV(_ csv: String, source: String = "stooq", delayedMinutes: Int? = nil) -> [Quote] {
        let lines = csv.split(whereSeparator: { $0 == "\n" || $0 == "\r" }).map(String.init)
        guard let head = lines.first else { return [] }
        let cols = head.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        func idx(_ names: [String]) -> Int? { cols.firstIndex { names.contains($0) } }
        guard let iS = idx(["symbol"]), let iD = idx(["date"]), let iC = idx(["close"]) else { return [] }
        let iT = idx(["time"]), iO = idx(["open"]), iP = idx(["prev", "previous", "prevclose"])
        var out: [Quote] = []
        for line in lines.dropFirst() {
            let f = line.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            guard f.count == cols.count, let last = Double(f[iC]), last > 0,
                  let ts = parseEastern(date: f[iD], time: iT.map { f[$0] } ?? "00:00:00") else { continue }
            let prev = iP.flatMap { Double(f[$0]) } ?? iO.flatMap { Double(f[$0]) } ?? last
            out.append(make(symbol: normalizeStooq(f[iS]), last: last, prev: prev, ts: ts, delayed: delayedMinutes, source: source))
        }
        return out
    }

    /// CBOE delayed quote JSON: {"data": {"symbol","current_price","price_change","price_change_percent","prev_day_close","last_trade_time"}}.
    public static func parseCBOEVIX(_ data: Data, source: String = "cboe") -> Quote? {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let d = root["data"] as? [String: Any] else { return nil }
        func num(_ k: String) -> Double? {
            if let n = d[k] as? NSNumber { return n.doubleValue }
            if let s = d[k] as? String { return Double(s) }
            return nil
        }
        guard let last = num("current_price"), last > 0, let prev = num("prev_day_close"),
              let tstr = d["last_trade_time"] as? String, let ts = parseISOEastern(tstr) else { return nil }
        let name = ((d["symbol"] as? String) ?? "VIX").replacingOccurrences(of: "^", with: "").replacingOccurrences(of: "_", with: "").uppercased()
        let ch = num("price_change") ?? (last - prev)
        let pct = num("price_change_percent") ?? (prev != 0 ? ch / prev * 100 : 0)
        return Quote(symbol: name, last: last, change: ch, changePct: pct, prevClose: prev, ts: ts, delayedMinutes: 15, source: source)
    }

    private static func make(symbol: String, last: Double, prev: Double, ts: Date, delayed: Int?, source: String) -> Quote {
        let ch = last - prev
        return Quote(symbol: symbol, last: last, change: ch, changePct: prev != 0 ? ch / prev * 100 : 0, prevClose: prev,
                     ts: ts, delayedMinutes: delayed, source: source)
    }

    /// "SPY.US" -> "SPY", "ES.F" -> "ES", "^VIX" -> "VIX".
    static func normalizeStooq(_ s: String) -> String {
        var t = s.uppercased().replacingOccurrences(of: "^", with: "")
        for suffix in [".US", ".F"] where t.hasSuffix(suffix) { t = String(t.dropLast(suffix.count)) }
        return t
    }

    private static func parseEastern(date: String, time: String) -> Date? {
        let d = date.split(separator: "-").compactMap { Int($0) }, t = time.split(separator: ":").compactMap { Int($0) }
        guard d.count == 3 else { return nil }
        return MarketClock.easternCalendar.date(from: DateComponents(year: d[0], month: d[1], day: d[2],
            hour: t.count > 0 ? t[0] : 0, minute: t.count > 1 ? t[1] : 0, second: t.count > 2 ? t[2] : 0))
    }

    private static func parseISOEastern(_ s: String) -> Date? {
        let p = s.replacingOccurrences(of: "T", with: " ").split(separator: " ")
        guard p.count >= 2 else { return nil }
        return parseEastern(date: String(p[0]), time: String(p[1]))
    }
}

// MARK: Providers

public protocol DelayedQuotesProvider: Sendable {
    /// Returns what the source could give; an empty array means unavailable.
    func fetch(symbols: [String]) async -> [Quote]
}

/// Stub: Stooq disallows automated access (robots.txt), so this always reports unavailable.
public struct StooqSource: DelayedQuotesProvider {
    public init() {}
    public func fetch(symbols: [String]) async -> [Quote] { [] }
}

#if canImport(FoundationNetworking) || os(macOS)
/// CBOE delayed VIX over URLSession. URL is injected (no hard-coded host here), 5 s timeout, read-only GET.
public struct CBOEVIXSource: DelayedQuotesProvider {
    public let url: URL
    public let session: URLSession
    public init(url: URL, session: URLSession = .shared) { self.url = url; self.session = session }
    public func fetch(symbols: [String]) async -> [Quote] {
        guard symbols.contains(where: { $0.uppercased() == "VIX" }) else { return [] }
        var req = URLRequest(url: url, timeoutInterval: DelayedQuoteRules.requestTimeoutSeconds)
        req.httpMethod = "GET"
        guard let (data, resp) = try? await session.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let q = QuoteParsers.parseCBOEVIX(data) else { return [] }
        return [q]
    }
}
#endif

/// Holds the latest quotes and the last successful fetch time; plugs into the existing TradingDeskModel.
public final class DelayedQuotesStore: @unchecked Sendable {
    private let lock = NSLock()
    private var latest: [String: Quote] = [:]
    private var lastFetch: Date?
    public init() {}

    public func refresh(using providers: [DelayedQuotesProvider], symbols: [String] = DelayedQuoteRules.symbols, now: Date = Date()) async {
        let wanted = symbols.filter(DelayedQuoteRules.isValidSymbol)
        var got: [Quote] = []
        for p in providers { got += await p.fetch(symbols: wanted) }
        guard !got.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        for q in got { latest[q.symbol] = q }
        lastFetch = now
    }

    public func snapshot() -> (quotes: [String: Quote], lastFetch: Date?) {
        lock.lock(); defer { lock.unlock() }
        return (latest, lastFetch)
    }

    public func state(now: Date, marketClosed: Bool) -> QuoteState {
        DelayedQuoteRules.state(lastSuccessfulFetch: snapshot().lastFetch, now: now, marketClosed: marketClosed)
    }
}

extension DelayedQuotesStore: QuotesProvider {
    public func quotes(for symbols: [String]) -> [DeskQuote] {
        let snap = snapshot().quotes
        return symbols.compactMap { s in
            snap[s.uppercased()].map { DeskQuote(symbol: $0.symbol, price: $0.last, previousClose: $0.prevClose) }
        }
    }
}
