// Built by Hari - MIT License
import XCTest
@testable import HariAIDock

private let et = MarketClock.easternCalendar
private func d(_ y: Int, _ m: Int, _ day: Int, _ h: Int, _ mi: Int = 0) -> Date {
    et.date(from: DateComponents(year: y, month: m, day: day, hour: h, minute: mi))!
}

struct FixedQuotes: QuotesProvider {
    var list: [DeskQuote]
    func quotes(for symbols: [String]) -> [DeskQuote] { list }
}

final class TradingDeskTests: XCTestCase {
    func testMergeDedupesAndCaps() {
        let m = DeskRules.mergeSymbols(core: ["SPY", "QQQ"], watchlist: ["qqq", "AMD", " ", "MSFT", "spy"], cap: 4)
        XCTAssertEqual(m, ["SPY", "QQQ", "AMD", "MSFT"])
        XCTAssertEqual(DeskRules.mergeSymbols(core: ["A", "B"], watchlist: ["C"], cap: 2), ["A", "B"])
    }

    func testChangeAndFlash() {
        XCTAssertEqual(DeskRules.changePercent(price: 102, previousClose: 100), 2, accuracy: 1e-9)
        XCTAssertEqual(DeskRules.changePercent(price: 5, previousClose: 0), 0)
        XCTAssertTrue(DeskRules.shouldFlash(changePercent: -2.0, threshold: 2))
        XCTAssertFalse(DeskRules.shouldFlash(changePercent: 1.99, threshold: 2))
        XCTAssertEqual(DeskRules.formatPercent(1.234), "+1.23%")
    }

    func testRotation() {
        var o = DeskOptions(); o.rotateSeconds = 10
        XCTAssertEqual(DeskRules.rotation(elapsed: 0, symbolCount: 3, options: o), .init(symbolIndex: 0, chart: .today))
        XCTAssertEqual(DeskRules.rotation(elapsed: 10, symbolCount: 3, options: o), .init(symbolIndex: 0, chart: .fiveDay))
        XCTAssertEqual(DeskRules.rotation(elapsed: 20, symbolCount: 3, options: o), .init(symbolIndex: 1, chart: .today))
        XCTAssertEqual(DeskRules.rotation(elapsed: 60, symbolCount: 3, options: o), .init(symbolIndex: 0, chart: .today))
        XCTAssertEqual(DeskRules.rotation(elapsed: 5, symbolCount: 0, options: o).symbolIndex, 0)
    }

    func testSignalsOnlyAGradeNewestCapped() {
        let t = Date(timeIntervalSince1970: 1000)
        let s = [DeskSignal(symbol: "A1", grade: "A", score: 9, reason: "r", at: t),
                 DeskSignal(symbol: "B1", grade: "B", score: 7, reason: "r", at: t + 50),
                 DeskSignal(symbol: "A2", grade: "A", score: 9, reason: "r", at: t + 10),
                 DeskSignal(symbol: "A3", grade: "A+", score: 9, reason: "r", at: t + 20),
                 DeskSignal(symbol: "A4", grade: "A", score: 9, reason: "r", at: t + 30)]
        XCTAssertEqual(DeskRules.latestASignals(s, max: 3).map(\.symbol), ["A4", "A3", "A2"])
    }

    func testClockOpenClosedWeekendHoliday() {
        let hol = StubHolidays(["2026-11-26"])   // Thanksgiving
        let c = MarketClock(holidays: hol)
        let open = c.status(at: d(2026, 11, 30, 14))         // Monday 2pm
        XCTAssertEqual(open.phase, .open); XCTAssertEqual(open.countdown, 7200, accuracy: 1); XCTAssertEqual(open.label, "Closes in 2h 00m")
        let pre = c.status(at: d(2026, 11, 30, 8, 30))
        XCTAssertEqual(pre.phase, .closed); XCTAssertEqual(pre.countdown, 3600, accuracy: 1)
        let sat = c.status(at: d(2026, 11, 28, 12))          // Saturday -> Monday open
        XCTAssertEqual(sat.phase, .closed); XCTAssertEqual(sat.countdown, d(2026, 11, 30, 9, 30).timeIntervalSince(d(2026, 11, 28, 12)), accuracy: 1)
        let thanksgiving = c.status(at: d(2026, 11, 26, 11))
        XCTAssertEqual(thanksgiving.phase, .closed)
        let after = c.status(at: d(2026, 11, 25, 17))        // Wed after close -> Fri open
        XCTAssertEqual(after.countdown, d(2026, 11, 27, 9, 30).timeIntervalSince(d(2026, 11, 25, 17)), accuracy: 1)
    }

    func testEarningsTodayAndWeek() {
        let now = d(2026, 11, 30, 10)   // Monday
        let e = [DeskEarning(symbol: "X", date: d(2026, 11, 30, 8)), DeskEarning(symbol: "Y", date: d(2026, 12, 3, 8)),
                 DeskEarning(symbol: "Z", date: d(2026, 12, 7, 8)), DeskEarning(symbol: "W", date: d(2026, 11, 27, 8))]
        XCTAssertEqual(DeskRules.earningsToday(e, now: now).map(\.symbol), ["X"])
        XCTAssertEqual(DeskRules.earningsThisWeek(e, now: now).map(\.symbol), ["X", "Y"])
    }

    func testFrameMerge() {
        let q = DeskQuote(symbol: "SPY", price: 103, previousClose: 100, today: [1, 2, 3], fiveDay: [3, 2])
        let m = TradingDeskModel(quotes: FixedQuotes(list: [q]), watchlist: StubWatchlist(["spy"]))
        let f = m.frame(now: d(2026, 11, 30, 10), elapsed: 0)
        XCTAssertEqual(f.tiles.count, 1); XCTAssertTrue(f.tiles[0].flash)
        XCTAssertEqual(f.rotatingPoints, [0, 0.5, 1])
    }

    /// Read-only guard: the desk models must never grow fields for positions, quantity, P&L, account, balance or orders.
    func testModelsHaveNoTradingFields() {
        let banned = ["position", "quantity", "qty", "shares", "pnl", "profit", "account", "balance", "order", "cost", "equity", "buy", "sell"]
        let samples: [Any] = [DeskQuote(symbol: "A", price: 1, previousClose: 1), DeskSignal(symbol: "A", grade: "A", score: 1, reason: "", at: Date()),
                              DeskEarning(symbol: "A", date: Date()), DeskTile(symbol: "A", price: 1, changePercent: 0, flash: false),
                              DeskOptions(), MarketStatus(phase: .open, countdown: 0, label: "")]
        let frame = DeskFrame(tiles: [], rotating: nil, rotatingChart: .today, rotatingPoints: [], market: MarketStatus(phase: .open, countdown: 0, label: ""),
                              signals: [], earningsToday: [], earningsWeek: [])
        for s in samples + [frame] {
            for child in Mirror(reflecting: s).children {
                let name = (child.label ?? "").lowercased()
                for b in banned { XCTAssertFalse(name.contains(b), "\(type(of: s)).\(name) looks like trading data") }
            }
        }
    }
}
