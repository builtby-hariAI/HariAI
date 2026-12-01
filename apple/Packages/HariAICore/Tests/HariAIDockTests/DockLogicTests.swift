// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

private let cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
private func date(_ h: Int, _ m: Int = 0, _ s: Int = 0, day: Int = 30) -> Date {
    cal.date(from: DateComponents(year: 2026, month: 11, day: day, hour: h, minute: m, second: s))!
}

final class DockPCRowTests: XCTestCase {
    let now = date(12)
    let settings = DockSettings()

    func row(_ pc: DockPCStats) -> DockPCRow { DockPCRows.build([pc], now: now, settings: settings)[0] }

    func testLiveShowsNumbersNoStatus() {
        let r = row(DockPCStats(deviceID: "a", name: "Gaming PC", link: .live, receivedAt: now, cpuLoad: 34, gpuLoad: 72, ramUsedGB: 21.4, ramTotalGB: 32))
        XCTAssertNil(r.status); XCTAssertFalse(r.dimmed)
        XCTAssertEqual(r.numbers, "CPU 34% · GPU 72% · RAM 21.4/32 GB")
    }

    func testOfflineWithNoSnapshotShowsDashesNeverZero() {
        let r = row(DockPCStats(deviceID: "a", name: "PC", link: .offline))
        XCTAssertEqual(r.status, "PC offline"); XCTAssertTrue(r.dimmed)
        XCTAssertEqual(r.numbers, "CPU — · GPU — · RAM —")
        XCTAssertFalse(r.numbers!.contains("0"))
    }

    func testOfflineKeepsLastRealNumbersDimmed() {
        let r = row(DockPCStats(deviceID: "a", name: "PC", link: .offline, cpuLoad: 12))
        XCTAssertEqual(r.status, "PC offline"); XCTAssertTrue(r.dimmed); XCTAssertTrue(r.numbers!.hasPrefix("CPU 12%"))
    }

    func testQuietLiveFeedAgesToStaleThenOffline() {
        let stale = row(DockPCStats(deviceID: "a", name: "PC", link: .live, receivedAt: now.addingTimeInterval(-20), cpuLoad: 5))
        XCTAssertEqual(stale.status, "Stale")
        let off = row(DockPCStats(deviceID: "a", name: "PC", link: .live, receivedAt: now.addingTimeInterval(-61), cpuLoad: 5))
        XCTAssertEqual(off.status, "PC offline")
    }

    func testSharingOffAndAsleepAreWords() {
        let off = row(DockPCStats(deviceID: "a", name: "PC", link: .unavailable, cpuLoad: 9))
        XCTAssertEqual(off.status, "Stats sharing off"); XCTAssertNil(off.numbers)
        XCTAssertEqual(row(DockPCStats(deviceID: "a", name: "PC", link: .asleep)).status, "PC asleep")
        XCTAssertEqual(row(DockPCStats(deviceID: "a", name: "PC", link: .connecting)).status, "Connecting")
    }

    func testGamingBadgeOnlyWhileLive() {
        XCTAssertTrue(row(DockPCStats(deviceID: "a", name: "PC", link: .live, receivedAt: now, gaming: true)).gaming)
        XCTAssertFalse(row(DockPCStats(deviceID: "a", name: "PC", link: .offline, gaming: true)).gaming)
        XCTAssertFalse(row(DockPCStats(deviceID: "a", name: "PC", link: .live, receivedAt: now, gaming: nil)).gaming)
    }

    func testNoPCsNoRowsAndMaxAndOrder() {
        XCTAssertTrue(DockPCRows.build([], now: now, settings: settings).isEmpty)
        let many = ["d", "b", "c", "a"].map { DockPCStats(deviceID: $0, name: $0, link: .live, receivedAt: now) }
        XCTAssertEqual(DockPCRows.build(many, now: now, settings: settings).map(\.id), ["a", "b", "c"])
    }

    func testMacTextDashesForUnknown() {
        XCTAssertEqual(DockPCRows.macText(nil), "CPU — · — · RAM —")
        XCTAssertEqual(DockPCRows.macText(DockMacStats(cpuLoad: 12, cpuTemp: nil, ramUsedGB: 9.1, ramTotalGB: 16)), "CPU 12% · — · RAM 9.1/16 GB")
    }
}

final class DockBurnInTests: XCTestCase {
    func testOrbitStaysWithinSixPointsAndCoversNineCells() {
        var seen = Set<String>()
        for i in 0..<DockOrbit.stepCount {
            let o = DockOrbit.offset(elapsed: Double(i) * DockOrbit.stepSeconds + 1)
            XCTAssertLessThanOrEqual(abs(o.x), 6); XCTAssertLessThanOrEqual(abs(o.y), 6)
            seen.insert("\(o.x),\(o.y)")
        }
        XCTAssertEqual(seen.count, 9)
    }

    func testOrbitMovesOneCellEveryFiveMinutesAndNeverJumps() {
        let a = DockOrbit.offset(elapsed: 0), b = DockOrbit.offset(elapsed: 299), c = DockOrbit.offset(elapsed: 300)
        XCTAssertEqual(a, b); XCTAssertNotEqual(b, c)
        for i in 0..<(DockOrbit.stepCount - 1) {   // the wrap from the last cell back to the first is the only longer move
            let p = DockOrbit.offset(elapsed: Double(i) * 300), q = DockOrbit.offset(elapsed: Double(i + 1) * 300)
            XCTAssertLessThanOrEqual(abs(p.x - q.x), 6); XCTAssertLessThanOrEqual(abs(p.y - q.y), 6)
        }
    }

    func testOrbitSurvivesBadInput() {
        XCTAssertEqual(DockOrbit.offset(elapsed: -5), DockOrbit.offset(elapsed: 0))
        XCTAssertEqual(DockOrbit.offset(elapsed: .nan), DockOrbit.offset(elapsed: 0))
        _ = DockOrbit.offset(elapsed: .infinity)
        _ = DockOrbit.offset(elapsed: 1e300)
    }

    func testAmbientDimsAfterThirtyMinutes() {
        XCTAssertEqual(DockAmbient.opacity(idleFor: 29 * 60), 1)
        XCTAssertEqual(DockAmbient.opacity(idleFor: 30 * 60), 0.5)
    }

    func testIdleClockResetsWhenAnotherScreenShows() {
        var c = DockIdleClock()
        c.update(screen: .idle, now: date(10)); c.update(screen: .idle, now: date(10, 20))
        XCTAssertEqual(c.idleFor(date(10, 30)), 1800)
        c.update(screen: .listening, now: date(10, 31)); XCTAssertEqual(c.idleFor(date(10, 32)), 0)
        c.update(screen: .idle, now: date(10, 40)); XCTAssertEqual(c.idleFor(date(10, 41)), 60)
    }

    func testColonBlinksOnlyAtIdle() {
        let even = Date(timeIntervalSince1970: 1000), odd = Date(timeIntervalSince1970: 1001)
        XCTAssertTrue(DockClockText.colonVisible(screen: .idle, now: even))
        XCTAssertFalse(DockClockText.colonVisible(screen: .idle, now: odd))
        for s in [DockScreen.night, .listening, .thinking, .speaking, .alert] { XCTAssertTrue(DockClockText.colonVisible(screen: s, now: odd)) }
        XCTAssertEqual(DockClockText.render("7:05 pm", colonVisible: false), "7 05 pm")
        XCTAssertEqual(DockClockText.render("7:05 pm", colonVisible: true), "7:05 pm")
    }

    func testDisplayPlanNightIsBlackClockOnlyAndKeepsMacAwake() {
        let night = DockDisplayPlan.make(output: DockOutput(screen: .night, brightness: 0.15, displayAsleep: false), idleFor: 0, elapsed: 400)
        XCTAssertFalse(night.showGrid); XCTAssertFalse(night.showHaze); XCTAssertEqual(night.ambientOpacity, 0)
        XCTAssertEqual(night.brightness, 0.15); XCTAssertTrue(night.keepMacAwake); XCTAssertNotEqual(night.orbit, DockOffset.zero)
        let asleep = DockDisplayPlan.make(output: DockOutput(screen: .night, brightness: 0, displayAsleep: true), idleFor: 0, elapsed: 0)
        XCTAssertTrue(asleep.displayAsleep); XCTAssertTrue(asleep.keepMacAwake)
    }

    func testDisplayPlanIdleDimsAmbientAndActiveDoesNotOrbit() {
        let idle = DockDisplayPlan.make(output: DockOutput(screen: .idle, brightness: 1, displayAsleep: false), idleFor: 3600, elapsed: 300)
        XCTAssertEqual(idle.ambientOpacity, 0.5); XCTAssertTrue(idle.showGrid); XCTAssertNotEqual(idle.orbit, DockOffset.zero)
        let talk = DockDisplayPlan.make(output: DockOutput(screen: .listening, brightness: 1, displayAsleep: false), idleFor: 0, elapsed: 300)
        XCTAssertEqual(talk.orbit, DockOffset.zero); XCTAssertEqual(talk.ambientOpacity, 1)
    }
}

final class DockConversationTests: XCTestCase {
    func testTranscriptAndReplyStream() {
        var c = DockConversation(); let t = date(12)
        c.apply(.phase(.listening), now: t)
        c.apply(.partialText("what ti"), now: t); c.apply(.heard("what time is it"), now: t)
        c.apply(.route(.cloud, brainID: "claude-cli"), now: t); c.apply(.token("It is "), now: t); c.apply(.token("noon."), now: t)
        XCTAssertEqual(c.transcript, "what time is it"); XCTAssertEqual(c.reply, "It is noon.")
        c.apply(.phase(.listening), now: t)
        XCTAssertEqual(c.transcript, ""); XCTAssertEqual(c.reply, "")
    }

    func testFailoverCaptionLastsTwoSecondsAndDropsPartialReply() {
        var c = DockConversation(); let t = date(12)
        c.apply(.token("par"), now: t); c.apply(.failover(from: .cloud, to: .home), now: t)
        XCTAssertEqual(c.reply, ""); XCTAssertEqual(c.visibleCaption(t.addingTimeInterval(1.9)), "Switched to Home")
        XCTAssertNil(c.visibleCaption(t.addingTimeInterval(2)))
    }

    func testGameModeRefusalCaption() {
        var c = DockConversation(); let t = date(12)
        c.fail(BrainError.refused("game_mode"), now: t)
        XCTAssertEqual(c.visibleCaption(t), "PC busy (Game Mode)")
        XCTAssertEqual(DockConversation.message(BrainError.timeout), "Brain timed out")
        XCTAssertEqual(DockConversation.message(BrainError.unavailable("x")), "No brain available")
    }

    func testMicProblemCaption() {
        var c = DockConversation(); let t = date(12)
        c.apply(.problem(.permissionDenied), now: t)
        XCTAssertEqual(c.visibleCaption(t), "Microphone permission is off")
    }
}

// MARK: input

final class FakeVoice: DockVoiceControlling, @unchecked Sendable {
    private let lock = NSLock()
    private var _phase: VoicePhase = .idle
    private(set) var calls: [String] = []
    var phase: VoicePhase { get async { lock.lock(); defer { lock.unlock() }; return _phase } }
    func set(_ p: VoicePhase) { lock.lock(); _phase = p; lock.unlock() }
    func pressDown() async { lock.lock(); calls.append("down"); _phase = .listening; lock.unlock() }
    func pressUp() async { lock.lock(); calls.append("up"); _phase = .thinking; lock.unlock() }
    func cancel() async { lock.lock(); calls.append("cancel"); _phase = .idle; lock.unlock() }
}

final class Box<T>: @unchecked Sendable {
    private let lock = NSLock(); private var v: T
    init(_ v: T) { self.v = v }
    var value: T { get { lock.lock(); defer { lock.unlock() }; return v } set { lock.lock(); v = newValue; lock.unlock() } }
}

final class DockInputTests: XCTestCase {
    var voice: FakeVoice!
    var screen: Box<DockScreen>!
    var events: Box<[DockEvent]>!
    var dismissed: Box<Int>!
    var now: Box<Date>!
    var input: DockInputController!

    override func setUp() {
        voice = FakeVoice(); screen = Box(.idle); events = Box([]); dismissed = Box(0); now = Box(date(12))
        let n = now!, e = events!, s = screen!, d = dismissed!
        input = DockInputController(voice: voice, screen: { s.value }, send: { e.value.append($0) },
                                    dismissAlert: { d.value += 1 }, clock: { n.value })
    }

    func testPolicyHasNoWakeWordOrAlwaysOn() {
        XCTAssertFalse(DockPolicy.wakeWordEnabled); XCTAssertFalse(DockPolicy.alwaysListening)
    }

    func testNothingHappensWithoutInput() async {
        await input.tick()
        XCTAssertEqual(voice.calls, [])
    }

    func testHoldFaceToTalkReleaseToSend() async {
        await input.handle(.faceDown)
        now.value = date(12, 0, 2)
        await input.handle(.faceUp)
        XCTAssertEqual(voice.calls, ["down", "up"])
        XCTAssertTrue(events.value.contains(.userTouch))
    }

    func testQuickTapTogglesAndSecondTapSends() async {
        await input.handle(.faceDown)
        await input.handle(.faceUp)                  // same instant: a tap
        XCTAssertEqual(voice.calls, ["down"])
        await input.handle(.faceDown); await input.handle(.faceUp)
        XCTAssertEqual(voice.calls, ["down", "up"])
    }

    func testToggleListeningIsClosedAfterTwentySeconds() async {
        await input.handle(.faceDown); await input.handle(.faceUp)
        now.value = date(12, 0, 19); await input.tick()
        XCTAssertEqual(voice.calls, ["down"])
        now.value = date(12, 0, 20); await input.tick()
        XCTAssertEqual(voice.calls, ["down", "up"])
    }

    func testTapWhileSpeakingCancelsAndDoesNotStartListening() async {
        voice.set(.speaking)
        await input.handle(.faceDown); await input.handle(.faceUp)
        XCTAssertEqual(voice.calls, ["cancel"])
    }

    func testTapWhileThinkingStartsNewTurn() async {
        voice.set(.thinking)
        await input.handle(.faceDown)
        XCTAssertEqual(voice.calls, ["down"])
    }

    func testHotkeyHoldIgnoresKeyRepeat() async {
        await input.handle(.hotkeyDown); await input.handle(.hotkeyDown); await input.handle(.hotkeyDown)
        await input.handle(.hotkeyUp); await input.handle(.hotkeyUp)
        XCTAssertEqual(voice.calls, ["down", "up"])
    }

    func testNightTouchOnlyWakes() async {
        screen.value = .night
        await input.handle(.faceDown); await input.handle(.faceUp); await input.handle(.touchElsewhere)
        XCTAssertEqual(voice.calls, [])
        XCTAssertTrue(events.value.contains(.userTouch))
    }

    func testNightHotkeyStillTalks() async {
        screen.value = .night
        await input.handle(.hotkeyDown); await input.handle(.hotkeyUp)
        XCTAssertEqual(voice.calls, ["down", "up"])
    }

    func testAlertTapDismissesAndNeverOpensMic() async {
        screen.value = .alert
        await input.handle(.faceDown); await input.handle(.faceUp)
        await input.handle(.hotkeyDown)
        XCTAssertEqual(dismissed.value, 2); XCTAssertEqual(voice.calls, [])
    }

    func testTouchElsewhereOnIdleNeverOpensMic() async {
        await input.handle(.touchElsewhere)
        XCTAssertEqual(voice.calls, [])
    }
}
