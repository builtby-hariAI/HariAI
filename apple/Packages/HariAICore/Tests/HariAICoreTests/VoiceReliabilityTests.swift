// Built by Hari - MIT License
import XCTest
@testable import HariAICore

/// Push-to-talk must never fail silently or hang: every failure shows a message, every wait has a limit.
final class VoiceReliabilityTests: XCTestCase {
    final class Notices: @unchecked Sendable {
        private let lock = NSLock()
        private var _list: [String] = []
        private var _problems: [VoiceProblem] = []
        var list: [String] { lock.lock(); defer { lock.unlock() }; return _list }
        var problems: [VoiceProblem] { lock.lock(); defer { lock.unlock() }; return _problems }
        func add(_ e: VoiceEvent) {
            lock.lock(); defer { lock.unlock() }
            if case .notice(let t) = e { _list.append(t) }
            if case .problem(let p) = e { _problems.append(p) }
        }
    }

    /// First start is slow (a permission prompt), later ones are quick.
    final class SlowFirstStart: SpeechTranscribing, @unchecked Sendable {
        private let lock = NSLock()
        private var calls = 0
        private var _open = false
        private var _cancels = 0
        var micOpen: Bool { lock.lock(); defer { lock.unlock() }; return _open }
        var cancels: Int { lock.lock(); defer { lock.unlock() }; return _cancels }
        func start(onPartial: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Float) -> Void) async throws {
            lock.lock(); calls += 1; let n = calls; lock.unlock()
            if n == 1 { try? await Task.sleep(nanoseconds: 200_000_000) }
            lock.lock(); _open = true; lock.unlock()
        }
        func finish() async -> String { lock.lock(); _open = false; lock.unlock(); return "hello" }
        func cancel() async { lock.lock(); _open = false; _cancels += 1; lock.unlock() }
    }

    func hubWithNotices() -> (VoiceEventHub, Notices) {
        let hub = VoiceEventHub(), box = Notices()
        hub.subscribe { box.add($0) }
        return (hub, box)
    }

    func testStaleStartCompletingLateDoesNotKillTheNewTurnsMicrophone() async throws {
        let t = SlowFirstStart()
        let session = VoiceSession(transcriber: t, speaker: FakeSpeaker(), ask: { _ in "x" })
        let down1 = Task { await session.pressDown() }
        try await Task.sleep(nanoseconds: 40_000_000)
        await session.pressUp()                        // released while the first start is still suspended
        let down2 = Task { await session.pressDown() }  // and pressed again straight away
        await down1.value; await down2.value
        try await Task.sleep(nanoseconds: 100_000_000)
        let phase = await session.phase
        XCTAssertEqual(phase, .listening)
        XCTAssertTrue(t.micOpen, "the newer turn must keep its microphone")
    }

    func testNothingHeardShowsDidntCatchThat() async throws {
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: FakeTranscriber(final: "   "), speaker: FakeSpeaker(), events: hub, ask: { _ in "never" })
        await session.pressDown(); await session.pressUp()
        XCTAssertEqual(box.list, ["Didn't catch that."])
        let phase = await session.phase
        XCTAssertEqual(phase, .idle)
    }

    struct Denied: VoiceReportableError {
        var voiceProblem: VoiceProblem { .permissionDenied }
        var voiceMessage: String { "Microphone access is off." }
    }

    func testPermissionDeniedShowsItsMessage() async {
        let t = FakeTranscriber(final: "x"); t.failWith = Denied()
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: t, speaker: FakeSpeaker(), events: hub, ask: { _ in "x" })
        await session.pressDown()
        XCTAssertEqual(box.problems, [.permissionDenied])
        XCTAssertEqual(box.list, ["Microphone access is off."])
        let phase = await session.phase
        XCTAssertEqual(phase, .idle)
    }

    func testOtherStartErrorsAreShownNotSwallowed() async {
        struct Boom: Error {}
        let t = FakeTranscriber(final: "x"); t.failWith = Boom()
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: t, speaker: FakeSpeaker(), events: hub, ask: { _ in "x" })
        await session.pressDown()
        XCTAssertEqual(box.problems, [.other])
        XCTAssertEqual(box.list.count, 1)
        XCTAssertTrue(box.list[0].hasPrefix("Speech recognition couldn't start"))
    }

    func testHungStartTimesOutAndLeavesListening() async {
        let t = FakeTranscriber(final: "x"); t.startDelayMs = 3000
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: t, speaker: FakeSpeaker(), events: hub, startTimeout: 0.1, ask: { _ in "x" })
        await session.pressDown()
        XCTAssertEqual(box.list, ["Speech recognition didn't start in time."])
        let phase = await session.phase
        XCTAssertEqual(phase, .idle)
        XCTAssertGreaterThanOrEqual(t.cancels, 1)
    }

    func testHungFinishTimesOutInsteadOfSticking() async {
        final class Hang: SpeechTranscribing, @unchecked Sendable {
            func start(onPartial: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Float) -> Void) async throws {}
            func finish() async -> String { try? await Task.sleep(nanoseconds: 3_000_000_000); return "late" }
            func cancel() async {}
        }
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: Hang(), speaker: FakeSpeaker(), events: hub, finishTimeout: 0.1, ask: { _ in "x" })
        await session.pressDown(); await session.pressUp()
        XCTAssertEqual(box.list, ["Speech recognition took too long."])
        let phase = await session.phase
        XCTAssertEqual(phase, .idle)
    }

    func testAskFailureShowsAMessage() async throws {
        struct Down: LocalizedError { var errorDescription: String? { "Claude is offline" } }
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: FakeTranscriber(final: "hi there"), speaker: FakeSpeaker(), events: hub, ask: { _ in throw Down() })
        await session.pressDown(); await session.pressUp()
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertEqual(box.list, ["Couldn't answer: Claude is offline"])
        let phase = await session.phase
        XCTAssertEqual(phase, .idle)
    }

    func testHeldTooLongReleasesTheMicrophone() async throws {
        let t = FakeTranscriber(final: "hello there")
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: t, speaker: FakeSpeaker(), events: hub, maxListenSeconds: 0.15, ask: { _ in "ok" })
        await session.pressDown()
        XCTAssertTrue(t.micOpen)
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertFalse(t.micOpen, "a lost release must not leave the microphone open")
        XCTAssertTrue(box.list.contains("Stopped listening (held too long)."))
        let phase = await session.phase
        XCTAssertNotEqual(phase, .listening)
    }

    func testNormalReleaseCancelsTheLimit() async throws {
        let t = FakeTranscriber(final: "")
        let (hub, box) = hubWithNotices()
        let session = VoiceSession(transcriber: t, speaker: FakeSpeaker(), events: hub, maxListenSeconds: 0.2, ask: { _ in "ok" })
        await session.pressDown(); await session.pressUp()
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertFalse(box.list.contains("Stopped listening (held too long)."))
    }
}
