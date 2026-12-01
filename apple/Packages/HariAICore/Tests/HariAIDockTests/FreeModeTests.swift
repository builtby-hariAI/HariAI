// Built by Hari - MIT License
import XCTest
@testable import HariAIDock

private let cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
private func day(_ d: Int) -> Date { cal.date(from: DateComponents(year: 2026, month: 11, day: d, hour: 10))! }
private let now = day(28)

private func tasks(_ n: Int) -> [FreeModeTask] {
    (0..<n).map { FreeModeTask(title: "Task \($0)", file: "f\($0).md", date: day(27 - $0)) }   // later index = older
}

final class FreeModeTests: XCTestCase {
    func build(_ s: FreeModeSources, _ o: FreeModeOptions = FreeModeOptions()) -> FreeModeFrame {
        FreeModeModel.build(now: now, sources: s, options: o, calendar: cal)
    }

    func testFinishOldestFirstCapAndTotal() {
        let f = build(FreeModeSources(tasks: StubTaskSource(tasks(8)))).finish!
        XCTAssertEqual(f.rows.count, 5); XCTAssertEqual(f.totalCount, 8)
        XCTAssertEqual(f.rows.first?.title, "Task 7")
        XCTAssertEqual(f.rows.first?.detail, "f7.md · 8 days")
        XCTAssertNil(f.emptyText)
        XCTAssertEqual(f.moreText, "3 more")
        XCTAssertNil(build(FreeModeSources(tasks: StubTaskSource(tasks(2)))).finish!.moreText)
    }

    func testGymAndFoodListsAreCapped() {
        let many = (0..<9).map { "x\($0)" }
        let g = build(FreeModeSources(gym: StubGymSource(FreeModeGymPlan(isTrainingDay: true, title: "Legs", items: many)),
                                      food: StubFoodSource(many))).gymFood!
        XCTAssertEqual(g.gymItems.count, FreeModeModel.maxListLines)
        XCTAssertEqual(g.foodLines.count, FreeModeModel.maxListLines)
    }

    func testAgeTextForms() {
        let s = FreeModeSources(tasks: StubTaskSource([
            FreeModeTask(title: "a", file: "a.md", date: day(28)), FreeModeTask(title: "b", file: "b.md", date: day(27))]))
        let r = build(s).finish!.rows
        XCTAssertEqual(r[0].detail, "b.md · 1 day"); XCTAssertEqual(r[1].detail, "a.md · today")
    }

    func testIdeasNewestFirstCap4() {
        let ideas = (0..<6).map { FreeModeIdea(title: "I\($0)", firstLine: "l\($0)", date: day(20 + $0)) }
        let i = build(FreeModeSources(ideas: StubIdeaSource(ideas))).ideas!
        XCTAssertEqual(i.rows.map { $0.title }, ["I5", "I4", "I3", "I2"])
    }

    func testActivitiesCap3() {
        let a = (0..<5).map { FreeModeActivity(title: "A\($0)") }
        XCTAssertEqual(build(FreeModeSources(activities: StubActivitySource(a))).fun!.activities.count, 3)
    }

    func testNotConnectedStates() {
        let f = build(FreeModeSources())
        XCTAssertEqual(f.finish?.emptyText, "Not connected")
        XCTAssertEqual(f.ideas?.emptyText, "Not connected")
        XCTAssertEqual(f.gymFood?.gymHeadline, "Not connected")
        XCTAssertEqual(f.gymFood?.foodLines, ["Not connected"])
        XCTAssertEqual(f.fun?.weatherNow, "—"); XCTAssertEqual(f.fun?.weatherRange, "—")
        XCTAssertEqual(f.fun?.nowPlaying, "—")
        XCTAssertEqual(f.fun?.activitiesEmptyText, "Not connected")
    }

    func testConnectedButEmptyStates() {
        let s = FreeModeSources(tasks: StubTaskSource(), ideas: StubIdeaSource(), gym: StubGymSource(),
                                food: StubFoodSource([]), weather: StubWeatherSource(), nowPlaying: StubNowPlayingSource(),
                                activities: StubActivitySource())
        let f = build(s)
        XCTAssertEqual(f.finish?.emptyText, "Nothing open"); XCTAssertEqual(f.finish?.totalCount, 0)
        XCTAssertEqual(f.ideas?.emptyText, "No ideas yet")
        XCTAssertEqual(f.gymFood?.gymHeadline, "No plan")
        XCTAssertEqual(f.gymFood?.foodLines, ["—"])
        XCTAssertEqual(f.fun?.nowPlaying, "Nothing playing")
        XCTAssertEqual(f.fun?.activitiesEmptyText, "Nothing nearby")
    }

    func testGymTrainingAndRest() {
        let train = FreeModeGymPlan(isTrainingDay: true, title: "Push", items: ["Bench", "Dips"])
        var g = build(FreeModeSources(gym: StubGymSource(train), food: StubFoodSource(["Oats", "Rice"]))).gymFood!
        XCTAssertFalse(g.isRestDay); XCTAssertEqual(g.gymHeadline, "Push"); XCTAssertEqual(g.gymItems, ["Bench", "Dips"])
        XCTAssertEqual(g.foodLines, ["Oats", "Rice"])
        let rest = FreeModeGymPlan(isTrainingDay: false, title: "", items: ["Hips", "Neck", "Ankles"])
        g = build(FreeModeSources(gym: StubGymSource(rest))).gymFood!
        XCTAssertTrue(g.isRestDay); XCTAssertEqual(g.gymHeadline, "Rest day"); XCTAssertEqual(g.gymItems.count, 3)
        XCTAssertEqual(g.foodLines, ["Not connected"])
    }

    func testFunWeatherAndPlaying() {
        let s = FreeModeSources(weather: StubWeatherSource(FreeModeWeather(temperature: 20, high: 24, low: 12, condition: "Clear")),
                                nowPlaying: StubNowPlayingSource(FreeModeNowPlaying(title: "Song", artist: "Band")))
        var o = FreeModeOptions()
        var fun = build(s, o).fun!
        XCTAssertEqual(fun.weatherNow, "20° Clear"); XCTAssertEqual(fun.weatherRange, "24° / 12°")
        XCTAssertEqual(fun.nowPlaying, "Song · Band")
        o.useFahrenheit = true
        fun = build(s, o).fun!
        XCTAssertEqual(fun.weatherNow, "68° Clear")
    }

    func testSectionSwitches() {
        var o = FreeModeOptions(); o.showIdeas = false; o.showFun = false
        let f = build(FreeModeSources(), o)
        XCTAssertNotNil(f.finish); XCTAssertNil(f.ideas); XCTAssertNotNil(f.gymFood); XCTAssertNil(f.fun)
    }

    func testOptionsRoundTripAndTolerantDecode() throws {
        var o = FreeModeOptions(); o.showGymFood = false; o.finishCount = 7; o.useFahrenheit = true
        let back = try JSONDecoder().decode(FreeModeOptions.self, from: JSONEncoder().encode(o))
        XCTAssertEqual(back, o)
        let partial = try JSONDecoder().decode(FreeModeOptions.self, from: Data("{\"showIdeas\":false,\"finishCount\":\"x\"}".utf8))
        XCTAssertFalse(partial.showIdeas); XCTAssertEqual(partial.finishCount, 5); XCTAssertTrue(partial.showFun)
    }

    func testDayChangeChangesAges() {
        let s = FreeModeSources(tasks: StubTaskSource([FreeModeTask(title: "a", file: "a.md", date: day(26))]))
        let a = FreeModeModel.build(now: day(27), sources: s, calendar: cal).finish!.rows[0].detail
        let b = FreeModeModel.build(now: day(29), sources: s, calendar: cal).finish!.rows[0].detail
        XCTAssertEqual(a, "a.md · 1 day"); XCTAssertEqual(b, "a.md · 3 days")
    }
}
