// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class VoiceTests: XCTestCase {
    func testHappyPath() {
        var m = PushToTalkMachine()
        XCTAssertEqual(m.handle(.pressDown), [.cue(.listenStart), .startListening])
        XCTAssertEqual(m.phase, .listening)
        let fx = m.handle(.pressUp(transcript: " what time is it "))
        XCTAssertEqual(fx, [.stopListening, .cue(.listenStop), .askBrain(text: "what time is it", turn: 1)])
        XCTAssertEqual(m.phase, .thinking)
        XCTAssertEqual(m.handle(.reply(text: "It is **noon**. Lunch time.", turn: 1)), [.speak("It is noon. Lunch time.")])
        XCTAssertEqual(m.phase, .speaking)
        _ = m.handle(.speechFinished)
        XCTAssertEqual(m.phase, .idle)
    }

    func testEmptyTranscriptNeverAsksOrSpeaks() {
        var m = PushToTalkMachine()
        _ = m.handle(.pressDown)
        XCTAssertEqual(m.handle(.pressUp(transcript: "  ")), [.stopListening, .cue(.cancelled)])
        XCTAssertEqual(m.phase, .idle)
        XCTAssertEqual(m.handle(.reply(text: "hello", turn: 1)), [])
        XCTAssertEqual(m.phase, .idle)
    }

    func testReplyWithoutVoiceTurnIsNotSpoken() {
        var m = PushToTalkMachine()
        XCTAssertEqual(m.handle(.reply(text: "typed answer", turn: 0)), [])
        XCTAssertEqual(m.phase, .idle)
    }

    func testCancelDropsStaleReply() {
        var m = PushToTalkMachine()
        _ = m.handle(.pressDown); _ = m.handle(.pressUp(transcript: "hi"))
        XCTAssertEqual(m.handle(.cancel), [.cancelBrain, .cue(.cancelled)])
        XCTAssertEqual(m.handle(.reply(text: "late", turn: 1)), [])
        XCTAssertEqual(m.phase, .idle)
    }

    func testBargeInStopsSpeech() {
        var m = PushToTalkMachine()
        _ = m.handle(.pressDown); _ = m.handle(.pressUp(transcript: "hi")); _ = m.handle(.reply(text: "Hello.", turn: 1))
        XCTAssertEqual(m.phase, .speaking)
        XCTAssertEqual(m.handle(.pressDown), [.stopSpeaking, .cue(.listenStart), .startListening])
        XCTAssertEqual(m.phase, .listening)
    }

    func testPauseBlocksAndAborts() {
        var m = PushToTalkMachine()
        _ = m.handle(.pressDown)
        XCTAssertEqual(m.handle(.setPaused(true)), [.stopListening, .discardAudio])
        XCTAssertEqual(m.handle(.pressDown), [])
        XCTAssertEqual(m.phase, .idle)
        _ = m.handle(.setPaused(false))
        XCTAssertEqual(m.handle(.pressDown).count, 2)
    }

    func testPauseWhileThinkingSuppressesSpeech() {
        var m = PushToTalkMachine()
        _ = m.handle(.pressDown); _ = m.handle(.pressUp(transcript: "hi"))
        _ = m.handle(.setPaused(true))
        XCTAssertEqual(m.handle(.reply(text: "Hello.", turn: 1)), [])
    }

    func testFailureReturnsToIdleWithErrorCue() {
        var m = PushToTalkMachine()
        _ = m.handle(.pressDown)
        XCTAssertEqual(m.handle(.failed), [.stopListening, .discardAudio, .cue(.error)])
        XCTAssertEqual(m.phase, .idle)
    }

    func testSpokenTextShortens() {
        let md = "# Title\nHere is **bold** and a [link](https://x.com). Second one. Third one! Fourth one.\n```\ncode()\n```"
        XCTAssertEqual(SpokenText.prepare(md), "Title Here is bold and a link. Second one. Third one!")
        XCTAssertEqual(SpokenText.prepare("It costs 3.5 dollars. Ok."), "It costs 3.5 dollars. Ok.")
        XCTAssertEqual(SpokenText.prepare("```code```"), "")
        XCTAssertLessThanOrEqual(SpokenText.prepare(String(repeating: "a", count: 1000)).count, 360)
    }

    func testCueGate() {
        XCTAssertTrue(SoundCueGate().shouldPlay(.listenStart))
        XCTAssertFalse(SoundCueGate(muted: true).shouldPlay(.listenStart))
        XCTAssertFalse(SoundCueGate().shouldPlay(.listenStart, paused: true))
    }

    func testLevelMeter() {
        var m = LevelMeter()
        XCTAssertEqual(m.process([Float](repeating: 0, count: 100)), 0)
        let loud = m.process([Float](repeating: 0.5, count: 100))
        XCTAssertGreaterThan(loud, 0.2)
        let after = m.process([Float](repeating: 0, count: 100))
        XCTAssertLessThan(after, loud)
        XCTAssertGreaterThan(after, 0)
        XCTAssertEqual(LevelMeter.normalizedRMS([1, -1, 1, -1]), 1, accuracy: 0.001)
    }

    func testIdleReleaseAfterTwoMinutes() throws {
        final class Clock: @unchecked Sendable { var t = Date(timeIntervalSince1970: 0) }
        final class Counter: @unchecked Sendable { var released = 0 }
        let clock = Clock(), counter = Counter()
        let r = IdleReleasingResource<NSObject>(idleAfter: 120, clock: { clock.t }, make: { NSObject() }, onRelease: { _ in counter.released += 1 })
        XCTAssertFalse(r.isLoaded)
        _ = try r.acquire()
        clock.t = Date(timeIntervalSince1970: 500)
        XCTAssertFalse(r.releaseIfIdle(), "in use")
        r.relinquish()
        clock.t = Date(timeIntervalSince1970: 600)
        XCTAssertFalse(r.releaseIfIdle(), "only 100 s idle")
        clock.t = Date(timeIntervalSince1970: 621)
        XCTAssertTrue(r.releaseIfIdle())
        XCTAssertFalse(r.isLoaded)
        XCTAssertEqual(counter.released, 1)
        _ = try r.acquire()   // reloads lazily
        XCTAssertTrue(r.isLoaded)
    }

    func testVoicePicker() {
        let vs = [VoiceChoice(id: "a", name: "Alex", language: "en-US", quality: .standard),
                  VoiceChoice(id: "b", name: "Daniel", language: "en-GB", quality: .enhanced),
                  VoiceChoice(id: "c", name: "Amelie", language: "fr-FR", quality: .premium)]
        XCTAssertEqual(VoicePicker.choices(vs, language: "en-GB").map(\.id), ["b", "a"])
        XCTAssertEqual(VoicePicker.pick(vs, language: "en-GB", preferredID: "a")?.id, "a")
        XCTAssertEqual(VoicePicker.pick(vs, language: "en-GB", preferredID: "gone")?.id, "b")
        XCTAssertEqual(VoicePicker.pick(vs, language: "de", preferredID: nil)?.id, "a")
    }

    func testSessionSpeaksOnlyAfterVoiceTurn() async throws {
        let s = FakeSpeaker()
        let session = VoiceSession(transcriber: FakeTranscriber(final: "set a timer"), speaker: s, ask: { _ in "Done. Ten minutes." })
        await session.pressDown()
        await session.pressUp()
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(s.spoken, ["Done. Ten minutes."])
        let phase = await session.phase
        XCTAssertEqual(phase, .idle)
    }

    func testSessionSilentWhenNothingHeard() async throws {
        let s = FakeSpeaker()
        let session = VoiceSession(transcriber: FakeTranscriber(final: ""), speaker: s, ask: { _ in "never" })
        await session.pressDown(); await session.pressUp()
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertTrue(s.spoken.isEmpty)
    }

    func testSessionPausedIgnoresPress() async {
        let t = FakeTranscriber(final: "hi")
        let session = VoiceSession(transcriber: t, speaker: FakeSpeaker(), ask: { _ in "x" })
        await session.setPaused(true)
        await session.pressDown()
        XCTAssertEqual(t.starts, 0)
    }
}

final class FakeTranscriber: SpeechTranscribing, @unchecked Sendable {
    let final: String
    var starts = 0
    init(final: String) { self.final = final }
    func start(onPartial: @escaping @Sendable (String) -> Void, onLevel: @escaping @Sendable (Float) -> Void) async throws { starts += 1 }
    func finish() async -> String { final }
    func cancel() async {}
}

final class FakeSpeaker: SpeechSpeaking, @unchecked Sendable {
    private let lock = NSLock()
    private var _spoken: [String] = []
    var spoken: [String] { lock.lock(); defer { lock.unlock() }; return _spoken }
    func speak(_ text: String, onLevel: @escaping @Sendable (Float) -> Void) async { lock.lock(); _spoken.append(text); lock.unlock() }
    func stop() {}
    func availableVoices() -> [VoiceChoice] { [] }
}

func makeVoiceToolContext() -> ToolContext {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("hv-\(UUID().uuidString)")
    return ToolContext(memory: MemoryStore(url: dir.appendingPathComponent("memory.md")),
                       notes: NotesStore(dir: dir.appendingPathComponent("notes")), host: UnsupportedHostActions())
}
