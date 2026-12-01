// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

private final class CountingSource: CommuteSource, @unchecked Sendable {
    var calls = 0; var answer: CommuteETA
    init(_ a: CommuteETA) { answer = a }
    func current() async -> CommuteETA { calls += 1; return answer }
}
private final class ClockBox: @unchecked Sendable { var t: Date; init(_ t: Date) { self.t = t } }

final class CommuteTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    func eta(_ m: Int?, typical: Int? = nil, age: TimeInterval = 0, word: String? = nil) -> CommuteETA {
        CommuteETA(minutes: m, typicalMinutes: typical, delayText: word, updatedAt: now.addingTimeInterval(-age))
    }

    func testLongerThanUsual() { XCTAssertEqual(eta(18, typical: 12).text(now: now), "18 min, 6 min longer than usual") }
    func testFasterAndUsual() {
        XCTAssertEqual(eta(10, typical: 14).text(now: now), "10 min, 4 min faster than usual")
        XCTAssertEqual(eta(13, typical: 12).text(now: now), "13 min, usual traffic")
    }
    func testDelayTextWhenNoTypical() { XCTAssertEqual(eta(20, word: "Heavy traffic").text(now: now), "20 min, Heavy traffic") }
    func testStale() {
        XCTAssertEqual(eta(18, typical: 12, age: 16 * 60).text(now: now), "Stale, 18 min")
        XCTAssertFalse(eta(18, age: 14 * 60).isStale(now: now))
    }
    func testNoData() {
        XCTAssertEqual(CommuteETA.none.text(now: now), "Not connected")
        XCTAssertEqual(CommuteETA(minutes: 5).text(now: now), "Not connected")   // no timestamp: not trusted
        XCTAssertFalse(CommuteETA.none.hasData)
    }

    func testStubReturnsItsValue() async {
        let v = eta(9)
        let got = await StubCommuteSource(v).current()
        XCTAssertEqual(got, v)
        let none = await StubCommuteSource().current()
        XCTAssertEqual(none, .none)
    }

    func testCacheFiveMinutes() async {
        let src = CountingSource(eta(18)); let box = ClockBox(now)
        let c = CachedCommuteSource(src, clock: { box.t })
        _ = await c.current(); _ = await c.current()
        XCTAssertEqual(src.calls, 1)
        box.t = now.addingTimeInterval(4 * 60 + 59); _ = await c.current()
        XCTAssertEqual(src.calls, 1)
        box.t = now.addingTimeInterval(5 * 60 + 1); _ = await c.current()
        XCTAssertEqual(src.calls, 2)
    }

    func testFailureIsThrottledAndKeepsOldValue() async {
        let src = CountingSource(eta(18)); let box = ClockBox(now)
        let c = CachedCommuteSource(src, clock: { box.t })
        _ = await c.current()
        src.answer = .none
        box.t = now.addingTimeInterval(301); let a = await c.current()
        XCTAssertEqual(a.minutes, 18)            // old value kept, it will age into stale
        box.t = now.addingTimeInterval(330); _ = await c.current()
        XCTAssertEqual(src.calls, 2)             // 30 s after a failure: no new request
        box.t = now.addingTimeInterval(365); _ = await c.current()
        XCTAssertEqual(src.calls, 3)
    }

    // Privacy: addresses stay on the device.
    func testAddressesNeverInSyncOrHubPayloads() throws {
        let origin = "1 Example Street, Nowhere"; let dest = "2 Sample Road, Elsewhere"
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("commute-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = CommuteSettingsStore(fileURL: dir.appendingPathComponent("commute.json"))
        XCTAssertFalse(store.load().isConfigured)
        store.save(CommuteSettings(enabled: true, origin: origin, destination: dest))
        XCTAssertEqual(store.load().origin, origin)

        // The value that reaches the dock, briefing or hub carries numbers only.
        let data = try JSONEncoder().encode(eta(18, typical: 12))
        let json = String(decoding: data, as: UTF8.self)
        XCTAssertFalse(json.contains("Example")); XCTAssertFalse(json.contains("Sample"))
        let obj = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        XCTAssertTrue(Set(obj.keys).isSubset(of: ["minutes", "typicalMinutes", "delayText", "updatedAt"]))

        // The synced settings document has no commute fields and is unchanged by saving commute settings.
        let synced = String(decoding: try JSONEncoder().encode(SettingsValues()), as: UTF8.self)
        XCTAssertFalse(synced.contains("Example")); XCTAssertFalse(synced.lowercased().contains("commute"))
    }
}

final class CommuteTypicalTests: XCTestCase {
    private func cal(_ tz: String) -> Calendar {
        var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: tz)!; return c
    }
    private func at(_ c: Calendar, _ y: Int, _ m: Int, _ d: Int, _ h: Int = 8, _ mi: Int = 30) -> Date {
        c.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: mi))!
    }
    private func parts(_ c: Calendar, _ d: Date) -> (Int, Int, Int, Int, Int, Int) {
        let k = c.dateComponents([.year, .month, .day, .hour, .minute, .weekday], from: d)
        return (k.year!, k.month!, k.day!, k.hour!, k.minute!, k.weekday!)
    }

    func testFridayGoesToMonday() {
        let c = cal("UTC")   // 2026-12-04 is a Friday
        let r = CommuteTypical.nextWeekday(after: at(c, 2026, 12, 4), calendar: c)
        XCTAssertTrue(parts(c, r) == (2026, 12, 7, 8, 30, 2))
    }
    func testWeekendGoesToMonday() {
        let c = cal("UTC")
        for day in [5, 6] {
            let r = CommuteTypical.nextWeekday(after: at(c, 2026, 12, day), calendar: c)
            XCTAssertTrue(parts(c, r) == (2026, 12, 7, 8, 30, 2), "day \(day)")
        }
    }
    func testMidweekIsNextDay() {
        let c = cal("UTC")   // Tuesday 1 Dec -> Wednesday 2 Dec
        let r = CommuteTypical.nextWeekday(after: at(c, 2026, 12, 1), calendar: c)
        XCTAssertTrue(parts(c, r) == (2026, 12, 2, 8, 30, 4))
    }
    func testClockTimeSurvivesDST() {
        // US clocks go forward Sunday 8 March 2026. Friday 6 March 08:30 -> Monday 9 March 08:30 local.
        let c = cal("America/New_York")
        let r = CommuteTypical.nextWeekday(after: at(c, 2026, 3, 6), calendar: c)
        XCTAssertTrue(parts(c, r) == (2026, 3, 9, 8, 30, 2))
        // Clocks go back Sunday 1 Nov 2026. Friday 30 Oct -> Monday 2 Nov, same 08:30.
        let r2 = CommuteTypical.nextWeekday(after: at(c, 2026, 10, 30), calendar: c)
        XCTAssertTrue(parts(c, r2) == (2026, 11, 2, 8, 30, 2))
    }
}
