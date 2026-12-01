// Built by Hari - MIT License
import XCTest
import Foundation
import HariAICore
@testable import HariAIDock

// Coverage gaps in DockRouter (intervals, face rules, screen-over-slot priority) and DockScreenHub (rebuild rules).

private final class CoverageClock: @unchecked Sendable {
    var now: Date
    init(_ d: Date) { now = d }
}
private struct CoverageNoQuotes: QuotesProvider { func quotes(for symbols: [String]) -> [DeskQuote] { [] } }

/// 2026-12-02 is a Wednesday (UTC).
private var coverageUTC: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }
private func coverageAt(_ day: Int, _ h: Int, _ m: Int = 0) -> Date {
    coverageUTC.date(from: DateComponents(year: 2026, month: 12, day: day, hour: h, minute: m))!
}

private func plan(slot: DockSlot, brightness: Double) -> DockPlan {
    DockPlan(slot: slot, scheduledSlot: slot, brightness: brightness, appearance: .light, overridden: false)
}

final class CoverageRouterTests: XCTestCase {
    func testRefreshIntervalForEveryRoute() {
        XCTAssertEqual(DockRouter.refreshInterval(.idle), 1)
        XCTAssertEqual(DockRouter.refreshInterval(.voice), 1)
        XCTAssertEqual(DockRouter.refreshInterval(.alert), 1)
        XCTAssertEqual(DockRouter.refreshInterval(.night), 30)
        XCTAssertNil(DockRouter.refreshInterval(.off))
    }

    func testOnlyIdleAndVoiceShowTheFace() {
        for r in DockRoute.allCases {
            XCTAssertEqual(DockRouter.showsFace(r), r == .idle || r == .voice, "\(r)")
            XCTAssertEqual(DockRouter.facePaused(r), !DockRouter.showsFace(r), "\(r)")
        }
    }

    func testEverySlotRoutes() {
        XCTAssertEqual(DockRouter.route(for: .home), .home)
        XCTAssertEqual(DockRouter.route(for: .desk), .desk)
        XCTAssertEqual(DockRouter.route(for: .monitor), .monitor)
        XCTAssertEqual(DockRouter.route(for: .evening), .idle)
        XCTAssertEqual(DockRouter.route(for: .free), .idle)
    }

    func testScreenStatesBeatTheSlotAndOffOnlyFromBrightness() {
        let off = plan(slot: .monitor, brightness: 0)
        XCTAssertEqual(DockRouter.route(screen: .alert, plan: off), .alert)
        XCTAssertEqual(DockRouter.route(screen: .listening, plan: off), .voice)
        XCTAssertEqual(DockRouter.route(screen: .thinking, plan: off), .voice)
        XCTAssertEqual(DockRouter.route(screen: .speaking, plan: off), .voice)
        XCTAssertEqual(DockRouter.route(screen: .night, plan: off), .off)
        XCTAssertEqual(DockRouter.route(screen: .idle, plan: plan(slot: .monitor, brightness: 1)), .monitor)
        // a dim display (0.3) is not off
        XCTAssertEqual(DockRouter.route(screen: .night, plan: plan(slot: .home, brightness: 0.3)), .night)
    }

    func testRebuildHonoursRangeChangeAndSkipsInsideTheInterval() {
        let clk = CoverageClock(coverageAt(2, 8))
        let control = DockControl(settings: DockUserSettings(), calendar: coverageUTC, clock: { clk.now })
        let hub = DockScreenHub(control: control, sources: HomeHubSources(),
                                desk: { TradingDeskModel(options: $0, quotes: CoverageNoQuotes()) },
                                calendar: coverageUTC, clock: { clk.now })
        control.setOverride(.monitor)
        hub.tick(screen: .idle, now: coverageAt(2, 8))
        hub.tick(screen: .idle, now: coverageAt(2, 8).addingTimeInterval(1))    // inside the 2 s monitor interval
        XCTAssertEqual(hub.buildCount[.monitor], 1)
        hub.setMonitorRange(.oneHour)
        XCTAssertEqual(hub.monitorRange, .oneHour)
        hub.tick(screen: .idle, now: coverageAt(2, 8).addingTimeInterval(1))     // range change forces a rebuild
        XCTAssertEqual(hub.buildCount[.monitor], 2)
    }

    func testVoiceAlertAndNightBuildNoSlotFrames() {
        let clk = CoverageClock(coverageAt(2, 19))
        let control = DockControl(settings: DockUserSettings(), calendar: coverageUTC, clock: { clk.now })
        let hub = DockScreenHub(control: control, sources: HomeHubSources(),
                                desk: { TradingDeskModel(options: $0, quotes: CoverageNoQuotes()) },
                                calendar: coverageUTC, clock: { clk.now })
        hub.tick(screen: .listening, now: clk.now)
        hub.tick(screen: .alert, now: clk.now)
        hub.tick(screen: .night, now: clk.now)
        XCTAssertEqual(hub.buildCount[.voice], 1)
        XCTAssertEqual(hub.buildCount[.alert], 1)
        XCTAssertEqual(hub.buildCount[.night], 1)
        XCTAssertEqual(hub.currentFrames, DockScreenFrames())
    }
}
