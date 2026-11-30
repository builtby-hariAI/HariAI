// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class FaceModelTests: XCTestCase {
    func testDefaultsAndEnums() {
        let m = FaceModel()
        XCTAssertEqual([m.state.rawValue, m.style.rawValue, m.brain.rawValue], ["idle", "minimal", "local"]); XCTAssertEqual(m.level, 0)
        XCTAssertEqual(FaceState.allCases.map(\.rawValue), ["idle", "listening", "thinking", "speaking", "sleep"])
        XCTAssertEqual(FaceStyle.allCases.map(\.rawValue), ["minimal", "metallic", "pixel", "hologram"])
        XCTAssertEqual(FaceBrain.allCases.map(\.rawValue), ["cloud", "local", "home"])
    }

    func testNormalisersTrimLowercaseAndIgnoreInvalid() {
        XCTAssertEqual(FaceState.parse(" Speaking "), .speaking)
        XCTAssertEqual(FaceState.parse("night"), .sleep, "Primus night = sleep")
        XCTAssertNil(FaceState.parse("dancing")); XCTAssertEqual(FaceStyle.parse("PIXEL"), .pixel); XCTAssertNil(FaceBrain.parse("moon"))
        var m = FaceModel(state: .thinking, style: .metallic, brain: .home)
        XCTAssertFalse(m.set(stateString: "dancing", styleString: "x", brainString: "moon"), "invalid values keep the previous ones")
        XCTAssertEqual([m.state.rawValue, m.style.rawValue, m.brain.rawValue], ["thinking", "metallic", "home"])
        XCTAssertTrue(m.set(stateString: "listening")); XCTAssertEqual(m.state, .listening)
    }

    func testLevelClampsAndSurvivesGarbage() {
        XCTAssertEqual(FaceLevel.normalize(2.0), 1); XCTAssertEqual(FaceLevel.normalize(-3.0), 0)
        XCTAssertEqual(FaceLevel.normalize("0.5"), 0.5); XCTAssertEqual(FaceLevel.normalize(Double.nan), 0)
        XCTAssertEqual(FaceLevel.normalize(Double.infinity), 0); XCTAssertEqual(FaceLevel.normalize("loud"), 0); XCTAssertEqual(FaceLevel.normalize(nil as String?), 0)
    }

    func testEnvelopeMatchesFormula() {
        // rising: tau 0.06
        let up = FaceLevel.smooth(current: 0, target: 1, dt: 0.06)
        XCTAssertEqual(up, 1 - exp(-1.0), accuracy: 1e-12)
        // falling: tau 0.22
        let down = FaceLevel.smooth(current: 1, target: 0, dt: 0.22)
        XCTAssertEqual(down, exp(-1.0), accuracy: 1e-12)
        XCTAssertEqual(FaceLevel.smooth(current: 0.9985, target: 1, dt: 0.0001), 1, "snaps within 0.002")
        XCTAssertEqual(FaceLevel.smooth(current: 0.5, target: 0.5, dt: 1), 0.5)
        XCTAssertEqual(FaceLevel.smooth(current: 0.2, target: 1, dt: -5), 0.2, "negative dt is 0")
    }

    func testOnlyListeningAndSpeakingShowLevelAndLoopStopsWhenCaughtUp() {
        var m = FaceModel(state: .speaking, level: 0)
        m.set(level: 0.8)
        XCTAssertTrue(m.needsLoop)
        var steps = 0
        while m.needsLoop && steps < 1000 { m.tick(1.0 / 60); steps += 1 }
        XCTAssertEqual(m.shown, 0.8); XCTAssertLessThan(steps, 120)
        m.set(state: .thinking)
        XCTAssertEqual(m.target, 0); XCTAssertTrue(m.needsLoop)
        while m.needsLoop { m.tick(1.0 / 60) }
        XCTAssertEqual(m.shown, 0)
        XCTAssertFalse(FaceState.idle.levelDriven); XCTAssertTrue(FaceState.listening.levelDriven)
    }
}

final class FaceSpecTests: XCTestCase {
    func testColoursFromSpec() {
        XCTAssertEqual(FaceSpec.brainColor(.cloud, dark: false).hex, 0xD9573A); XCTAssertEqual(FaceSpec.brainColor(.cloud, dark: true).hex, 0xFF8A6B)
        XCTAssertEqual(FaceSpec.brainColor(.local, dark: false).hex, 0x4257B3); XCTAssertEqual(FaceSpec.brainColor(.local, dark: true).hex, 0x86B4E8)
        XCTAssertEqual(FaceSpec.brainColor(.home, dark: false).hex, 0x16915A); XCTAssertEqual(FaceSpec.brainColor(.home, dark: true).hex, 0x4FD08A)
        XCTAssertEqual(FaceSpec.plateColor(dark: false).hex, 0xE1E6F7); XCTAssertEqual(FaceSpec.plateColor(dark: true).hex, 0x292F5C)
        XCTAssertEqual(FaceSpec.edgeColor(dark: false).hex, 0xC9D1EE); XCTAssertEqual(FaceSpec.edgeColor(dark: true).hex, 0x363D70)
    }

    func testGeometryFromSpec() {
        XCTAssertEqual([FaceSpec.width, FaceSpec.height], [240, 180])
        XCTAssertEqual(FaceSpec.leftEye.x, 86); XCTAssertEqual(FaceSpec.rightEye.x, 154); XCTAssertEqual(FaceSpec.leftEye.y, 76)
        XCTAssertEqual(FaceSpec.center.x, 120)
        XCTAssertEqual(FaceSpec.bars, 21); XCTAssertEqual(FaceSpec.barX(0), 60); XCTAssertEqual(FaceSpec.barX(10), 120); XCTAssertEqual(FaceSpec.barX(20), 180)
        XCTAssertEqual(FaceSpec.barTop + FaceSpec.barHeight / 2, FaceSpec.waveCenterY)
        XCTAssertEqual(FaceSpec.ringRadius, 64); XCTAssertEqual(FaceSpec.dots.map(\.x), [108, 120, 132])
        XCTAssertEqual(FaceSpec.plate.w, 212); XCTAssertEqual(FaceSpec.plate.radius, 36); XCTAssertEqual(FaceSpec.screws.count, 4)
        XCTAssertEqual(FaceSpec.pill.radius, 13); XCTAssertEqual(FaceSpec.pixel.w, 24); XCTAssertEqual(FaceSpec.scanOffsets, [-9, -3, 3, 9])
    }
}

final class FaceMotionTests: XCTestCase {
    func testBlinkKeyframes() {
        XCTAssertEqual(FaceMotion.blink(0), 1); XCTAssertEqual(FaceMotion.blink(5.2 * 0.93), 1, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.blink(5.2 * 0.96), 0.08, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.blink(5.2), 1, accuracy: 1e-9); XCTAssertEqual(FaceMotion.blink(5.2 * 2 + 5.2 * 0.96), 0.08, accuracy: 1e-9, "loops")
        let mid = FaceMotion.blink(5.2 * 0.945); XCTAssertTrue(mid < 1 && mid > 0.08)
        // pixel: two steps, so only 1 / 0.54 / 0.08 inside the closing segment
        XCTAssertEqual(FaceMotion.blink(5.2 * 0.9450, pixel: true), 1, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.blink(5.2 * 0.9500, pixel: true), 0.54, accuracy: 1e-9)
    }

    func testDriftKeyframes() {
        func at(_ p: Double) -> (Double, Double) { let d = FaceMotion.drift(11 * p); return (d.x, d.y) }
        for (p, want) in [(0.0, (0.0, 0.0)), (0.25, (4.0, -2.0)), (0.5, (-3.0, 2.5)), (0.75, (-4.0, -1.5)), (1.0, (0.0, 0.0))] {
            XCTAssertEqual(at(p).0, want.0, accuracy: 1e-9); XCTAssertEqual(at(p).1, want.1, accuracy: 1e-9)
        }
        for k in 0..<200 { let d = FaceMotion.drift(Double(k) * 0.37); XCTAssertLessThanOrEqual(abs(d.x), 4.0001); XCTAssertLessThanOrEqual(abs(d.y), 2.5001) }
    }

    func testBarTimingsAndRange() {
        XCTAssertEqual(FaceMotion.barPeriod(0), 0.90, accuracy: 1e-12)
        XCTAssertEqual(FaceMotion.barPeriod(1), 0.90 + 7 * 0.06, accuracy: 1e-12)
        XCTAssertEqual(FaceMotion.barPeriod(2), 0.90 + 3 * 0.06, accuracy: 1e-12)   // 14 % 11 = 3
        XCTAssertEqual(FaceMotion.barDelay(0), 0); XCTAssertEqual(FaceMotion.barDelay(2), -Double(10 % 9) * 0.11, accuracy: 1e-12)
        XCTAssertEqual(FaceMotion.bar(0, 0), 0.3, accuracy: 1e-9); XCTAssertEqual(FaceMotion.bar(0, 0.45), 1, accuracy: 1e-9)
        for i in 0..<FaceSpec.bars { for k in 0..<50 { let v = FaceMotion.bar(i, Double(k) * 0.1); XCTAssertTrue(v >= 0.3 - 1e-9 && v <= 1 + 1e-9) } }
    }

    func testDotsPulseWithDelays() {
        XCTAssertEqual(FaceMotion.dot(0, 0), 0.3, accuracy: 1e-9); XCTAssertEqual(FaceMotion.dot(0, 0.48), 1, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.dot(1, 0.2), 0.3, accuracy: 1e-9); XCTAssertEqual(FaceMotion.dot(2, 0.4 + 0.48), 1, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.dot(0, 1.2), 0.3, accuracy: 1e-9)
    }

    func testZBobAndHologramFlicker() {
        XCTAssertEqual(FaceMotion.zz(0).dy, 0); XCTAssertEqual(FaceMotion.zz(0).opacity, 0.35, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.zz(2).dy, -5, accuracy: 1e-9); XCTAssertEqual(FaceMotion.zz(2).opacity, 0.8, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.zz(4).dy, 0, accuracy: 1e-9)
        XCTAssertEqual(FaceMotion.flicker(0), 1); XCTAssertEqual(FaceMotion.flicker(6 * 0.965), 1)
        XCTAssertEqual(FaceMotion.flicker(6 * 0.975), 0.82); XCTAssertEqual(FaceMotion.flicker(6 * 0.985), 1); XCTAssertEqual(FaceMotion.flicker(6 * 0.995), 0.9)
        XCTAssertEqual(FaceMotion.flicker(6 + 1), 1)
    }

    func testEasingEndpointsAndMonotonic() {
        for f in [FaceEase.ease, FaceEase.easeInOut] {
            XCTAssertEqual(f(0), 0); XCTAssertEqual(f(1), 1); XCTAssertEqual(f(0.5), f(0.5))
            var last = -1.0; for k in 0...20 { let v = f(Double(k) / 20); XCTAssertGreaterThanOrEqual(v, last); last = v }
        }
        XCTAssertEqual(FaceEase.easeInOut(0.5), 0.5, accuracy: 1e-6)
        XCTAssertEqual(FaceEase.steps(2, 0.4), 0); XCTAssertEqual(FaceEase.steps(2, 0.5), 0.5); XCTAssertEqual(FaceEase.steps(2, 1), 1)
    }
}

final class FaceAnimatorTests: XCTestCase {
    func animator(_ state: FaceState, style: FaceStyle = .minimal, level: Double = 0, reduce: Bool = false, at t: Double = 100) -> FaceAnimator {
        let a = FaceAnimator()
        a.update(state: state, style: style, brain: .local, level: level, reduceMotion: reduce, at: t)
        return a
    }

    func testIdleHasEyesOnlyAndSpeakingShowsRing() {
        let f = animator(.idle).frame(at: 1000)
        XCTAssertEqual(f.ringOpacity, 0); XCTAssertEqual(f.waveOpacity, 0); XCTAssertEqual(f.dotsOpacity, 0); XCTAssertEqual(f.zzOpacity, 0); XCTAssertEqual(f.eyeScale, 1)
        let a = animator(.speaking, level: 1)
        var f2 = a.frame(at: 100)
        for k in 1...100 { f2 = a.frame(at: 100 + Double(k) / 60) }       // 1.7 s: fade (0.25 s) and envelope are done
        XCTAssertEqual(f2.ringOpacity, 0.8, accuracy: 1e-9); XCTAssertEqual(f2.ringScale, 1.14, accuracy: 1e-9)
    }

    func testListeningScalesEyesShowsWaveAndWaveHeightFollowsLevel() {
        let a = animator(.listening, level: 0)
        var f = a.frame(at: 100)
        for k in 1...60 { f = a.frame(at: 100 + Double(k) / 60) }
        XCTAssertEqual(f.eyeScale, 1.07, accuracy: 1e-9); XCTAssertEqual(f.waveOpacity, 1, accuracy: 1e-9); XCTAssertEqual(f.waveScaleY, 0.2, accuracy: 1e-9)
        a.update(state: .listening, style: .minimal, brain: .local, level: 1, reduceMotion: false, at: 101)
        for k in 1...60 { f = a.frame(at: 101 + Double(k) / 60) }
        XCTAssertEqual(f.waveScaleY, 1, accuracy: 1e-9)
    }

    func testThinkingOffsetAndDotsAfterTransition() {
        let a = animator(.thinking)
        var f = a.frame(at: 100)
        for k in 1...90 { f = a.frame(at: 100 + Double(k) / 60) }
        XCTAssertEqual(f.eyeOffset.x, -7, accuracy: 1e-9); XCTAssertEqual(f.eyeOffset.y, -5, accuracy: 1e-9); XCTAssertEqual(f.dotsOpacity, 1, accuracy: 1e-9)
    }

    func testSleepClosesEyesDimsThemAndShowsZ() {
        let a = animator(.sleep)
        var f = a.frame(at: 100)
        for k in 1...90 { f = a.frame(at: 100 + Double(k) / 60) }
        XCTAssertEqual(f.lidScaleY, 0.1, accuracy: 1e-9); XCTAssertEqual(f.eyeOpacity, 0.55, accuracy: 1e-9)
        XCTAssertEqual(f.eyeOffset.x, 0, accuracy: 1e-9); XCTAssertGreaterThan(f.zzOpacity, 0.3)
    }

    func testTransitionIsEasedNotInstant() {
        let a = animator(.listening)
        let start = a.frame(at: 100).eyeScale
        let mid = a.frame(at: 100.15).eyeScale
        XCTAssertEqual(start, 1, accuracy: 1e-9); XCTAssertTrue(mid > 1.0 && mid < 1.07)
    }

    func testReduceMotionStopsLoopsAndTransitionsButFollowsLevel() {
        let a = animator(.speaking, level: 0.5, reduce: true)
        let f = a.frame(at: 100.001)
        XCTAssertEqual(f.lidScaleY, 1); XCTAssertEqual(f.eyeOffset.x, 0); XCTAssertEqual(f.eyeOffset.y, 0)
        XCTAssertEqual(f.barScaleY, [Double](repeating: 0.6, count: 21)); XCTAssertEqual(f.dotOpacity, [1, 1, 1])
        XCTAssertEqual(f.ringOpacity, 0.18 + 0.62 * a.model.shown, accuracy: 1e-12, "ring shows at once, with no fade")
        let t = animator(.thinking, reduce: true).frame(at: 100.001)
        XCTAssertEqual(t.eyeOffset.x, 0, "thinking offset is dropped"); XCTAssertEqual(t.dotsOpacity, 1)
        let h = animator(.idle, style: .hologram, reduce: true).frame(at: 6 * 0.975)
        XCTAssertEqual(h.faceOpacity, 1, "no flicker")
        let s = animator(.sleep, reduce: true).frame(at: 100.001)
        XCTAssertEqual(s.lidScaleY, 0.1, accuracy: 1e-9, "closed eyes stay closed"); XCTAssertEqual(s.zzOffsetY, 0); XCTAssertEqual(s.zzOpacity, 0.7, accuracy: 1e-9)
    }

    func testHologramFlickersAndPixelBlinkSteps() {
        let h = animator(.idle, style: .hologram).frame(at: 6 * 0.975)
        XCTAssertEqual(h.faceOpacity, 0.82)
        XCTAssertEqual(animator(.idle, style: .minimal).frame(at: 6 * 0.975).faceOpacity, 1)
    }

    func testDisplayLinkNeededOnlyWhileLevelMoves() {
        let a = animator(.speaking, level: 1)
        XCTAssertTrue(a.needsLoop)
        var t = 100.0
        while a.needsLoop && t < 110 { t += 1.0 / 60; _ = a.frame(at: t) }
        XCTAssertFalse(a.needsLoop)
    }
}
