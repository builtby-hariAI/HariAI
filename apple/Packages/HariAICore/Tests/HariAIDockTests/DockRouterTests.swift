// Built by Hari - MIT License
import XCTest
import Foundation
import HariAICore
@testable import HariAIDock

private final class Clk: @unchecked Sendable {
    var now: Date
    init(_ d: Date) { now = d }
}
private struct NoQuotes: QuotesProvider { func quotes(for symbols: [String]) -> [DeskQuote] { [] } }

private var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }
/// 2026-12-02 is a Wednesday, 2026-12-05 a Saturday.
private func at(_ day: Int, _ h: Int, _ m: Int = 0) -> Date {
    utc.date(from: DateComponents(year: 2026, month: 12, day: day, hour: h, minute: m))!
}

final class DockRouterTests: XCTestCase {
    private func make(_ clk: Clk, settings: DockUserSettings = DockUserSettings()) -> (DockControl, DockScreenHub) {
        let control = DockControl(settings: settings, calendar: utc, clock: { clk.now })
        let hub = DockScreenHub(control: control, sources: HomeHubSources(), desk: { TradingDeskModel(options: $0, quotes: NoQuotes()) },
                                calendar: utc, clock: { clk.now })
        return (control, hub)
    }

    func testCalendarAssumption() {
        XCTAssertEqual(utc.component(.weekday, from: at(2, 12)), 4)
        XCTAssertEqual(utc.component(.weekday, from: at(5, 12)), 7)
    }

    func testScheduleRoutes() {
        let clk = Clk(at(2, 8)); let (_, hub) = make(clk)
        XCTAssertEqual(hub.route(screen: .idle), .home)
        clk.now = at(2, 9, 29); XCTAssertEqual(hub.route(screen: .idle), .home)
        clk.now = at(2, 9, 30); XCTAssertEqual(hub.route(screen: .idle), .desk)
        clk.now = at(2, 15, 59); XCTAssertEqual(hub.route(screen: .idle), .desk)
        clk.now = at(2, 16); XCTAssertEqual(hub.route(screen: .idle), .idle)      // evening
        clk.now = at(5, 10); XCTAssertEqual(hub.route(screen: .idle), .idle)      // weekend free mode
    }

    func testVoiceAndAlertBeatTheSlot() {
        let clk = Clk(at(2, 11)); let (_, hub) = make(clk)
        for s in [DockScreen.listening, .thinking, .speaking] { XCTAssertEqual(hub.route(screen: s), .voice) }
        XCTAssertEqual(hub.route(screen: .alert), .alert)
    }

    func testOverrideLastsUntilNextBoundary() {
        let clk = Clk(at(2, 8)); let (control, hub) = make(clk)
        control.setOverride(.desk)
        XCTAssertEqual(hub.route(screen: .idle), .desk)
        clk.now = at(2, 9, 29); XCTAssertEqual(hub.route(screen: .idle), .desk)
        clk.now = at(2, 9, 30); XCTAssertEqual(hub.route(screen: .idle), .desk)   // boundary: the plan takes over (also desk)
        control.setOverride(nil)
        clk.now = at(2, 9, 0)
        control.setOverride(.monitor)
        XCTAssertEqual(hub.route(screen: .idle), .monitor)
        clk.now = at(2, 9, 29); XCTAssertEqual(hub.route(screen: .idle), .monitor)
        clk.now = at(2, 9, 30); XCTAssertEqual(hub.route(screen: .idle), .desk)   // override ended at the boundary
        // an override to home in the evening lasts until the next boundary (dark at 19:00)
        clk.now = at(2, 17)
        control.setOverride(.home)
        clk.now = at(2, 18, 59); XCTAssertEqual(hub.route(screen: .idle), .home)
        clk.now = at(2, 19); XCTAssertNotEqual(hub.route(screen: .idle), .home)
    }

    func testAutoSwitchOnlyWhenOptionOn() {
        let clk = Clk(at(2, 17)); var on = DockUserSettings(); on.monitor.autoSwitchOnGaming = true
        let (_, hubOn) = make(clk, settings: on)
        XCTAssertEqual(hubOn.route(screen: .idle), .idle)
        hubOn.ingestPC(MonitorPCSample(gaming: false), now: clk.now)
        let ev = hubOn.ingestPC(MonitorPCSample(gpuTemp: 60, gaming: true, game: "Doom"), now: clk.now)
        XCTAssertEqual(ev, [.pcStartedGaming(game: "Doom")])
        XCTAssertEqual(hubOn.route(screen: .idle), .monitor)

        var off = DockUserSettings(); off.monitor.autoSwitchOnGaming = false
        let (_, hubOff) = make(clk, settings: off)
        hubOff.ingestPC(MonitorPCSample(gaming: false), now: clk.now)
        hubOff.ingestPC(MonitorPCSample(gaming: true, game: "Doom"), now: clk.now)
        XCTAssertEqual(hubOff.route(screen: .idle), .idle)

        // turning the option off at runtime takes effect on the next event
        let (control, hub) = make(clk, settings: on)
        control.update { $0.monitor.autoSwitchOnGaming = false }
        hub.ingestPC(MonitorPCSample(gaming: false), now: clk.now)
        hub.ingestPC(MonitorPCSample(gaming: true), now: clk.now)
        XCTAssertEqual(hub.route(screen: .idle), .idle)
    }

    func testNightHasNoFaceAndOffTicksNothing() {
        let clk = Clk(at(2, 23, 30)); let (_, hub) = make(clk)
        XCTAssertEqual(hub.route(screen: .night), .night)
        XCTAssertFalse(DockRouter.showsFace(.night)); XCTAssertTrue(DockRouter.facePaused(.night))
        XCTAssertTrue(DockRouter.showsFace(.idle)); XCTAssertFalse(DockRouter.facePaused(.voice))
        // a hotkey wake at night shows the voice screen, not the night clock
        XCTAssertEqual(hub.route(screen: .listening), .voice)
        // off (02:00-07:00): nothing is built
        clk.now = at(3, 3)
        XCTAssertEqual(hub.route(screen: .night), .off)
        XCTAssertNil(DockRouter.refreshInterval(.off))
        hub.tick(screen: .night, now: clk.now); hub.tick(screen: .night, now: clk.now.addingTimeInterval(60))
        XCTAssertTrue(hub.buildCount.isEmpty)
        XCTAssertEqual(hub.currentFrames, DockScreenFrames())
    }

    func testRefreshRates() {
        XCTAssertEqual(DockRouter.refreshInterval(.home), 1)
        XCTAssertEqual(DockRouter.refreshInterval(.monitor), 2)
        XCTAssertEqual(DockRouter.refreshInterval(.desk), 15)
        let clk = Clk(at(2, 8)); let (control, hub) = make(clk)
        for i in 0..<5 { clk.now = at(2, 8).addingTimeInterval(Double(i)); hub.tick(screen: .idle, now: clk.now) }
        XCTAssertEqual(hub.buildCount[.home], 5)              // home: every second
        XCTAssertNotNil(hub.currentFrames.home)
        clk.now = at(2, 8, 10); control.setOverride(.monitor)
        for i in 0..<6 { clk.now = at(2, 8, 10).addingTimeInterval(Double(i)); hub.tick(screen: .idle, now: clk.now) }
        XCTAssertEqual(hub.buildCount[.monitor], 3)           // +0, +2, +4
        XCTAssertNotNil(hub.currentFrames.monitor)
        clk.now = at(2, 8, 20); control.setOverride(.desk)
        for i in 0..<31 { clk.now = at(2, 8, 20).addingTimeInterval(Double(i)); hub.tick(screen: .idle, now: clk.now) }
        XCTAssertEqual(hub.buildCount[.desk], 3)              // +0, +15, +30
        XCTAssertNotNil(hub.currentFrames.desk)
        XCTAssertEqual(DockRouter.offGuardInterval, 30)
    }

    func testEveryScreenHasARoute() {
        for s in DockScreen.allCases {
            for slot in DockSlot.allCases {
                var p = DockPlan(slot: slot, scheduledSlot: slot, brightness: 1, appearance: .dark, overridden: false)
                XCTAssertTrue(DockRoute.allCases.contains(DockRouter.route(screen: s, plan: p)))
                p.brightness = 0
                XCTAssertTrue(DockRoute.allCases.contains(DockRouter.route(screen: s, plan: p)))
            }
        }
        let reached = Set(DockSlot.allCases.map(DockRouter.route(for:)))
        XCTAssertEqual(reached, [.home, .desk, .monitor, .idle])
        let plan = DockPlan(slot: .home, scheduledSlot: .home, brightness: 0, appearance: .dark, overridden: false)
        let all = Set(DockScreen.allCases.map { DockRouter.route(screen: $0, plan: plan) })
        let dim = DockPlan(slot: .home, scheduledSlot: .home, brightness: 0.3, appearance: .dark, overridden: false)
        XCTAssertEqual(all.union(reached).union([DockRouter.route(screen: .night, plan: dim)]), Set(DockRoute.allCases))
        for r in DockRoute.allCases { _ = DockRouter.refreshInterval(r); _ = DockRouter.showsFace(r) }
    }

    func testEndpointAcceptsMonitorScreen() {
        let clk = Clk(at(2, 8)); let (control, hub) = make(clk)
        let reply = control.handle(method: "POST", route: "screen", body: .object(["screen": .string("monitor")]))
        if case .ok = reply {} else { XCTFail("monitor screen refused") }
        XCTAssertEqual(hub.route(screen: .idle), .monitor)
        _ = control.handle(method: "POST", route: "screen", body: .object(["screen": .string("auto")]))
        XCTAssertEqual(hub.route(screen: .idle), .home)
    }

    func testNightScheduleMatchesPlan() {
        XCTAssertEqual(DockScheduleConfig().nightSchedule, NightSchedule(enabled: true, startMinute: 23 * 60, endMinute: 7 * 60))
    }

    // MARK: settings with every option

    func testSettingsRoundTripWithAllOptions() throws {
        var s = DockUserSettings()
        s.homeHub.use24Hour = true; s.homeHub.tickers = ["SPY", "DIA"]; s.homeHub.headlineCount = 5; s.homeHub.showWeather = false
        s.monitor.tempWarn = .c90; s.monitor.driveFull = .p95; s.monitor.autoSwitchOnGaming = false
        s.desk.coreSymbols = ["SPY", "AMD"]; s.desk.maxTiles = 8; s.desk.rotateSeconds = 5; s.desk.maxSignals = 1; s.desk.flashThresholdPercent = 3
        let back = try DockSettingsStore.decode(DockSettingsStore.encode(s))
        XCTAssertEqual(back, s)
        let json = String(decoding: try DockSettingsStore.encode(s), as: UTF8.self)
        XCTAssertTrue(json.contains("autoSwitchOnGaming")); XCTAssertTrue(json.contains("coreSymbols")); XCTAssertTrue(json.contains("headlineCount"))
    }

    func testMigrationKeepsOldFilesWorking() throws {
        // a v1 file saved while the three options were empty placeholders
        let old = try DockSettingsStore.decode(Data(#"{"version":1,"homeHub":{},"monitor":{},"desk":{},"burnInShift":false}"#.utf8))
        XCTAssertEqual(old.homeHub, HomeHubOptions()); XCTAssertEqual(old.monitor, MonitorOptions()); XCTAssertEqual(old.desk, DeskOptions())
        XCTAssertFalse(old.burnInShift)
        // partial and bad option keys keep the good ones
        let part = try DockSettingsStore.decode(Data(#"{"version":1,"monitor":{"tempWarn":90,"driveFull":12},"desk":{"maxTiles":"x","rotateSeconds":4},"homeHub":{"headlineCount":2,"tickers":5}}"#.utf8))
        XCTAssertEqual(part.monitor.tempWarn, .c90); XCTAssertEqual(part.monitor.driveFull, .p90)
        XCTAssertEqual(part.desk.maxTiles, 12); XCTAssertEqual(part.desk.rotateSeconds, 4)
        XCTAssertEqual(part.homeHub.headlineCount, 2); XCTAssertEqual(part.homeHub.tickers, ["SPY", "QQQ"])
        // v0 flat file still migrates, options default
        let v0 = try DockSettingsStore.decode(Data(#"{"nightStartHour":22,"burnIn":false}"#.utf8))
        XCTAssertEqual(v0.version, 1); XCTAssertEqual(v0.monitor, MonitorOptions()); XCTAssertEqual(v0.desk, DeskOptions())
    }
}
