// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class FacePacerTests: XCTestCase {
    private func pace(_ s: FaceState = .idle, visible: Bool = true, occluded: Bool = false, night: Bool = false,
                      reduce: Bool = false, moving: Bool = false, since: Double = 100) -> FacePace {
        FacePacer(state: s, visible: visible, occluded: occluded, night: night, reduceMotion: reduce, levelMoving: moving, secondsSinceChange: since).pace
    }
    private let active = FacePace.interval(1.0 / 30), calm = FacePace.interval(1.0 / 10)

    func testActiveStatesRunAt30() {
        for s in [FaceState.listening, .speaking, .thinking] { XCTAssertEqual(pace(s), active) }
        XCTAssertEqual(active.fps, 30, accuracy: 1e-9)
    }
    func testIdleAndSleepBreatheAt10() {
        XCTAssertEqual(pace(.idle), calm); XCTAssertEqual(pace(.sleep), calm)
        XCTAssertEqual(calm.fps, 10, accuracy: 1e-9)
    }
    func testStateChangeSettlesAt30ThenCalms() {
        XCTAssertEqual(pace(.idle, since: 0.2), active)
        XCTAssertEqual(pace(.idle, since: FacePacer.settleSeconds), calm)
    }
    func testLevelMovingForcesActive() { XCTAssertEqual(pace(.idle, moving: true), active) }
    func testHiddenOccludedNightPause() {
        for s in FaceState.allCases {
            XCTAssertEqual(pace(s, visible: false), .paused)
            XCTAssertEqual(pace(s, occluded: true), .paused)
            XCTAssertEqual(pace(s, night: true), .paused)
        }
        XCTAssertTrue(FacePace.paused.isPaused); XCTAssertEqual(FacePace.paused.fps, 0)
    }
    func testHiddenBeatsActivity() { XCTAssertEqual(pace(.speaking, occluded: true, moving: true, since: 0), .paused) }
    func testReduceMotionPausesWhenSettled() {
        for s in FaceState.allCases { XCTAssertEqual(pace(s, reduce: true), .paused) }
    }
    func testReduceMotionStillDrawsWhileMovingOrJustChanged() {
        XCTAssertEqual(pace(.speaking, reduce: true, moving: true), active)
        XCTAssertEqual(pace(.idle, reduce: true, since: 0.1), active)
    }
}
