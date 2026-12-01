// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

private var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }
private func at(_ d: Int, _ h: Int, _ mi: Int = 0) -> Date { utc.date(from: DateComponents(year: 2026, month: 12, day: d, hour: h, minute: mi))! }
private let now = at(1, 7)

final class BriefingFrameTests: XCTestCase {
    let builder = BriefingFrameBuilder(composer: BriefingComposer(calendar: utc))

    func testEmptyInputFailsSoftWithFourCards() {
        let f = builder.build(BriefingInput(), now: now)
        XCTAssertEqual(f.title, "Morning briefing")
        XCTAssertEqual(f.cards.map(\.id), [.weatherCalendar, .market, .tasks, .recap])
        XCTAssertEqual(f.cards[0].rows, [BriefingRow(label: "Weather", value: "Not connected"), BriefingRow(label: "Calendar", value: "Not connected")])
        XCTAssertEqual(f.cards[1].emptyText, "—")
        XCTAssertEqual(f.cards[2].emptyText, "Nothing open")
        XCTAssertEqual(f.cards[3].emptyText, "No commits")
        XCTAssertFalse(f.keepRecapUntilKeyPress)
    }

    func testWeatherAndCalendarCapsAndMoreText() {
        var i = BriefingInput()
        i.weather = BriefingWeather(nowDegrees: 54.4, highDegrees: 61.2, lowDegrees: 48.7, rainChancePercent: 33)
        i.events = (0..<5).map { BriefingEvent(title: "  Event \($0) ", start: at(1, 9 + $0, 30)) }.reversed()
        let c = builder.build(i, now: now).cards[0]
        XCTAssertEqual(c.rows.prefix(3), [BriefingRow(label: "Now", value: "54°"), BriefingRow(label: "High 61°  Low 49°"), BriefingRow(label: "Rain", value: "30%")])
        XCTAssertEqual(Array(c.rows.dropFirst(3)), [BriefingRow(label: "Event 0", value: "9:30 AM"), BriefingRow(label: "Event 1", value: "10:30 AM"),
                                                    BriefingRow(label: "Event 2", value: "11:30 AM")])
        XCTAssertEqual(c.moreText, "+2 more")
        i.events = []
        XCTAssertEqual(builder.build(i, now: now).cards[0].rows.last, BriefingRow(label: "Calendar clear"))
        i.weather = BriefingWeather()
        XCTAssertEqual(builder.build(i, now: now).cards[0].rows.first, BriefingRow(label: "Weather", value: "—"))
    }

    func testMarketRowsAreQuotesOnlyAndCapped() {
        var i = BriefingInput()
        i.es = DeskQuote(symbol: "ES", price: 5025, previousClose: 5000)
        i.nq = DeskQuote(symbol: "NQ", price: 17900, previousClose: 18000)
        i.vix = DeskQuote(symbol: "VIX", price: 22.34, previousClose: 20)
        i.deskQuotes = [DeskQuote(symbol: "NVDA", price: 103.2, previousClose: 100), DeskQuote(symbol: "AAPL", price: 100.5, previousClose: 100),
                        DeskQuote(symbol: "TSLA", price: 97.2, previousClose: 100), DeskQuote(symbol: "SPY", price: 100.1, previousClose: 100),
                        DeskQuote(symbol: "VIX", price: 50, previousClose: 20), DeskQuote(symbol: "BAD", price: 5, previousClose: 0)]
        let c = builder.build(i, now: now).cards[1]
        XCTAssertEqual(c.title, "Market · Pre-open")
        XCTAssertEqual(c.rows, [BriefingRow(label: "S&P futures", value: "+0.5%"), BriefingRow(label: "Nasdaq futures", value: "-0.6%"),
                                BriefingRow(label: "VIX", value: "22.3"), BriefingRow(label: "NVDA", value: "+3.2%"),
                                BriefingRow(label: "TSLA", value: "-2.8%"), BriefingRow(label: "AAPL", value: "+0.5%")])
        XCTAssertNil(c.emptyText)
        XCTAssertEqual(builder.build(i, now: at(1, 22)).cards[1].title, "Market · Close")   // 17:00 US Eastern
    }

    func testTasksOldestFirstCountAndMore() {
        var i = BriefingInput()
        i.todos = [("c", 3), ("a", 1), ("d", 4), ("b", 2), ("e", 5)].map { BriefingTodo(title: $0.0, created: at($0.1, 8)) }
        let c = builder.build(i, now: now).cards[2]
        XCTAssertEqual(c.title, "Tasks · 5")
        XCTAssertEqual(c.rows.map(\.label), ["a", "b", "c"])
        XCTAssertEqual(c.moreText, "+2 more")
        i.todos = [BriefingTodo(title: "  ", created: now)]
        XCTAssertEqual(builder.build(i, now: now).cards[2].rows, [BriefingRow(label: "—")])
        XCTAssertNil(builder.build(i, now: now).cards[2].moreText)
    }

    func testRecapGroupsByRepoRespectsSinceAndCaps() {
        var i = BriefingInput()
        i.sinceLastSleep = at(1, 0)
        i.commits = (0..<3).map { _ in BriefingCommit(repo: "alpha", subject: "x", date: at(1, 3)) }
            + [BriefingCommit(repo: "beta", subject: "x"), BriefingCommit(repo: "gamma", subject: "x"), BriefingCommit(repo: "delta", subject: "x"),
               BriefingCommit(repo: "old", subject: "x", date: at(1, 0).addingTimeInterval(-60))]
        let c = builder.build(i, kind: .catchUp, now: now)
        XCTAssertTrue(c.keepRecapUntilKeyPress)
        XCTAssertEqual(c.title, "Catch-up")
        let r = c.cards[3]
        XCTAssertEqual(r.title, "Overnight · 6")
        XCTAssertEqual(r.rows, [BriefingRow(label: "alpha", value: "3 commits"), BriefingRow(label: "beta", value: "1 commit"), BriefingRow(label: "delta", value: "1 commit")])
        XCTAssertEqual(r.moreText, "+1 more")
    }

    func testPercentFormatting() {
        XCTAssertEqual(BriefingFrameBuilder.percent(0.04), "0.0%")
        XCTAssertEqual(BriefingFrameBuilder.percent(-0.04), "0.0%")
        XCTAssertEqual(BriefingFrameBuilder.percent(12.34), "+12.3%")
        XCTAssertEqual(BriefingFrameBuilder.percent(-2.76), "-2.8%")
    }
}
