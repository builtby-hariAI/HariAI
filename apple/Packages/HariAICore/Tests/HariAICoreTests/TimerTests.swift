// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var t: Date
    init(_ t: Date = Date(timeIntervalSince1970: 1_800_000_000)) { self.t = t }
    var now: Date { lock.lock(); defer { lock.unlock() }; return t }
    func advance(_ s: TimeInterval) { lock.lock(); t = t.addingTimeInterval(s); lock.unlock() }
}

final class RecordingAlarm: TimerAlarm, TimerBackupNotifier, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var ringing: [String] = []
    private(set) var scheduled: [String] = []
    private(set) var cancelled: [String] = []
    func startRinging(_ t: HariTimer) { lock.lock(); ringing.append(t.id); lock.unlock() }
    func stopRinging(id: String) { lock.lock(); ringing.removeAll { $0 == id }; lock.unlock() }
    func schedule(_ t: HariTimer) { lock.lock(); scheduled.append(t.id); lock.unlock() }
    func cancel(id: String) { lock.lock(); cancelled.append(id); lock.unlock() }
}

private final class Ids: @unchecked Sendable { var n = 0 }

final class TimerTests: XCTestCase {
    private func make(_ clock: TestClock, _ rec: RecordingAlarm, _ p: TimerPersistence = MemoryTimerPersistence()) -> TimerScheduler {
        let ids = Ids()
        return TimerScheduler(clock: { clock.now }, alarm: rec, notifier: rec, persistence: p,
                              makeID: { ids.n += 1; return "t\(ids.n)" }, autoPoll: false)
    }

    func testRingsWhenDueAndStaysUntilDismissed() async throws {
        let clock = TestClock(), rec = RecordingAlarm()
        let s = make(clock, rec)
        let t = try await s.start(seconds: 600, label: "pasta")
        XCTAssertEqual(rec.scheduled, [t.id])
        clock.advance(599)
        var fired = await s.tick()
        XCTAssertTrue(fired.isEmpty)
        clock.advance(1)
        fired = await s.tick()
        XCTAssertEqual(fired.map(\.id), [t.id])
        XCTAssertEqual(rec.ringing, [t.id])
        clock.advance(3600)
        fired = await s.tick()
        XCTAssertTrue(fired.isEmpty, "rings once, keeps ringing")
        let list = await s.list()
        XCTAssertEqual(list.first?.state, .ringing)
        _ = try await s.cancel(label: "pasta")
        XCTAssertTrue(rec.ringing.isEmpty)
        XCTAssertEqual(rec.cancelled, [t.id])
        let after = await s.list()
        XCTAssertTrue(after.isEmpty)
        await s.stop()
    }

    func testSurvivesSleepBecauseItUsesTheWallClock() async throws {
        let clock = TestClock(), rec = RecordingAlarm()
        let s = make(clock, rec)
        try await s.start(seconds: 300)
        clock.advance(8 * 3600)            // the Mac slept all night
        await s.wake()
        XCTAssertEqual(rec.ringing.count, 1)
        await s.stop()
    }

    func testRestoreAfterRelaunch() async throws {
        let clock = TestClock(), rec = RecordingAlarm()
        let p = MemoryTimerPersistence()
        let a = make(clock, rec, p)
        try await a.start(seconds: 60, label: "a")
        try await a.start(seconds: 7200, label: "b")
        await a.stop()
        clock.advance(120)
        let rec2 = RecordingAlarm()
        let b = make(clock, rec2, p)
        await b.restore()
        XCTAssertEqual(rec2.ringing.count, 1)
        XCTAssertEqual(rec2.scheduled.count, 1)
        let list = await b.list()
        XCTAssertEqual(list.map(\.label), ["a", "b"])
        await b.stop()
    }

    func testFilePersistenceRoundTrip() {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("timers-\(UUID()).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let p = FileTimerPersistence(url: url)
        let t = HariTimer(id: "x", label: "L", seconds: 5, startedAt: Date(timeIntervalSince1970: 100), endsAt: Date(timeIntervalSince1970: 105), state: .running)
        p.save([t])
        XCTAssertEqual(p.load(), [t])
    }

    func testValidationAndLimits() async throws {
        let s = make(TestClock(), RecordingAlarm())
        do { _ = try await s.start(seconds: 0); XCTFail() } catch { XCTAssertEqual(error as? TimerError, .invalidSeconds) }
        do { _ = try await s.start(seconds: 86_401); XCTFail() } catch { XCTAssertEqual(error as? TimerError, .invalidSeconds) }
        for _ in 0..<TimerScheduler.maxActive { try await s.start(seconds: 10) }
        do { _ = try await s.start(seconds: 10); XCTFail() } catch { XCTAssertEqual(error as? TimerError, .tooMany) }
        await s.stop()
    }

    func testCancelResolution() async throws {
        let s = make(TestClock(), RecordingAlarm())
        try await s.start(seconds: 10, label: "tea")
        try await s.start(seconds: 20, label: "tea bags")
        do { _ = try await s.cancel(); XCTFail() } catch {
            guard case .ambiguous = error as? TimerError else { return XCTFail("\(error)") }
        }
        let t = try await s.cancel(label: "tea")        // exact beats contains
        XCTAssertEqual(t.seconds, 10)
        _ = try await s.cancel()                         // only one left
        do { _ = try await s.cancel(label: "x"); XCTFail() } catch { XCTAssertEqual(error as? TimerError, .notFound) }
        await s.stop()
    }

    func testToolsMatchSpec() async throws {
        let clock = TestClock(), rec = RecordingAlarm()
        let s = make(clock, rec)
        let ctx = makeVoiceToolContext()
        let tools = Dictionary(uniqueKeysWithValues: TimerTools.all(scheduler: s).map { ($0.name, $0) })
        XCTAssertEqual(Set(tools.keys), ["set_timer", "cancel_timer", "list_timers"])
        let out = try await tools["set_timer"]!.run(["seconds": .number(600), "label": .string("pasta")], context: ctx)
        XCTAssertEqual(out.text, #"{"id":"t1"}"#, "spec: returns {id}")
        XCTAssertEqual(out.undo, UndoRef(kind: "cancel_timer", id: "t1"))
        for bad: JSONValue in [.number(0), .number(90000), .number(1.5), .string("10")] {
            do { _ = try await tools["set_timer"]!.run(["seconds": bad], context: ctx); XCTFail("accepted \(bad)") }
            catch { XCTAssertTrue(error is ToolError) }
        }
        let list = try await tools["list_timers"]!.run([:], context: ctx)
        let listed = try JSONValue.parse(Data(list.text.utf8))
        XCTAssertEqual(listed["timers"]?.array?.count, 1)
        XCTAssertEqual(listed["timers"]?.array?.first?["id"]?.string, "t1")
        XCTAssertEqual(listed["timers"]?.array?.first?["label"]?.string, "pasta")
        XCTAssertEqual(listed["timers"]?.array?.first?["seconds_left"]?.number, 600)
        let c = try await tools["cancel_timer"]!.run(["id": .string("t1")], context: ctx)
        XCTAssertEqual(c.text, "Cancelled pasta.")
        let none = try await tools["list_timers"]!.run([:], context: ctx)
        XCTAssertEqual(none.text, #"{"timers":[]}"#)
        await s.stop()
    }

    func testBackgroundLoopFiresTimer() async throws {
        let rec = RecordingAlarm()
        let s = TimerScheduler(alarm: rec, notifier: rec)
        try await s.start(seconds: 1)
        try await Task.sleep(nanoseconds: 1_800_000_000)
        XCTAssertEqual(rec.ringing.count, 1)
        await s.stop()
    }

    func testDurationText() {
        XCTAssertEqual(DurationText.spoken(90), "1 minute 30 seconds")
        XCTAssertEqual(DurationText.spoken(3600), "1 hour")
        XCTAssertEqual(DurationText.spoken(45), "45 seconds")
    }

    func testAlarmToneIsAValidWav() {
        let d = AlarmTone.wavData()
        XCTAssertEqual(String(decoding: d.prefix(4), as: UTF8.self), "RIFF")
        XCTAssertEqual(String(decoding: d[8..<12], as: UTF8.self), "WAVE")
        XCTAssertGreaterThan(d.count, 44_100)
    }
}
