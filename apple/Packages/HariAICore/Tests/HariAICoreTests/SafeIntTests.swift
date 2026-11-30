// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class SafeIntTests: XCTestCase {
    func testExactAndClamped() {
        XCTAssertEqual(SafeInt.exact(5), 5)
        XCTAssertNil(SafeInt.exact(1.5))
        XCTAssertNil(SafeInt.exact(1e300))
        XCTAssertNil(SafeInt.exact(.nan))
        XCTAssertNil(SafeInt.exact(.infinity))
        XCTAssertNil(SafeInt.exact(100, in: 1...10))
        XCTAssertEqual(SafeInt.clamped(1e300, in: 0...100), 100)
        XCTAssertEqual(SafeInt.clamped(-1e300, in: 0...100), 0)
        XCTAssertEqual(SafeInt.clamped(.nan, in: 0...100, fallback: 7), 7)
        XCTAssertEqual(SafeInt.clamped(2.5, in: 0...100, rule: .up), 3)
    }

    func testHostileNumbersDoNotTrapAnywhere() async throws {
        // Stats decode rejects absurd RAM; the formatters never convert out-of-range values.
        XCTAssertThrowsError(try StatsMessage.decode(.object(["t": .string("stats"), "v": .number(1), "seq": .number(1), "ts": .number(1764500000000),
                                                           "src": .string("sensors"), "ram": .object(["used": .number(1e300), "total": .number(32)])])))
        XCTAssertEqual(StatsFormat.gb(1e300), "\u{2014}")
        XCTAssertEqual(StatsFormat.gb(.nan), "\u{2014}")
        XCTAssertEqual(StatsFormat.gb(8), "8")
        XCTAssertEqual(StatsFormat.gb(8.25), "8.3")
        XCTAssertEqual(DockFormat.gb(1e300), "\u{2014}")
        XCTAssertEqual(DockFormat.countdown(1e300), DockFormat.countdown(100 * 3600 * 24))
        XCTAssertEqual(DockFormat.countdown(.nan), DockFormat.countdown(0))
        XCTAssertEqual(DockFormat.countdown(-5), DockFormat.countdown(0))
        // A model asking for a 1e300 second timer: describe and run both refuse, no trap.
        let s = TimerScheduler(alarm: NoTimerAlarm(), notifier: NoTimerNotifier(), persistence: MemoryTimerPersistence())
        let tool = TimerTools.all(scheduler: s).first { $0.name == "set_timer" }!
        XCTAssertEqual(tool.describe(["seconds": .number(1e300)]), "start a timer")
        XCTAssertEqual(tool.describe(["seconds": .number(.nan)]), "start a timer")
        do { _ = try await tool.run(["seconds": .number(1e300)], context: makeVoiceToolContext()); XCTFail("accepted") } catch { XCTAssertTrue(error is ToolError) }
    }
}
