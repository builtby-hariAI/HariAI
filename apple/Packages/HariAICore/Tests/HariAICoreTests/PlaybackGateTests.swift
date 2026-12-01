// Built by Hari - MIT License
#if canImport(AVFoundation)
import XCTest
@testable import HariAICore

/// The speaker's wait gate must resume exactly once, whichever side (stop, finish, timeout) gets there first.
final class PlaybackGateTests: XCTestCase {
    func testStopBeforeWaiterInstalledDoesNotHang() async {
        let gate = PlaybackState()
        gate.abort()   // stop() ran before the waiter existed
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in gate.install(c) }
    }

    func testStopAfterWaiterInstalledResumes() async {
        let gate = PlaybackState()
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            gate.install(c)
            gate.abort()
        }
    }

    func testDoubleAbortAndFinishResumeOnlyOnce() async {
        let gate = PlaybackState()
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            gate.install(c)
            gate.abort(); gate.abort()
            gate.endOfSpeech(); gate.played()
        }
        // A second resume would trap inside CheckedContinuation; reaching here means it did not.
    }

    func testFinishesWhenSpeechEndedAndAllBuffersPlayed() async {
        let gate = PlaybackState()
        gate.scheduled(); gate.scheduled()
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            gate.install(c)
            gate.endOfSpeech()
            gate.played()
            gate.played()
        }
    }

    func testTimeoutScalesWithTextLength() {
        XCTAssertEqual(PlaybackState.timeoutSeconds(forCharacters: 0), 5, accuracy: 0.001)
        XCTAssertEqual(PlaybackState.timeoutSeconds(forCharacters: 120), 25, accuracy: 0.001)
    }
}
#endif
