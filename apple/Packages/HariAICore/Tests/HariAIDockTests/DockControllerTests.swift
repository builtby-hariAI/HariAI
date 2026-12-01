// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

private let cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
private func date(_ h: Int, _ m: Int = 0, _ s: Int = 0) -> Date {
    cal.date(from: DateComponents(year: 2026, month: 11, day: 30, hour: h, minute: m, second: s))!
}

final class ScriptedBrain: Brain, @unchecked Sendable {
    enum Outcome { case tokens([String]), fail(Error) }
    let id: String, kind: BrainKind
    let outcome: Outcome
    private let lock = NSLock()
    private var _asks = 0
    var asks: Int { lock.lock(); defer { lock.unlock() }; return _asks }
    init(_ id: String, _ kind: BrainKind, _ o: Outcome) { self.id = id; self.kind = kind; self.outcome = o }
    func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        lock.lock(); _asks += 1; lock.unlock()
        let o = outcome
        return AsyncThrowingStream { c in
            switch o { case .tokens(let t): t.forEach { c.yield($0) }; c.finish(); case .fail(let e): c.finish(throwing: e) }
        }
    }
    func probe() async -> Bool { true }
}

final class DockControllerTests: XCTestCase {
    let now = Box(date(12))

    func controller(router: BrainRouter? = nil, source: ClosureDockSource = ClosureDockSource(), night: NightSchedule = .standard) -> DockController {
        let n = now
        return DockController(router: router, mac: source, pcs: source, nowPlaying: source, schedule: source,
                              nightSchedule: night, calendar: cal, clock: { n.value })
    }

    func testBrainOrderIsClaudeFirst() {
        XCTAssertEqual(DockController.brainOrder.first, .cloud)
        XCTAssertEqual(DockController.brainOrder, [.cloud, .home, .local])
    }

    func testIdleFrameHasFormattedRowsAndPCOffline() {
        var src = ClosureDockSource()
        src.mac = { DockMacStats(cpuLoad: 10, cpuTemp: nil, ramUsedGB: 8, ramTotalGB: 16) }
        src.pcs = { [DockPCStats(deviceID: "p", name: "Gaming PC", link: .offline)] }
        src.playing = { DockNowPlaying(title: "Song", artist: "Band") }
        let f = controller(source: src).frame
        XCTAssertEqual(f.screen, .idle); XCTAssertEqual(f.clock, "12:00 pm"); XCTAssertEqual(f.date, "Mon 30 Nov")
        XCTAssertEqual(f.macText, "CPU 10% · — · RAM 8/16 GB")
        XCTAssertEqual(f.pcRows.first?.status, "PC offline"); XCTAssertEqual(f.nowPlaying, "Song · Band")
        XCTAssertNotNil(f.layout.placement(.pc)); XCTAssertEqual(f.face, .idle)
        XCTAssertGreaterThanOrEqual(f.layout.minFontSize, 22)
    }

    func testNoPCsGivesNoPCRow() {
        let f = controller().frame
        XCTAssertTrue(f.pcRows.isEmpty); XCTAssertNil(f.layout.placement(.pc)); XCTAssertNil(f.nowPlaying)
    }

    func testVoiceEventsDriveScreensAndFace() {
        let dock = controller(); let hub = VoiceEventHub(); dock.attach(to: hub)
        hub.send(.phase(.listening)); hub.send(.micLevel(0.5))
        XCTAssertEqual(dock.frame.screen, .listening); XCTAssertEqual(dock.frame.face, .listening); XCTAssertEqual(dock.faceLevel, 0.5, accuracy: 0.001)
        hub.send(.partialText("hello")); XCTAssertEqual(dock.frame.transcriptText, "hello")
        hub.send(.phase(.thinking)); XCTAssertEqual(dock.frame.screen, .thinking); XCTAssertEqual(dock.faceLevel, 0)
        hub.send(.phase(.speaking)); hub.send(.outputLevel(0.8)); XCTAssertEqual(dock.faceLevel, 0.8, accuracy: 0.001)
        hub.send(.phase(.idle)); XCTAssertEqual(dock.frame.screen, .idle); XCTAssertEqual(dock.faceLevel, 0)
    }

    func testFrameHandlerFiresOnlyOnChange() {
        let dock = controller(); let count = Box(0)
        dock.setFrameHandler { _ in count.value += 1 }
        dock.send(.tick); dock.send(.tick)
        XCTAssertLessThanOrEqual(count.value, 1)
        dock.send(.voice(.listening)); XCTAssertEqual(dock.frame.screen, .listening)
        XCTAssertGreaterThan(count.value, 0)
    }

    func testRingingTimerGoesToAlertAndBackWhenStopped() {
        let ringing = Box(true)
        var src = ClosureDockSource()
        src.timerItems = { [DockTimerItem(id: "t", label: "Tea", endsAt: date(12), isRinging: ringing.value)] }
        let dock = controller(source: src)
        dock.tick()
        XCTAssertEqual(dock.frame.screen, .alert); XCTAssertEqual(dock.frame.alertText, "Tea")
        ringing.value = false; dock.tick()
        XCTAssertNotEqual(dock.frame.screen, .alert)
    }

    func testNightDimThenSleepAndTimerWakesIt() {
        let ringing = Box(false)
        var src = ClosureDockSource()
        src.timerItems = { [DockTimerItem(id: "t", label: "", endsAt: date(23), isRinging: ringing.value)] }
        now.value = date(23, 30)
        let dock = controller(source: src)
        dock.send(.tick)
        var f = dock.frame
        XCTAssertEqual(f.screen, .night); XCTAssertEqual(f.plan.brightness, 0.15); XCTAssertFalse(f.plan.showGrid); XCTAssertTrue(f.plan.keepMacAwake)
        now.value = date(23, 41); dock.tick(); f = dock.frame
        XCTAssertTrue(f.plan.displayAsleep); XCTAssertEqual(f.plan.brightness, 0); XCTAssertTrue(f.plan.keepMacAwake)
        ringing.value = true; dock.tick(); f = dock.frame
        XCTAssertEqual(f.screen, .alert); XCTAssertEqual(f.alertText, "Timer"); XCTAssertFalse(f.plan.displayAsleep)
    }

    func testAmbientDimsAfterThirtyIdleMinutes() {
        let dock = controller(); dock.tick()
        XCTAssertEqual(dock.frame.plan.ambientOpacity, 1)
        now.value = date(12, 31); dock.tick()
        XCTAssertEqual(dock.frame.plan.ambientOpacity, 0.5)
    }

    func testResizeAdaptsLayoutAndIgnoresBadSizes() {
        let dock = controller()
        dock.resize(width: 800, height: 480)
        XCTAssertEqual(dock.frame.layout.size.width, 800)
        dock.resize(width: 0, height: .nan)
        XCTAssertEqual(dock.frame.layout.size.width, 800)
        XCTAssertGreaterThanOrEqual(dock.frame.layout.minFontSize, 22)
    }

    // MARK: asking

    func testAskUsesClaudeFirstAndShowsBadge() async throws {
        let claude = ScriptedBrain("claude-cli", .cloud, .tokens(["It is ", "noon."]))
        let home = ScriptedBrain("home", .home, .tokens(["home"]))
        let router = DockController.makeRouter(brains: [.cloud: claude, .home: home])
        let dock = controller(router: router)
        let reply = try await dock.ask("what time is it")
        XCTAssertEqual(reply, "It is noon."); XCTAssertEqual(claude.asks, 1); XCTAssertEqual(home.asks, 0)
        XCTAssertEqual(dock.frame.brain, .cloud); XCTAssertEqual(dock.frame.brainText, "Cloud")
        XCTAssertEqual(dock.frame.replyText, "It is noon."); XCTAssertEqual(dock.frame.faceBrain, .cloud)
    }

    func testFailoverShowsSwitchedCaptionAndNextBrainAnswers() async throws {
        let claude = ScriptedBrain("claude-cli", .cloud, .fail(BrainError.unavailable("down")))
        let home = ScriptedBrain("home", .home, .tokens(["hi"]))
        let dock = controller(router: DockController.makeRouter(brains: [.cloud: claude, .home: home]))
        let reply = try await dock.ask("hello")
        XCTAssertEqual(reply, "hi"); XCTAssertEqual(dock.frame.caption, "Switched to Home"); XCTAssertEqual(dock.frame.brain, .home)
        now.value = date(12, 0, 3)
        dock.tick()
        XCTAssertNil(dock.frame.caption)
    }

    func testGameModeRefusalShownAndAskedOnceEach() async {
        let a = ScriptedBrain("home", .home, .fail(BrainError.refused("game_mode")))
        let dock = controller(router: DockController.makeRouter(brains: [.home: a]))
        do { _ = try await dock.ask("hi"); XCTFail("should throw") } catch {
            XCTAssertEqual(error as? BrainError, .refused("game_mode"))
        }
        XCTAssertEqual(a.asks, 1)
        XCTAssertEqual(dock.frame.caption, "PC busy (Game Mode)")
    }

    func testAskSetsBrainBusyThenClears() async throws {
        let dock = controller(router: DockController.makeRouter(brains: [.cloud: ScriptedBrain("c", .cloud, .tokens(["x"]))]))
        _ = try await dock.ask("hi")
        XCTAssertEqual(dock.frame.screen, .idle)   // busy flag cleared, nothing else active
    }

    func testNoRouterThrowsUnavailable() async {
        let dock = controller()
        do { _ = try await dock.ask("hi"); XCTFail() } catch { XCTAssertTrue(error is BrainError) }
    }

    // MARK: whole voice turn through the real VoiceSession

    func testFullVoiceTurnThroughVoiceSession() async throws {
        let claude = ScriptedBrain("claude-cli", .cloud, .tokens(["Half past twelve."]))
        let dock = controller(router: DockController.makeRouter(brains: [.cloud: claude]))
        let hub = VoiceEventHub(); dock.attach(to: hub)
        let screens = Box<[DockScreen]>([])
        dock.setFrameHandler { f in if screens.value.last != f.screen { screens.value.append(f.screen) } }
        let speaker = RecordingSpeaker()
        let voice = VoiceSession(transcriber: ScriptedTranscriber("what time is it"), speaker: speaker, events: hub, ask: dock.ask)
        let input = DockInputController(voice: voice, screen: { dock.frame.screen }, send: dock.send, clock: { self.now.value })
        await input.handle(.hotkeyDown)
        XCTAssertEqual(dock.frame.screen, .listening)
        await input.handle(.hotkeyUp)
        for _ in 0..<100 where speaker.spoken.isEmpty { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertEqual(speaker.spoken, ["Half past twelve."]); XCTAssertEqual(claude.asks, 1)
        for _ in 0..<100 where dock.frame.screen != .idle { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertEqual(dock.frame.screen, .idle)
        let order = screens.value.filter { $0 != .idle }
        XCTAssertEqual(order.first, .listening)
        XCTAssertTrue(order.contains(.thinking)); XCTAssertTrue(order.contains(.speaking))
        XCTAssertLessThan(order.firstIndex(of: .thinking)!, order.firstIndex(of: .speaking)!)
    }
}

final class ScriptedTranscriber: SpeechTranscribing, @unchecked Sendable {
    let text: String
    init(_ t: String) { text = t }
    func start(onPartial: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Float) -> Void) async throws { onPartial("what"); onLevel(0.4) }
    func finish() async -> String { text }
    func cancel() async {}
}

final class RecordingSpeaker: SpeechSpeaking, @unchecked Sendable {
    private let lock = NSLock(); private var s: [String] = []
    var spoken: [String] { lock.lock(); defer { lock.unlock() }; return s }
    func speak(_ text: String, onLevel: @escaping @Sendable (Float) -> Void) async { lock.lock(); s.append(text); lock.unlock() }
    func stop() {}
    func availableVoices() -> [VoiceChoice] { [] }
}
