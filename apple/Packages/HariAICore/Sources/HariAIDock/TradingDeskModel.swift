// Built by Hari - MIT License
import Foundation

// TRADING DESK: READ-ONLY market information. No positions, quantity, P&L, balances, accounts or orders exist in these
// types, and nothing here places or suggests trades. Providers are protocols (stubs for now); no broker, no API keys.

public struct DeskOptions: Equatable, Sendable, Codable {
    public var coreSymbols = ["SPY", "QQQ", "IWM", "NVDA", "AAPL", "TSLA", "VIX"]
    public var maxTiles = 12
    public var flashThresholdPercent = 2.0
    public var rotateSeconds = 8.0
    public var maxSignals = 3
    public init() {}
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        func v<T: Decodable>(_ k: Keys, _ def: T) -> T { (try? c.decodeIfPresent(T.self, forKey: k)) ?? def }
        coreSymbols = v(.coreSymbols, coreSymbols); maxTiles = v(.maxTiles, maxTiles)
        flashThresholdPercent = v(.flashThresholdPercent, flashThresholdPercent); rotateSeconds = v(.rotateSeconds, rotateSeconds)
        maxSignals = v(.maxSignals, maxSignals)
    }
    private enum Keys: String, CodingKey { case coreSymbols, maxTiles, flashThresholdPercent, rotateSeconds, maxSignals }
}

public struct DeskQuote: Equatable, Sendable {
    public let symbol: String
    public let price: Double
    public let previousClose: Double
    public let today: [Double]      // intraday sparkline points
    public let fiveDay: [Double]    // 5-day closes
    public init(symbol: String, price: Double, previousClose: Double, today: [Double] = [], fiveDay: [Double] = []) {
        self.symbol = symbol; self.price = price; self.previousClose = previousClose; self.today = today; self.fiveDay = fiveDay
    }
}

public struct DeskSignal: Equatable, Sendable {
    public let symbol: String
    public let grade: String        // "A", "B", ...
    public let score: Double
    public let reason: String
    public let at: Date
    public init(symbol: String, grade: String, score: Double, reason: String, at: Date) {
        self.symbol = symbol; self.grade = grade; self.score = score; self.reason = reason; self.at = at
    }
}

public struct DeskEarning: Equatable, Sendable {
    public let symbol: String
    public let date: Date
    public let timing: String       // "BMO", "AMC" or ""
    public init(symbol: String, date: Date, timing: String = "") { self.symbol = symbol; self.date = date; self.timing = timing }
}

public protocol QuotesProvider: Sendable { func quotes(for symbols: [String]) -> [DeskQuote] }
public protocol WatchlistProvider: Sendable { func symbols() -> [String] }
public protocol SignalsProvider: Sendable { func signals() -> [DeskSignal] }
public protocol EarningsProvider: Sendable { func earnings(from: Date, to: Date) -> [DeskEarning] }
public protocol HolidayProvider: Sendable { func isHoliday(year: Int, month: Int, day: Int) -> Bool }

public struct StubWatchlist: WatchlistProvider {
    public var list: [String]
    public init(_ list: [String] = []) { self.list = list }
    public func symbols() -> [String] { list }
}
public struct StubSignals: SignalsProvider {
    public var list: [DeskSignal]
    public init(_ list: [DeskSignal] = []) { self.list = list }
    public func signals() -> [DeskSignal] { list }
}
public struct StubEarnings: EarningsProvider {
    public var list: [DeskEarning]
    public init(_ list: [DeskEarning] = []) { self.list = list }
    public func earnings(from: Date, to: Date) -> [DeskEarning] { list.filter { $0.date >= from && $0.date < to } }
}
public struct StubHolidays: HolidayProvider {
    public var days: Set<String>    // "yyyy-M-d"
    public init(_ days: Set<String> = []) { self.days = days }
    public func isHoliday(year: Int, month: Int, day: Int) -> Bool { days.contains("\(year)-\(month)-\(day)") }
}

// MARK: Tiles

public struct DeskTile: Equatable, Sendable, Identifiable {
    public var id: String { symbol }
    public let symbol: String
    public let price: Double
    public let changePercent: Double
    public let flash: Bool
}

public enum DeskRules {
    /// Core symbols first, then watchlist, upper-cased, de-duplicated, capped.
    public static func mergeSymbols(core: [String], watchlist: [String], cap: Int) -> [String] {
        var seen = Set<String>(); var out: [String] = []
        for raw in core + watchlist {
            let s = raw.trimmingCharacters(in: .whitespaces).uppercased()
            guard !s.isEmpty, seen.insert(s).inserted else { continue }
            out.append(s)
            if out.count >= max(0, cap) { break }
        }
        return out
    }

    public static func changePercent(price: Double, previousClose: Double) -> Double {
        previousClose == 0 ? 0 : (price - previousClose) / previousClose * 100
    }

    public static func shouldFlash(changePercent: Double, threshold: Double) -> Bool { abs(changePercent) >= threshold }

    public static func tiles(quotes: [DeskQuote], symbols: [String], options: DeskOptions) -> [DeskTile] {
        let by = Dictionary(quotes.map { ($0.symbol.uppercased(), $0) }, uniquingKeysWith: { a, _ in a })
        return symbols.compactMap { s in
            guard let q = by[s] else { return nil }
            let c = changePercent(price: q.price, previousClose: q.previousClose)
            return DeskTile(symbol: s, price: q.price, changePercent: c, flash: shouldFlash(changePercent: c, threshold: options.flashThresholdPercent))
        }
    }

    public static func formatPercent(_ p: Double) -> String { String(format: "%+.2f%%", p) }

    /// Latest A-grade signals, newest first, capped.
    public static func latestASignals(_ all: [DeskSignal], max n: Int) -> [DeskSignal] {
        Array(all.filter { $0.grade.uppercased().hasPrefix("A") }.sorted { $0.at > $1.at }.prefix(max(0, n)))
    }

    public enum Chart: Equatable, Sendable { case today, fiveDay }
    public struct Rotation: Equatable, Sendable { public let symbolIndex: Int; public let chart: Chart }

    /// Which symbol and which chart show after `elapsed` seconds. Each symbol shows today then 5-day, then the next symbol.
    public static func rotation(elapsed: Double, symbolCount: Int, options: DeskOptions) -> Rotation {
        guard symbolCount > 0, options.rotateSeconds > 0 else { return Rotation(symbolIndex: 0, chart: .today) }
        let step = Int(max(0, elapsed) / options.rotateSeconds)
        return Rotation(symbolIndex: (step / 2) % symbolCount, chart: step % 2 == 0 ? .today : .fiveDay)
    }

    /// Sparkline points scaled to 0...1 (flat series sit at 0.5).
    public static func normalized(_ v: [Double]) -> [Double] {
        guard let lo = v.min(), let hi = v.max() else { return [] }
        return hi == lo ? v.map { _ in 0.5 } : v.map { ($0 - lo) / (hi - lo) }
    }

    public static func weekRange(containing now: Date, calendar: Calendar = MarketClock.easternCalendar) -> (start: Date, end: Date) {
        let day = calendar.startOfDay(for: now)
        let wd = calendar.component(.weekday, from: day)            // 1 = Sunday
        let back = (wd + 5) % 7                                     // days since Monday
        let start = calendar.date(byAdding: .day, value: -back, to: day)!
        return (start, calendar.date(byAdding: .day, value: 7, to: start)!)
    }

    public static func earningsToday(_ all: [DeskEarning], now: Date, calendar: Calendar = MarketClock.easternCalendar) -> [DeskEarning] {
        all.filter { calendar.isDate($0.date, inSameDayAs: now) }
    }
    public static func earningsThisWeek(_ all: [DeskEarning], now: Date, calendar: Calendar = MarketClock.easternCalendar) -> [DeskEarning] {
        let r = weekRange(containing: now, calendar: calendar)
        return all.filter { $0.date >= r.start && $0.date < r.end }.sorted { $0.date < $1.date }
    }
}

// MARK: Market clock

public enum MarketPhase: Equatable, Sendable { case open, closed }

public struct MarketStatus: Equatable, Sendable {
    public let phase: MarketPhase
    public let countdown: TimeInterval     // seconds to next open (closed) or to close (open)
    public let label: String               // "Closes in 2h 05m" / "Opens in 14h 30m"
}

public struct MarketClock: Sendable {
    public static let easternCalendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/New_York") ?? TimeZone(secondsFromGMT: -5 * 3600)!
        return c
    }()
    public var holidays: HolidayProvider
    public var openMinutes = 9 * 60 + 30
    public var closeMinutes = 16 * 60
    public init(holidays: HolidayProvider = StubHolidays()) { self.holidays = holidays }

    private var cal: Calendar { Self.easternCalendar }

    public func isTradingDay(_ d: Date) -> Bool {
        let c = cal.dateComponents([.year, .month, .day, .weekday], from: d)
        guard let wd = c.weekday, wd != 1, wd != 7 else { return false }
        return !holidays.isHoliday(year: c.year!, month: c.month!, day: c.day!)
    }

    private func at(_ d: Date, minutes: Int) -> Date {
        cal.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: d)!
    }

    public func status(at now: Date) -> MarketStatus {
        if isTradingDay(now) {
            let o = at(now, minutes: openMinutes), c = at(now, minutes: closeMinutes)
            if now >= o && now < c { return make(.open, c.timeIntervalSince(now)) }
            if now < o { return make(.closed, o.timeIntervalSince(now)) }
        }
        var d = cal.startOfDay(for: now)
        for _ in 0..<14 {
            d = cal.date(byAdding: .day, value: 1, to: d)!
            if isTradingDay(d) { return make(.closed, at(d, minutes: openMinutes).timeIntervalSince(now)) }
        }
        return make(.closed, 0)
    }

    private func make(_ p: MarketPhase, _ secs: TimeInterval) -> MarketStatus {
        MarketStatus(phase: p, countdown: secs, label: (p == .open ? "Closes in " : "Opens in ") + Self.format(secs))
    }

    public static func format(_ secs: TimeInterval) -> String {
        let m = Int(secs / 60)
        if m >= 24 * 60 { return "\(m / 1440)d \((m % 1440) / 60)h" }
        return String(format: "%dh %02dm", m / 60, m % 60)
    }
}

// MARK: Model

public struct DeskFrame: Equatable, Sendable {
    public var tiles: [DeskTile]
    public var rotating: DeskQuote?
    public var rotatingChart: DeskRules.Chart
    public var rotatingPoints: [Double]      // normalized 0...1
    public var market: MarketStatus
    public var signals: [DeskSignal]
    public var earningsToday: [DeskEarning]
    public var earningsWeek: [DeskEarning]
}

public struct TradingDeskModel: Sendable {
    public var options: DeskOptions
    public var quotes: QuotesProvider
    public var watchlist: WatchlistProvider
    public var signals: SignalsProvider
    public var earnings: EarningsProvider
    public var clock: MarketClock

    public init(options: DeskOptions = DeskOptions(), quotes: QuotesProvider, watchlist: WatchlistProvider = StubWatchlist(),
                signals: SignalsProvider = StubSignals(), earnings: EarningsProvider = StubEarnings(), clock: MarketClock = MarketClock()) {
        self.options = options; self.quotes = quotes; self.watchlist = watchlist
        self.signals = signals; self.earnings = earnings; self.clock = clock
    }

    public func frame(now: Date, elapsed: Double) -> DeskFrame {
        let syms = DeskRules.mergeSymbols(core: options.coreSymbols, watchlist: watchlist.symbols(), cap: options.maxTiles)
        let qs = quotes.quotes(for: syms)
        let tiles = DeskRules.tiles(quotes: qs, symbols: syms, options: options)
        let rot = DeskRules.rotation(elapsed: elapsed, symbolCount: tiles.count, options: options)
        let q = tiles.indices.contains(rot.symbolIndex) ? qs.first { $0.symbol.uppercased() == tiles[rot.symbolIndex].symbol } : nil
        let pts = DeskRules.normalized(rot.chart == .today ? (q?.today ?? []) : (q?.fiveDay ?? []))
        let week = DeskRules.weekRange(containing: now)
        let e = earnings.earnings(from: week.start, to: week.end)
        return DeskFrame(tiles: tiles, rotating: q, rotatingChart: rot.chart, rotatingPoints: pts,
                         market: clock.status(at: now),
                         signals: DeskRules.latestASignals(signals.signals(), max: options.maxSignals),
                         earningsToday: DeskRules.earningsToday(e, now: now), earningsWeek: DeskRules.earningsThisWeek(e, now: now))
    }
}
