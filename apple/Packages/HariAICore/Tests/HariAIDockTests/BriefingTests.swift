// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

private func cal(_ tz: String = "UTC") -> Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: tz)!; return c }
private func at(_ y: Int, _ mo: Int, _ d: Int, _ h: Int = 0, _ mi: Int = 0, tz: String = "UTC") -> Date {
    cal(tz).date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
}
private let now = at(2026, 12, 1, 7, 0)   // a Tuesday

private func fixture() -> BriefingInput {
    BriefingInput(
        weather: BriefingWeather(nowDegrees: 54.4, highDegrees: 61.2, lowDegrees: 48.7, rainChancePercent: 33),
        events: [BriefingEvent(title: "Design review", start: at(2026, 12, 1, 14, 30)),
                 BriefingEvent(title: "Standup #12 - team", start: at(2026, 12, 1, 9, 30)),
                 BriefingEvent(title: "Lunch", start: at(2026, 12, 1, 12))],
        es: DeskQuote(symbol: "ES", price: 5025, previousClose: 5000), nq: DeskQuote(symbol: "NQ", price: 17900, previousClose: 18000),
        vix: DeskQuote(symbol: "VIX", price: 22.34, previousClose: 20),
        deskQuotes: [DeskQuote(symbol: "NVDA", price: 103.2, previousClose: 100), DeskQuote(symbol: "AAPL", price: 100.5, previousClose: 100),
                     DeskQuote(symbol: "TSLA", price: 97.2, previousClose: 100), DeskQuote(symbol: "SPY", price: 100.1, previousClose: 100),
                     DeskQuote(symbol: "VIX", price: 50, previousClose: 20)],
        todos: [BriefingTodo(title: "Renew domain", created: at(2026, 11, 20)), BriefingTodo(title: "Call dentist", created: at(2026, 11, 1)),
                BriefingTodo(title: "Fix the printer", created: at(2026, 11, 10)), BriefingTodo(title: "Buy cable", created: at(2026, 11, 25)),
                BriefingTodo(title: "Water plants", created: at(2026, 11, 29))],
        commits: [BriefingCommit(repo: "pc-manager", subject: "feat(dock): add clock tile 1a2b3c4d5e (#42)"),
                  BriefingCommit(repo: "pc-manager", subject: "fix: handle 100% cpu reading"),
                  BriefingCommit(repo: "pc-manager", subject: "fix: handle 100% cpu reading"),
                  BriefingCommit(repo: "pc-manager", subject: "chore: bump deps"),
                  BriefingCommit(repo: "pc-manager", subject: "docs: update readme"),
                  BriefingCommit(repo: "hari-ai", subject: "Add voice mic release")])
}

final class BriefingComposerTests: XCTestCase {
    let composer = BriefingComposer(calendar: cal())

    func testFullBriefingOrderAndContent() {
        let b = composer.compose(fixture(), now: now)
        XCTAssertEqual(b.sections.map(\.id), [.weatherCalendar, .market, .tasks, .recap])
        XCTAssertEqual(b.title, "Morning briefing")
        let t = b.text
        XCTAssertTrue(t.contains("Right now it is 54 degrees."))
        XCTAssertTrue(t.contains("high is 61 degrees and the low is 49 degrees"))
        XCTAssertTrue(t.contains("chance of rain is 30 percent"))
        XCTAssertTrue(t.contains("You have 3 events today. First up is Standup team at 9:30 AM."))
        XCTAssertTrue(t.contains("Before the open, S and P futures are up 0.5 percent."))
        XCTAssertTrue(t.contains("Nasdaq futures are down 0.6 percent."))
        XCTAssertTrue(t.contains("The VIX is at 22.3."))
        XCTAssertFalse(t.contains("That is high"))
        XCTAssertTrue(t.contains("Top movers: NVDA up 3.2 percent, TSLA down 2.8 percent, and AAPL up 0.5 percent."))
        XCTAssertTrue(t.contains("You have 5 open tasks. Oldest first: Call dentist, Fix the printer, and Renew domain."))
        XCTAssertTrue(t.contains("pc manager had 5 commits. Highlights: add clock tile, handle 100 percent cpu reading, and bump deps."))
        XCTAssertTrue(t.contains("hari ai had one commit."))
        XCTAssertFalse(t.contains("1a2b3c"))
    }

    func testSectionOrderInText() {
        let t = composer.compose(fixture(), now: now).text
        let marks = ["Right now", "Before the open", "open tasks", "Overnight build recap"].map { t.range(of: $0)!.lowerBound }
        XCTAssertEqual(marks, marks.sorted())
    }

    func testPartialInputsSkipSectionsSilently() {
        var i = BriefingInput(); i.todos = [BriefingTodo(title: "One thing", created: now)]
        let b = composer.compose(i, now: now)
        XCTAssertEqual(b.sections.map(\.id), [.tasks])
        XCTAssertTrue(b.text.contains("You have one open task. Oldest first: One thing."))
        XCTAssertFalse(b.text.lowercased().contains("unavailable"))
        XCTAssertEqual(composer.compose(BriefingInput(), now: now).sections.count, 0)
        var w = BriefingInput(); w.weather = BriefingWeather(highDegrees: 70)
        XCTAssertEqual(composer.compose(w, now: now).sections.first?.text, "Today's high is 70 degrees.")
        var e = BriefingInput(); e.events = []
        XCTAssertEqual(composer.compose(e, now: now).sections.first?.text, "Your calendar is clear today.")
    }

    func testVixOnlyAboveTwentyAndFlaggedAbove25() {
        var i = BriefingInput()
        i.vix = DeskQuote(symbol: "VIX", price: 19.9, previousClose: 20)
        XCTAssertFalse(composer.compose(i, now: now).text.contains("VIX"))
        i.vix = DeskQuote(symbol: "VIX", price: 20.0, previousClose: 20)
        XCTAssertFalse(composer.compose(i, now: now).text.contains("VIX"))
        i.vix = DeskQuote(symbol: "VIX", price: 21, previousClose: 20)
        XCTAssertTrue(composer.compose(i, now: now).text.contains("The VIX is at 21.0."))
        i.vix = DeskQuote(symbol: "VIX", price: 27.5, previousClose: 20)
        XCTAssertTrue(composer.compose(i, now: now).text.contains("The VIX is at 27.5. That is high."))
    }

    func testMoversRankedByAbsoluteChangeAndSkipBadQuotes() {
        var i = BriefingInput()
        i.deskQuotes = [DeskQuote(symbol: "A", price: 101, previousClose: 100), DeskQuote(symbol: "B", price: 90, previousClose: 100),
                        DeskQuote(symbol: "C", price: 105, previousClose: 100), DeskQuote(symbol: "D", price: 99.5, previousClose: 100),
                        DeskQuote(symbol: "Z", price: 5, previousClose: 0)]
        let t = composer.compose(i, now: now).text
        XCTAssertTrue(t.contains("Top movers: B down 10 percent, C up 5.0 percent, and A up 1.0 percent."))
        XCTAssertFalse(t.contains("Z "))
    }

    func testAfterCloseWording() {
        let late = at(2026, 12, 1, 16, 30, tz: "America/New_York")
        let b = composer.compose(fixture(), kind: .catchUp, now: late)
        XCTAssertTrue(b.marketReadsAsClose)
        XCTAssertTrue(b.text.contains("At the close, S and P futures finished up 0.5 percent."))
        XCTAssertTrue(b.text.contains("Nasdaq futures finished down 0.6 percent."))
        XCTAssertTrue(b.text.contains("The VIX closed at 22.3."))
        XCTAssertTrue(b.text.contains("Biggest movers today:"))
        XCTAssertFalse(b.text.contains("Before the open"))
        let early = composer.compose(fixture(), kind: .catchUp, now: at(2026, 12, 1, 15, 59, tz: "America/New_York"))
        XCTAssertFalse(early.marketReadsAsClose)
        XCTAssertTrue(early.text.contains("Before the open"))
    }

    func testCatchUpTitleAndRecapFlag() {
        let c = composer.compose(fixture(), kind: .catchUp, now: at(2026, 12, 1, 11))
        XCTAssertEqual(c.title, "Catch-up")
        XCTAssertTrue(c.recapStaysUntilKeyPress)
        XCTAssertNotNil(c.recapText)
        XCTAssertTrue(c.text.hasPrefix("Here is your catch up."))
        XCTAssertFalse(composer.compose(fixture(), now: now).recapStaysUntilKeyPress)
    }

    func testRecapIgnoresCommitsBeforeLastSleep() {
        var i = BriefingInput(); i.sinceLastSleep = at(2026, 12, 1, 1)
        i.commits = [BriefingCommit(repo: "a", subject: "old work", date: at(2026, 11, 30, 20)),
                     BriefingCommit(repo: "a", subject: "new work", date: at(2026, 12, 1, 3))]
        let t = composer.compose(i, now: now).text
        XCTAssertTrue(t.contains("a had one commit. Highlights: new work."))
        XCTAssertFalse(t.contains("old work"))
    }

    func testAloudFormattingHasNoBadSymbols() {
        var i = fixture()
        i.commits.append(BriefingCommit(repo: "x_y", subject: "feat: *bold* # heading - dash `code` \u{1F680} [link](http://x) a1b2c3d4e5f6"))
        i.todos.append(BriefingTodo(title: "- [ ] **Pay** #rent 50% & more \u{1F389}", created: at(2026, 10, 1)))
        i.weather = BriefingWeather(nowDegrees: -4.6, highDegrees: -1, lowDegrees: -9, rainChancePercent: 0)
        i.es = DeskQuote(symbol: "ES", price: 4900, previousClose: 5000)
        for kind in [BriefingKind.morning, .catchUp] {
            let t = composer.compose(i, kind: kind, now: now).text
            for bad in ["%", "#", "*", "-", "`", "_", "[", "]", "(", ")", "&", "=", "/"] { XCTAssertFalse(t.contains(bad), "contains \(bad)") }
            XCTAssertFalse(t.unicodeScalars.contains { $0.value >= 0x1F000 })
        }
        let t = composer.compose(i, now: now).text
        XCTAssertTrue(t.contains("minus 5 degrees"))
        XCTAssertTrue(t.contains("No rain is expected."))
        XCTAssertTrue(t.contains("S and P futures are down 2.0 percent."))
        XCTAssertTrue(t.contains("Pay rent 50 percent and more"))
    }

    func testNasdaqFirstIsCapitalised() {
        var i = fixture(); i.es = nil
        let t = composer.compose(i, now: now).text
        XCTAssertTrue(t.contains("Before the open, Nasdaq futures are down 0.6 percent."))
        XCTAssertFalse(t.contains("nasdaq"))
    }

    func testSpokenTimes() {
        func first(_ h: Int, _ m: Int) -> String {
            var i = BriefingInput(); i.events = [BriefingEvent(title: "Call", start: at(2026, 12, 1, h, m))]
            return composer.compose(i, now: now).text
        }
        XCTAssertTrue(first(9, 30).contains("Call at 9:30 AM."))
        XCTAssertTrue(first(9, 5).contains("at 9:05 AM."))
        XCTAssertTrue(first(9, 0).contains("at 9 AM."))
        XCTAssertTrue(first(12, 0).contains("at noon."))
        XCTAssertTrue(first(15, 45).contains("at 3:45 PM."))
    }

    func testApostrophesKept() {
        XCTAssertEqual(BriefingComposer.speakable("It's the cat's, don't *stop*"), "It's the cat's, don't stop")
        XCTAssertEqual(BriefingComposer.speakable("'quoted' word"), "quoted word")
    }

    func testCloseUsesEasternTimeInOtherZones() {
        let chi = BriefingComposer(calendar: cal("America/Chicago"))
        let atClose = chi.compose(fixture(), now: at(2026, 12, 1, 15, 0, tz: "America/Chicago"))
        XCTAssertTrue(atClose.marketReadsAsClose)
        XCTAssertTrue(atClose.text.contains("At the close, S and P futures"))
        XCTAssertFalse(chi.compose(fixture(), now: at(2026, 12, 1, 14, 59, tz: "America/Chicago")).marketReadsAsClose)
    }

    func testFlatAndRounding() {
        XCTAssertEqual(BriefingComposer.move(0.04), "flat")
        XCTAssertEqual(BriefingComposer.move(12.6), "up 13 percent")
        XCTAssertEqual(BriefingComposer.move(-0.96), "down 1.0 percent")
        XCTAssertEqual(BriefingComposer.degrees(54.5), "55 degrees")
    }

    func testLengthCap() {
        var i = fixture()
        i.commits = (0..<30).flatMap { r in (0..<5).map { BriefingCommit(repo: "repo number \(r)", subject: "implement the thing number \($0) with many extra words here") } }
        i.todos = (0..<10).map { BriefingTodo(title: "a long task title that goes on and on for a while \($0)", created: at(2026, 11, 1 + $0)) }
        let b = composer.compose(i, now: now)
        XCTAssertLessThanOrEqual(b.wordCount, 220)
        XCTAssertEqual(b.sections.prefix(3).map(\.id), [.weatherCalendar, .market, .tasks])   // the front is kept, the tail is trimmed
        var tiny = composer; tiny.maxWords = 40
        XCTAssertLessThanOrEqual(tiny.compose(i, now: now).wordCount, 40)
        XCTAssertLessThanOrEqual(composer.compose(fixture(), now: now).wordCount, 220)
    }
}

final class BriefingSchedulerTests: XCTestCase {
    let s = BriefingScheduler(calendar: cal())

    func testOnTimeRunsMorningOnceThenSkips() {
        let store = InMemoryBriefingRunStore(lastRunDay: "2026-11-30")
        XCTAssertEqual(s.claim(now: at(2026, 12, 1, 7, 0), store: store), .run(.morning))
        XCTAssertEqual(store.lastRunDay(), "2026-12-01")
        XCTAssertEqual(s.claim(now: at(2026, 12, 1, 7, 1), store: store), .skip(.alreadyRanToday))
    }

    func testBeforeRunTimeSkips() {
        let store = InMemoryBriefingRunStore()
        XCTAssertEqual(s.decide(now: at(2026, 12, 1, 6, 59), store: store), .skip(.beforeRunTime))
        XCTAssertNil(store.lastRunDay())
    }

    func testWokeLateIsCatchUpOnceAnyTimeThatDay() {
        let store = InMemoryBriefingRunStore(lastRunDay: "2026-11-30")
        XCTAssertEqual(s.claim(now: at(2026, 12, 1, 16, 0), store: store), .run(.catchUp))
        XCTAssertEqual(s.claim(now: at(2026, 12, 1, 16, 5), store: store), .skip(.alreadyRanToday))
        XCTAssertEqual(s.claim(now: at(2026, 12, 1, 23, 59), store: store), .skip(.alreadyRanToday))
        XCTAssertEqual(s.decide(now: at(2026, 12, 1, 7, 16), store: InMemoryBriefingRunStore()), .run(.catchUp))
        XCTAssertEqual(s.decide(now: at(2026, 12, 1, 7, 14), store: InMemoryBriefingRunStore()), .run(.morning))
    }

    func testAlreadyRanTodayEvenIfRecordedEarlier() {
        let store = InMemoryBriefingRunStore(lastRunDay: "2026-12-01")
        XCTAssertEqual(s.decide(now: at(2026, 12, 1, 18), store: store), .skip(.alreadyRanToday))
    }

    func testNextDayRunsAgain() {
        let store = InMemoryBriefingRunStore()
        XCTAssertEqual(s.claim(now: at(2026, 12, 1, 7), store: store), .run(.morning))
        XCTAssertEqual(s.claim(now: at(2026, 12, 2, 13), store: store), .run(.catchUp))
        XCTAssertEqual(s.claim(now: at(2026, 12, 3, 7), store: store), .run(.morning))
    }

    func testWeekendSkipAndMondayCatchUp() {
        let store = InMemoryBriefingRunStore(lastRunDay: "2026-12-04")
        XCTAssertEqual(s.decide(now: at(2026, 12, 5, 7), store: store), .skip(.weekend))
        XCTAssertEqual(s.decide(now: at(2026, 12, 6, 12), store: store), .skip(.weekend))
        XCTAssertEqual(s.claim(now: at(2026, 12, 7, 15), store: store), .run(.catchUp))
        var weekends = s; weekends.skipWeekends = false
        XCTAssertEqual(weekends.decide(now: at(2026, 12, 5, 7), store: InMemoryBriefingRunStore()), .run(.morning))
    }

    func testDSTSpringForwardAndFallBack() {
        let ny = "America/New_York"
        let sn = BriefingScheduler(calendar: cal(ny))
        // Monday March 9 2026, the day after spring forward: 07:00 EDT is 11:00 UTC.
        let store = InMemoryBriefingRunStore(lastRunDay: "2026-03-06")
        XCTAssertEqual(sn.decide(now: at(2026, 3, 9, 10, 59), store: store), .skip(.beforeRunTime))
        XCTAssertEqual(sn.decide(now: at(2026, 3, 9, 11), store: store), .run(.morning))
        XCTAssertEqual(sn.decide(now: at(2026, 3, 9, 12), store: store), .run(.catchUp))      // 08:00 EDT
        XCTAssertEqual(sn.nextRun(after: at(2026, 3, 6, 20, tz: ny)), at(2026, 3, 9, 7, tz: ny))
        XCTAssertEqual(sn.nextRun(after: at(2026, 3, 6, 20, tz: ny)), at(2026, 3, 9, 11))
        // Fall back: Monday Nov 2 2026, 07:00 EST is 12:00 UTC; the day keys stay one per local day.
        XCTAssertEqual(sn.nextRun(after: at(2026, 10, 30, 20, tz: ny)), at(2026, 11, 2, 12))
        XCTAssertEqual(sn.nextRun(after: at(2026, 10, 29, 20, tz: ny)), at(2026, 10, 30, 11))  // still EDT
        let fall = InMemoryBriefingRunStore(lastRunDay: "2026-10-30")
        XCTAssertEqual(sn.claim(now: at(2026, 11, 2, 12), store: fall), .run(.morning))
        XCTAssertEqual(sn.claim(now: at(2026, 11, 2, 21), store: fall), .skip(.alreadyRanToday))
        // Late local evening near midnight belongs to its own local day, not the UTC day.
        XCTAssertEqual(sn.dayKey(at(2026, 3, 10, 3, 30)), "2026-03-09")   // 23:30 EDT on the 9th
    }

    func testNextRunSkipsWeekend() {
        XCTAssertEqual(s.nextRun(after: at(2026, 12, 4, 8)), at(2026, 12, 7, 7))
        XCTAssertEqual(s.nextRun(after: at(2026, 12, 1, 6)), at(2026, 12, 1, 7))
    }
}
