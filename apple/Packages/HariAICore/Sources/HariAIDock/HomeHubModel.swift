// Built by Hari - MIT License
import Foundation
import HariAICore

// Home hub screen logic. Pure: every function takes `now` and a Calendar, nothing reads the clock, network or disk.
// The view (HomeHubScreen in HariAIDockUI) only draws a HomeHubFrame.
//
// Free, keyless data the Mac app could use behind these protocols:
//   weather:   Apple WeatherKit needs a developer key, so use Open-Meteo (open-meteo.com, no key, non-commercial)
//              with latitude/longitude from CoreLocation (CLLocationManager, "while in use").
//   quotes:    Yahoo Finance chart endpoint (unofficial, no key) for SPY/QQQ/ES=F/NQ=F/^VIX, or Stooq CSV (delayed).
//   headlines: any RSS feed (BBC, NPR, Reuters) parsed with XMLParser.
//   calendar:  EventKit (EKEventStore) on the Mac.

// MARK: Options (the settings worker collects this)

public struct HomeHubOptions: Equatable, Codable, Sendable {
    public var use24Hour = false
    public var useFahrenheit = false
    public var showWeather = true
    public var showMacPC = true
    public var showMarkets = true
    public var showHeadlines = true
    public var showTodos = true
    public var showCalendar = true
    /// Show ticker rows even while the US market is open (default: only off-hours).
    public var marketsAlwaysOn = false
    public var tickers: [String] = ["SPY", "QQQ"]
    public var futures: [String] = ["ES", "NQ"]
    public var vixAlertAbove = 25.0
    public var headlineCount = 3
    public var headlineRotateSeconds = 20
    public var todoCount = 3
    public var hourlyCount = 6
    public var dailyCount = 3
    public var rainAlertPercent = 50
    public var eventFlashMinutes = 10
    public init() {}
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        use24Hour = (try? c.decodeIfPresent(type(of: use24Hour).self, forKey: .use24Hour)) ?? use24Hour
        useFahrenheit = (try? c.decodeIfPresent(type(of: useFahrenheit).self, forKey: .useFahrenheit)) ?? useFahrenheit
        showWeather = (try? c.decodeIfPresent(type(of: showWeather).self, forKey: .showWeather)) ?? showWeather
        showMacPC = (try? c.decodeIfPresent(type(of: showMacPC).self, forKey: .showMacPC)) ?? showMacPC
        showMarkets = (try? c.decodeIfPresent(type(of: showMarkets).self, forKey: .showMarkets)) ?? showMarkets
        showHeadlines = (try? c.decodeIfPresent(type(of: showHeadlines).self, forKey: .showHeadlines)) ?? showHeadlines
        showTodos = (try? c.decodeIfPresent(type(of: showTodos).self, forKey: .showTodos)) ?? showTodos
        showCalendar = (try? c.decodeIfPresent(type(of: showCalendar).self, forKey: .showCalendar)) ?? showCalendar
        marketsAlwaysOn = (try? c.decodeIfPresent(type(of: marketsAlwaysOn).self, forKey: .marketsAlwaysOn)) ?? marketsAlwaysOn
        tickers = (try? c.decodeIfPresent(type(of: tickers).self, forKey: .tickers)) ?? tickers
        futures = (try? c.decodeIfPresent(type(of: futures).self, forKey: .futures)) ?? futures
        vixAlertAbove = (try? c.decodeIfPresent(type(of: vixAlertAbove).self, forKey: .vixAlertAbove)) ?? vixAlertAbove
        headlineCount = (try? c.decodeIfPresent(type(of: headlineCount).self, forKey: .headlineCount)) ?? headlineCount
        headlineRotateSeconds = (try? c.decodeIfPresent(type(of: headlineRotateSeconds).self, forKey: .headlineRotateSeconds)) ?? headlineRotateSeconds
        todoCount = (try? c.decodeIfPresent(type(of: todoCount).self, forKey: .todoCount)) ?? todoCount
        hourlyCount = (try? c.decodeIfPresent(type(of: hourlyCount).self, forKey: .hourlyCount)) ?? hourlyCount
        dailyCount = (try? c.decodeIfPresent(type(of: dailyCount).self, forKey: .dailyCount)) ?? dailyCount
        rainAlertPercent = (try? c.decodeIfPresent(type(of: rainAlertPercent).self, forKey: .rainAlertPercent)) ?? rainAlertPercent
        eventFlashMinutes = (try? c.decodeIfPresent(type(of: eventFlashMinutes).self, forKey: .eventFlashMinutes)) ?? eventFlashMinutes
    }
    private enum Keys: String, CodingKey { case use24Hour, useFahrenheit, showWeather, showMacPC, showMarkets, showHeadlines, showTodos, showCalendar, marketsAlwaysOn, tickers, futures, vixAlertAbove, headlineCount, headlineRotateSeconds, todoCount, hourlyCount, dailyCount, rainAlertPercent, eventFlashMinutes }
}

// MARK: Provider data and protocols (stubs below; the Mac app supplies real ones)

public struct WeatherHour: Equatable, Sendable {
    public var time: Date; public var tempC: Double?; public var rainPercent: Int?
    public init(time: Date, tempC: Double? = nil, rainPercent: Int? = nil) { self.time = time; self.tempC = tempC; self.rainPercent = rainPercent }
}
public struct WeatherDay: Equatable, Sendable {
    public var date: Date; public var hiC: Double?; public var loC: Double?; public var summary: String?
    public init(date: Date, hiC: Double? = nil, loC: Double? = nil, summary: String? = nil) { self.date = date; self.hiC = hiC; self.loC = loC; self.summary = summary }
}
public struct WeatherSnapshot: Equatable, Sendable {
    public var nowC: Double?; public var summary: String?; public var hiC: Double?; public var loC: Double?
    public var hourly: [WeatherHour]; public var daily: [WeatherDay]
    public init(nowC: Double? = nil, summary: String? = nil, hiC: Double? = nil, loC: Double? = nil, hourly: [WeatherHour] = [], daily: [WeatherDay] = []) {
        self.nowC = nowC; self.summary = summary; self.hiC = hiC; self.loC = loC; self.hourly = hourly; self.daily = daily
    }
}
/// Cheap read of already-cached data for the Mac's location. nil = unknown.
public protocol WeatherProvider: Sendable { func weather() -> WeatherSnapshot? }

public struct MarketQuote: Equatable, Sendable {
    public var symbol: String
    public var last: Double?; public var changePercent: Double?
    public var afterHoursLast: Double?; public var afterHoursPercent: Double?
    public init(symbol: String, last: Double? = nil, changePercent: Double? = nil, afterHoursLast: Double? = nil, afterHoursPercent: Double? = nil) {
        self.symbol = symbol; self.last = last; self.changePercent = changePercent
        self.afterHoursLast = afterHoursLast; self.afterHoursPercent = afterHoursPercent
    }
}
public protocol MarketQuoteProvider: Sendable { func quotes() -> [MarketQuote] }

public struct Headline: Equatable, Sendable, Identifiable {
    public var id: String; public var title: String; public var source: String?
    public init(id: String, title: String, source: String? = nil) { self.id = id; self.title = title; self.source = source }
}
public protocol HeadlinesProvider: Sendable { func headlines() -> [Headline] }

public struct HubCalendarEvent: Equatable, Sendable, Identifiable {
    public var id: String; public var title: String; public var start: Date; public var end: Date?
    public init(id: String, title: String, start: Date, end: Date? = nil) { self.id = id; self.title = title; self.start = start; self.end = end }
}
public protocol CalendarProvider: Sendable { func events() -> [HubCalendarEvent] }

public struct StubWeatherProvider: WeatherProvider { public init() {}; public func weather() -> WeatherSnapshot? { nil } }
public struct StubMarketQuoteProvider: MarketQuoteProvider { public init() {}; public func quotes() -> [MarketQuote] { [] } }
public struct StubHeadlinesProvider: HeadlinesProvider { public init() {}; public func headlines() -> [Headline] { [] } }
public struct StubCalendarProvider: CalendarProvider { public init() {}; public func events() -> [HubCalendarEvent] { [] } }

/// Everything the hub reads. Mac and PC stats and reminders reuse the existing dock providers.
public struct HomeHubSources: Sendable {
    public var mac: DockMacStatsProvider?
    public var pcs: DockPCStatsProvider?
    public var schedule: DockScheduleProvider?
    public var weather: WeatherProvider = StubWeatherProvider()
    public var markets: MarketQuoteProvider = StubMarketQuoteProvider()
    public var headlines: HeadlinesProvider = StubHeadlinesProvider()
    public var calendar: CalendarProvider = StubCalendarProvider()
    public init(mac: DockMacStatsProvider? = nil, pcs: DockPCStatsProvider? = nil, schedule: DockScheduleProvider? = nil) {
        self.mac = mac; self.pcs = pcs; self.schedule = schedule
    }
}

// MARK: Output frame (final text; the view draws it)

public enum HomeHubStrings {
    public static let rainPrefix = "Rain"
    public static let vixPrefix = "VIX"
    public static let afterHours = "AH"
    public static let todosTitle = "To-do"
    public static let noEvents = "No events"
    public static let macTitle = "Mac"
    public static let pcTitle = "PC"
    public static let high = "H"
    public static let low = "L"
}

public struct HomeHubTile: Equatable, Sendable, Identifiable {
    public var id: String; public var title: String; public var detail: String; public var dimmed: Bool
}
public struct HomeHubHourCell: Equatable, Sendable { public var label: String; public var temp: String; public var rain: String }
public struct HomeHubDayCell: Equatable, Sendable { public var label: String; public var hiLo: String; public var summary: String }
public struct HomeHubWeather: Equatable, Sendable {
    public var now: String; public var summary: String; public var hiLo: String
    public var hours: [HomeHubHourCell]; public var days: [HomeHubDayCell]
    /// "Rain 3 pm (70%)" or nil.
    public var rainAlert: String?
}
public struct HomeHubTickerRow: Equatable, Sendable, Identifiable { public var id: String; public var text: String }
public struct HomeHubCalendar: Equatable, Sendable {
    public var title: String; public var startText: String
    /// Countdown to the start (DockFormat.countdown), final text.
    public var countdown: String
    /// True from `eventFlashMinutes` before start until it starts; the view blinks using `flashOn`.
    public var flashing: Bool
    public var flashOn: Bool
}

public struct HomeHubFrame: Equatable, Sendable {
    public var clock: String          // "7:05"
    public var clockPeriod: String    // "PM" (empty in 24-hour)
    public var date: String           // "Mon 30 Nov"
    public var day: String            // "Monday"
    public var weather: HomeHubWeather?
    public var tiles: [HomeHubTile]
    public var tickers: [HomeHubTickerRow]
    public var vixAlert: String?
    public var headlines: [String]
    public var todos: [String]
    public var todoCount: Int
    public var calendar: HomeHubCalendar?
}

// MARK: Logic

public enum HomeHubModel {
    private static let dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

    public static func build(now: Date, sources: HomeHubSources, options: HomeHubOptions = HomeHubOptions(),
                             settings: DockSettings = DockSettings(), calendar: Calendar = .current,
                             marketTimeZone: TimeZone = TimeZone(identifier: "America/New_York") ?? .current) -> HomeHubFrame {
        let (clock, period) = clockParts(now, calendar: calendar, use24Hour: options.use24Hour)
        let quotes = options.showMarkets ? sources.markets.quotes() : []
        let reminders = options.showTodos ? (sources.schedule?.reminders() ?? []) : []
        let showTickers = options.showMarkets && (options.marketsAlwaysOn || !isUSMarketOpen(now, timeZone: marketTimeZone))
        return HomeHubFrame(
            clock: clock, clockPeriod: period,
            date: DockFormat.date(now, calendar: calendar),
            day: dayName(now, calendar: calendar),
            weather: options.showWeather ? weather(sources.weather.weather(), now: now, options: options, calendar: calendar) : nil,
            tiles: options.showMacPC ? tiles(mac: sources.mac?.macStats(), pcs: sources.pcs?.pcStats() ?? [], now: now, settings: settings) : [],
            tickers: showTickers ? tickerRows(quotes, options: options) : [],
            vixAlert: vixAlert(quotes, above: options.vixAlertAbove),
            headlines: options.showHeadlines
                ? rotatingHeadlines(sources.headlines.headlines(), count: options.headlineCount, rotateSeconds: options.headlineRotateSeconds, now: now).map { $0.title } : [],
            todos: topTodos(reminders, limit: options.todoCount),
            todoCount: openTodoCount(reminders),
            calendar: options.showCalendar ? nextEvent(sources.calendar.events(), now: now, options: options, calendar: calendar) : nil)
    }

    // Clock

    /// ("7:05", "PM") or ("19:05", "").
    public static func clockParts(_ date: Date, calendar: Calendar = .current, use24Hour: Bool = false) -> (String, String) {
        let s = DockFormat.clock(date, calendar: calendar, use24Hour: use24Hour)
        if use24Hour { return (s, "") }
        let p = s.split(separator: " ")
        return p.count == 2 ? (String(p[0]), p[1].uppercased()) : (s, "")
    }

    public static func dayName(_ date: Date, calendar: Calendar = .current) -> String {
        guard let w = calendar.dateComponents([.weekday], from: date).weekday, (1...7).contains(w) else { return DockFormat.unknown }
        return dayNames[w - 1]
    }

    // Weather

    public static func temp(_ c: Double?, fahrenheit: Bool) -> String {
        guard let c, c.isFinite, abs(c) < 1000 else { return DockFormat.unknown }
        return "\(Int((fahrenheit ? c * 9 / 5 + 32 : c).rounded()))°"
    }

    /// "3 pm" / "15".
    public static func hourLabel(_ d: Date, calendar: Calendar = .current, use24Hour: Bool) -> String {
        let h = calendar.dateComponents([.hour], from: d).hour ?? 0
        if use24Hour { return h < 10 ? "0\(h)" : "\(h)" }
        return "\(h % 12 == 0 ? 12 : h % 12) " + (h < 12 ? "am" : "pm")
    }

    public static func weather(_ w: WeatherSnapshot?, now: Date, options: HomeHubOptions, calendar: Calendar = .current) -> HomeHubWeather? {
        guard let w else { return nil }
        let f = options.useFahrenheit
        func hiLo(_ h: Double?, _ l: Double?) -> String {
            "\(HomeHubStrings.high) \(temp(h, fahrenheit: f)) \(HomeHubStrings.low) \(temp(l, fahrenheit: f))"
        }
        let next = Array(w.hourly.filter { $0.time >= now.addingTimeInterval(-1800) }.sorted { $0.time < $1.time }.prefix(max(0, options.hourlyCount)))
        let hours = next.map { HomeHubHourCell(label: hourLabel($0.time, calendar: calendar, use24Hour: options.use24Hour),
                                               temp: temp($0.tempC, fahrenheit: f),
                                               rain: $0.rainPercent.map { "\(min(max($0, 0), 100))%" } ?? DockFormat.unknown) }
        let days = w.daily.sorted { $0.date < $1.date }.prefix(max(0, options.dailyCount))
            .map { HomeHubDayCell(label: String(dayName($0.date, calendar: calendar).prefix(3)), hiLo: hiLo($0.hiC, $0.loC), summary: $0.summary ?? "") }
        return HomeHubWeather(now: temp(w.nowC, fahrenheit: f), summary: w.summary ?? "", hiLo: hiLo(w.hiC, w.loC),
                              hours: hours, days: Array(days),
                              rainAlert: rainAlert(next, threshold: options.rainAlertPercent, calendar: calendar, use24Hour: options.use24Hour))
    }

    /// First hour at or above the threshold: "Rain 3 pm (70%)". Unknown chances never alert.
    public static func rainAlert(_ hours: [WeatherHour], threshold: Int, calendar: Calendar = .current, use24Hour: Bool = false) -> String? {
        guard let h = hours.first(where: { ($0.rainPercent ?? -1) >= threshold }), let p = h.rainPercent else { return nil }
        return "\(HomeHubStrings.rainPrefix) \(hourLabel(h.time, calendar: calendar, use24Hour: use24Hour)) (\(min(p, 100))%)"
    }

    // Mac + PC tiles

    public static func tiles(mac: DockMacStats?, pcs: [DockPCStats], now: Date, settings: DockSettings) -> [HomeHubTile] {
        var out = [HomeHubTile(id: "mac", title: HomeHubStrings.macTitle, detail: DockFormat.macLine(mac), dimmed: mac == nil)]
        let rows = DockPCRows.build(pcs, now: now, settings: settings)
        if rows.isEmpty {
            out.append(HomeHubTile(id: "pc", title: HomeHubStrings.pcTitle, detail: DockFormat.unknown, dimmed: true))
        }
        for r in rows {
            // Away, stale or asleep say so in words (offline reads "PC offline"); live shows the numbers.
            out.append(HomeHubTile(id: r.id, title: r.name, detail: r.status ?? r.numbers ?? DockFormat.unknown, dimmed: r.dimmed))
        }
        return out
    }

    // Markets

    /// US regular session Mon-Fri 9:30-16:00 Eastern. Holidays are not modelled (shows as open).
    public static func isUSMarketOpen(_ now: Date, timeZone: TimeZone) -> Bool {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = timeZone
        let c = cal.dateComponents([.weekday, .hour, .minute], from: now)
        guard let w = c.weekday, (2...6).contains(w) else { return false }
        let m = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        return m >= 570 && m < 960
    }

    public static func price(_ v: Double?) -> String {
        guard let v, v.isFinite, abs(v) < 1e9 else { return DockFormat.unknown }
        let cents = Int((abs(v) * 100).rounded())
        let frac = cents % 100
        return (v < 0 ? "-" : "") + "\(cents / 100)." + (frac < 10 ? "0\(frac)" : "\(frac)")
    }
    public static func signedPercent(_ v: Double?) -> String {
        guard let v, v.isFinite, abs(v) < 1e6 else { return DockFormat.unknown }
        let t = Int((abs(v) * 100).rounded())
        let frac = t % 100
        return (v < 0 && t > 0 ? "-" : "+") + "\(t / 100)." + (frac < 10 ? "0\(frac)" : "\(frac)") + "%"
    }

    /// Configured stock tickers (last close, plus after-hours when known) then futures, in configured order.
    public static func tickerRows(_ quotes: [MarketQuote], options: HomeHubOptions) -> [HomeHubTickerRow] {
        func find(_ s: String) -> MarketQuote? { quotes.first { $0.symbol.uppercased() == s.uppercased() } }
        var rows: [HomeHubTickerRow] = []
        for s in options.tickers {
            let q = find(s)
            var t = "\(s.uppercased()) \(price(q?.last)) \(signedPercent(q?.changePercent))"
            if let q, q.afterHoursLast != nil || q.afterHoursPercent != nil {
                t += " \(HomeHubStrings.afterHours) \(price(q.afterHoursLast)) \(signedPercent(q.afterHoursPercent))"
            }
            rows.append(HomeHubTickerRow(id: s.uppercased(), text: t))
        }
        for s in options.futures {
            let q = find(s)
            rows.append(HomeHubTickerRow(id: s.uppercased(), text: "\(s.uppercased()) \(price(q?.last)) \(signedPercent(q?.changePercent))"))
        }
        return rows
    }

    /// VIX only appears when strictly above the threshold, e.g. "VIX 27.40".
    public static func vixAlert(_ quotes: [MarketQuote], above: Double) -> String? {
        guard let v = quotes.first(where: { $0.symbol.uppercased() == "VIX" || $0.symbol.uppercased() == "^VIX" })?.last,
              v.isFinite, v > above else { return nil }
        return "\(HomeHubStrings.vixPrefix) \(price(v))"
    }

    // Headlines

    /// A window of `count` headlines that advances by `count` every `rotateSeconds`, wrapping; fewer headlines than `count` show all.
    public static func rotatingHeadlines(_ all: [Headline], count: Int, rotateSeconds: Int, now: Date) -> [Headline] {
        let n = all.count, c = max(0, count)
        guard n > 0, c > 0 else { return [] }
        if n <= c { return all }
        let page = Int((now.timeIntervalSince1970 / Double(max(1, rotateSeconds))).rounded(.down))
        let start = (((page % n) * c) % n + n) % n
        return (0..<c).map { all[(start + $0) % n] }
    }

    // To-dos

    public static func openTodoCount(_ r: [DockReminderItem]) -> Int { r.filter { !$0.isDone }.count }

    /// Not-done reminders, soonest due first, undated last (ties by title).
    public static func topTodos(_ r: [DockReminderItem], limit: Int) -> [String] {
        r.filter { !$0.isDone }.sorted {
            switch ($0.due, $1.due) {
            case let (a?, b?): return a != b ? a < b : $0.title < $1.title
            case (_?, nil): return true
            case (nil, _?): return false
            case (nil, nil): return $0.title < $1.title
            }
        }.prefix(max(0, limit)).map { DockFormat.truncated($0.title, max: 40) }
    }

    // Calendar

    /// The next event that has not started. Flashes from `eventFlashMinutes` before start; the flash blinks once a second.
    public static func nextEvent(_ events: [HubCalendarEvent], now: Date, options: HomeHubOptions, calendar: Calendar = .current) -> HomeHubCalendar? {
        guard let e = events.filter({ $0.start > now }).min(by: { $0.start < $1.start }) else { return nil }
        let remaining = e.start.timeIntervalSince(now)
        let flashing = remaining <= Double(options.eventFlashMinutes) * 60
        let sec = Int(now.timeIntervalSince1970.rounded(.down))
        return HomeHubCalendar(title: DockFormat.truncated(e.title, max: 40),
                               startText: DockFormat.clock(e.start, calendar: calendar, use24Hour: options.use24Hour),
                               countdown: DockFormat.countdown(remaining), flashing: flashing,
                               flashOn: flashing ? sec % 2 == 0 : true)
    }
}
