// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

private let cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
private let utc = TimeZone(identifier: "UTC")!
private func date(_ h: Int, _ m: Int = 0, _ s: Int = 0, day: Int = 30) -> Date {
    cal.date(from: DateComponents(year: 2026, month: 11, day: day, hour: h, minute: m, second: s))!
}

final class HomeHubModelTests: XCTestCase {
    func testClockAndDay() {
        let p = HomeHubModel.clockParts(date(19, 5), calendar: cal)
        XCTAssertEqual(p.0, "7:05"); XCTAssertEqual(p.1, "PM")
        XCTAssertEqual(HomeHubModel.clockParts(date(0, 9), calendar: cal).0, "12:09")
        XCTAssertEqual(HomeHubModel.clockParts(date(19, 5), calendar: cal, use24Hour: true).0, "19:05")
        XCTAssertEqual(HomeHubModel.clockParts(date(19, 5), calendar: cal, use24Hour: true).1, "")
        XCTAssertEqual(HomeHubModel.dayName(date(12), calendar: cal), "Monday")
    }

    func testTempUnitsAndUnknown() {
        XCTAssertEqual(HomeHubModel.temp(20, fahrenheit: false), "20°")
        XCTAssertEqual(HomeHubModel.temp(20, fahrenheit: true), "68°")
        XCTAssertEqual(HomeHubModel.temp(nil, fahrenheit: false), "—")
        XCTAssertEqual(HomeHubModel.temp(.nan, fahrenheit: false), "—")
    }

    func testWeatherNextHoursDaysAndRainAlert() {
        let hours = (1...8).map { WeatherHour(time: date(12 + $0), tempC: Double(10 + $0), rainPercent: $0 == 3 ? 70 : 10) }
        let days = (0..<5).map { WeatherDay(date: date(12, day: 30).addingTimeInterval(Double($0) * 86400), hiC: 15, loC: 5, summary: "Clear") }
        let w = HomeHubModel.weather(WeatherSnapshot(nowC: 12, summary: "Cloudy", hiC: 15, loC: 5, hourly: hours, daily: days),
                                     now: date(12), options: HomeHubOptions(), calendar: cal)!
        XCTAssertEqual(w.now, "12°"); XCTAssertEqual(w.hiLo, "H 15° L 5°")
        XCTAssertEqual(w.hours.count, 6); XCTAssertEqual(w.days.count, 3)
        XCTAssertEqual(w.hours[0].label, "1 pm")
        XCTAssertEqual(w.rainAlert, "Rain 3 pm (70%)")
        XCTAssertEqual(w.days[0].label, "Mon")
    }

    func testNoRainAlertWhenBelowThresholdOrUnknown() {
        let hs = [WeatherHour(time: date(13), rainPercent: 49), WeatherHour(time: date(14), rainPercent: nil)]
        XCTAssertNil(HomeHubModel.rainAlert(hs, threshold: 50, calendar: cal))
        XCTAssertNotNil(HomeHubModel.rainAlert(hs, threshold: 49, calendar: cal))
        XCTAssertNil(HomeHubModel.weather(nil, now: date(12), options: HomeHubOptions()))
    }

    func testTilesDashAndOffline() {
        let s = DockSettings()
        let t = HomeHubModel.tiles(mac: nil, pcs: [], now: date(12), settings: s)
        XCTAssertEqual(t.map { $0.detail }, ["CPU — · — · RAM —", "—"])
        let off = HomeHubModel.tiles(mac: DockMacStats(cpuLoad: 5), pcs: [DockPCStats(deviceID: "p", name: "Gaming PC", link: .offline)], now: date(12), settings: s)
        XCTAssertEqual(off[1].detail, "PC offline"); XCTAssertTrue(off[1].dimmed)
        XCTAssertEqual(off[0].detail, "CPU 5% · — · RAM —")
        let live = HomeHubModel.tiles(mac: nil, pcs: [DockPCStats(deviceID: "p", name: "Gaming PC", link: .live, receivedAt: date(12), cpuLoad: 30)], now: date(12), settings: s)
        XCTAssertEqual(live[1].detail, "CPU 30% · GPU — · RAM —")
    }

    func testMarketSessionHours() {
        let ny = TimeZone(identifier: "America/New_York")!
        // 2026-11-30 is a Monday; EST = UTC-5.
        XCTAssertTrue(HomeHubModel.isUSMarketOpen(date(15), timeZone: ny))     // 10:00 ET
        XCTAssertFalse(HomeHubModel.isUSMarketOpen(date(14, 29), timeZone: ny)) // 9:29 ET
        XCTAssertFalse(HomeHubModel.isUSMarketOpen(date(21, 0), timeZone: ny))  // 16:00 ET
        XCTAssertFalse(HomeHubModel.isUSMarketOpen(date(15, day: 28), timeZone: ny)) // Saturday
    }

    func testTickerRowsAndFormatting() {
        let q = [MarketQuote(symbol: "SPY", last: 512.3, changePercent: 0.4, afterHoursLast: 513.05, afterHoursPercent: -0.2),
                 MarketQuote(symbol: "ES", last: 5130, changePercent: 0.1)]
        let rows = HomeHubModel.tickerRows(q, options: HomeHubOptions())
        XCTAssertEqual(rows.map { $0.text }, ["SPY 512.30 +0.40% AH 513.05 -0.20%", "QQQ — —", "ES 5130.00 +0.10%", "NQ — —"])
        XCTAssertEqual(HomeHubModel.signedPercent(-0.001), "+0.00%")
    }

    func testVixOnlyAboveThreshold() {
        XCTAssertNil(HomeHubModel.vixAlert([MarketQuote(symbol: "VIX", last: 25)], above: 25))
        XCTAssertNil(HomeHubModel.vixAlert([], above: 25))
        XCTAssertEqual(HomeHubModel.vixAlert([MarketQuote(symbol: "^VIX", last: 27.4)], above: 25), "VIX 27.40")
    }

    func testHeadlineRotation() {
        let hs = (0..<7).map { Headline(id: "\($0)", title: "H\($0)") }
        func ids(_ t: TimeInterval) -> [String] {
            HomeHubModel.rotatingHeadlines(hs, count: 3, rotateSeconds: 20, now: Date(timeIntervalSince1970: t)).map { $0.id }
        }
        XCTAssertEqual(ids(0), ["0", "1", "2"])
        XCTAssertEqual(ids(19), ["0", "1", "2"])
        XCTAssertEqual(ids(20), ["3", "4", "5"])
        XCTAssertEqual(ids(40), ["6", "0", "1"])
        XCTAssertEqual(HomeHubModel.rotatingHeadlines(Array(hs.prefix(2)), count: 3, rotateSeconds: 20, now: Date()).count, 2)
        XCTAssertTrue(HomeHubModel.rotatingHeadlines([], count: 3, rotateSeconds: 20, now: Date()).isEmpty)
    }

    func testTodosTopThreeAndCount() {
        let r = [DockReminderItem(id: "1", title: "Undated B", due: nil),
                 DockReminderItem(id: "2", title: "Later", due: date(18)),
                 DockReminderItem(id: "3", title: "Done", due: date(9), isDone: true),
                 DockReminderItem(id: "4", title: "Soon", due: date(13)),
                 DockReminderItem(id: "5", title: "Undated A", due: nil)]
        XCTAssertEqual(HomeHubModel.topTodos(r, limit: 3), ["Soon", "Later", "Undated A"])
        XCTAssertEqual(HomeHubModel.openTodoCount(r), 4)
    }

    func testNextEventCountdownAndFlash() {
        let evs = [HubCalendarEvent(id: "past", title: "Old", start: date(11)),
                   HubCalendarEvent(id: "b", title: "Later", start: date(16)),
                   HubCalendarEvent(id: "a", title: "Standup", start: date(12, 30))]
        let o = HomeHubOptions()
        let far = HomeHubModel.nextEvent(evs, now: date(12), options: o, calendar: cal)!
        XCTAssertEqual(far.title, "Standup"); XCTAssertEqual(far.countdown, "30:00"); XCTAssertEqual(far.startText, "12:30 pm")
        XCTAssertFalse(far.flashing); XCTAssertTrue(far.flashOn)
        let edge = HomeHubModel.nextEvent(evs, now: date(12, 20), options: o, calendar: cal)!
        XCTAssertTrue(edge.flashing)                                  // exactly 10:00 away
        XCTAssertFalse(HomeHubModel.nextEvent(evs, now: date(12, 19, 59), options: o, calendar: cal)!.flashing)
        let on = HomeHubModel.nextEvent(evs, now: date(12, 25, 0), options: o, calendar: cal)!
        let off = HomeHubModel.nextEvent(evs, now: date(12, 25, 1), options: o, calendar: cal)!
        XCTAssertNotEqual(on.flashOn, off.flashOn)
        XCTAssertNil(HomeHubModel.nextEvent(evs, now: date(17), options: o, calendar: cal))
    }

    func testBuildHidesMarketTickersInSessionButKeepsVix() {
        var src = ClosureDockSource()
        src.reminderItems = { [DockReminderItem(id: "1", title: "Call", due: nil)] }
        var hub = HomeHubSources(mac: src, pcs: src, schedule: src)
        struct Q: MarketQuoteProvider { func quotes() -> [MarketQuote] { [MarketQuote(symbol: "VIX", last: 30)] } }
        hub.markets = Q()
        let open = HomeHubModel.build(now: date(15), sources: hub, calendar: cal)
        XCTAssertTrue(open.tickers.isEmpty); XCTAssertEqual(open.vixAlert, "VIX 30.00")
        let closed = HomeHubModel.build(now: date(23), sources: hub, calendar: cal)
        XCTAssertEqual(closed.tickers.count, 4)
        XCTAssertEqual(closed.todos, ["Call"]); XCTAssertEqual(closed.todoCount, 1)
        XCTAssertEqual(closed.clock, "11:00"); XCTAssertEqual(closed.date, "Mon 30 Nov")
        var off = HomeHubOptions(); off.showMarkets = false; off.showTodos = false
        let hidden = HomeHubModel.build(now: date(23), sources: hub, options: off, calendar: cal)
        XCTAssertTrue(hidden.tickers.isEmpty); XCTAssertNil(hidden.vixAlert); XCTAssertEqual(hidden.todoCount, 0)
    }
}
