// Built by Hari - MIT License
import Foundation

/// Everything the drawing code needs for one frame, in the 240 x 180 space (SWIFT-PORT.md).
public struct FaceFrame: Equatable, Sendable {
    public var style: FaceStyle
    public var brain: FaceBrain
    /// Eye pair scale about (120, 76) (listening 1.07).
    public var eyeScale = 1.0
    public var eyeOpacity = 1.0
    /// Eye pair offset: drift, or the thinking offset (-7, -5).
    public var eyeOffset = (x: 0.0, y: 0.0)
    /// scaleY of each eye about its own centre (blink, or 0.1 asleep).
    public var lidScaleY = 1.0
    public var ringOpacity = 0.0
    public var ringScale = 1.0
    public var waveOpacity = 0.0
    /// scaleY of the whole waveform group about its centre.
    public var waveScaleY = 0.2
    public var barScaleY = [Double](repeating: 0.6, count: FaceSpec.bars)
    public var dotsOpacity = 0.0
    public var dotOpacity = [1.0, 1.0, 1.0]
    public var zzOpacity = 0.0
    public var zzOffsetY = 0.0
    /// Whole-face opacity (hologram flicker).
    public var faceOpacity = 1.0

    public static func == (a: FaceFrame, b: FaceFrame) -> Bool {
        a.style == b.style && a.brain == b.brain && a.eyeScale == b.eyeScale && a.eyeOpacity == b.eyeOpacity && a.eyeOffset == b.eyeOffset
            && a.lidScaleY == b.lidScaleY && a.ringOpacity == b.ringOpacity && a.ringScale == b.ringScale && a.waveOpacity == b.waveOpacity
            && a.waveScaleY == b.waveScaleY && a.barScaleY == b.barScaleY && a.dotsOpacity == b.dotsOpacity && a.dotOpacity == b.dotOpacity
            && a.zzOpacity == b.zzOpacity && a.zzOffsetY == b.zzOffsetY && a.faceOpacity == b.faceOpacity
    }
}

/// Drives a FaceModel over time: the level envelope plus the CSS transitions between states
/// (opacity fades 0.25 s, eye scale/opacity 0.3 s, drift/offset 0.5 s). Reference type so a SwiftUI
/// TimelineView can advance it each frame. Not thread-safe; use from the main actor.
public final class FaceAnimator {
    struct Channel {
        var from = 0.0, to = 0.0, start = 0.0, duration = 0.25
        func value(_ t: Double, animated: Bool) -> Double {
            if !animated || duration <= 0 { return to }
            let p = (t - start) / duration
            return p >= 1 ? to : from + (to - from) * FaceEase.ease(max(0, p))
        }
        mutating func retarget(_ target: Double, at t: Double, duration d: Double, animated: Bool) {
            if target == to { return }
            from = value(t, animated: animated); to = target; start = t; duration = d
        }
    }

    public private(set) var model: FaceModel
    private var lastTime: Double?
    private var eyeScale = Channel(from: 1, to: 1, duration: 0.3), eyeOpacity = Channel(from: 1, to: 1, duration: 0.3)
    private var driftWeight = Channel(from: 1, to: 1, duration: 0.5)
    private var thinkX = Channel(from: 0, to: 0, duration: 0.5), thinkY = Channel(from: 0, to: 0, duration: 0.5)
    private var sleepMix = Channel(from: 0, to: 0, duration: 0.25)
    private var ringPresence = Channel(from: 0, to: 0, duration: 0.25), wavePresence = Channel(from: 0, to: 0, duration: 0.25)
    private var dotsPresence = Channel(from: 0, to: 0, duration: 0.25), zzPresence = Channel(from: 0, to: 0, duration: 0.25)
    private var reduce = false

    public init(model: FaceModel = FaceModel()) {
        self.model = model
        retarget(at: 0, animated: false)
    }

    /// True while the level envelope is still moving (the view may pause its display link when this is false
    /// and the face has no looping animation, i.e. reduce motion or sleep).
    public var needsLoop: Bool { model.needsLoop }

    private func retarget(at t: Double, animated: Bool) {
        let s = model.state
        eyeScale.retarget(s == .listening ? 1.07 : 1, at: t, duration: 0.3, animated: animated)
        eyeOpacity.retarget(s == .sleep ? 0.55 : 1, at: t, duration: 0.3, animated: animated)
        driftWeight.retarget(s == .idle || s == .listening || s == .speaking ? 1 : 0, at: t, duration: 0.5, animated: animated)
        let think = s == .thinking && !reduce
        thinkX.retarget(think ? -7 : 0, at: t, duration: 0.5, animated: animated)
        thinkY.retarget(think ? -5 : 0, at: t, duration: 0.5, animated: animated)
        sleepMix.retarget(s == .sleep ? 1 : 0, at: t, duration: 0.25, animated: animated)
        ringPresence.retarget(s == .speaking ? 1 : 0, at: t, duration: 0.25, animated: animated)
        wavePresence.retarget(s == .listening ? 1 : 0, at: t, duration: 0.25, animated: animated)
        dotsPresence.retarget(s == .thinking ? 1 : 0, at: t, duration: 0.25, animated: animated)
        zzPresence.retarget(s == .sleep ? 1 : 0, at: t, duration: 0.25, animated: animated)
    }

    /// Apply new inputs at time `t` (seconds, any monotonic clock). Returns true if the model changed.
    @discardableResult
    public func update(state: FaceState, style: FaceStyle, brain: FaceBrain, level: Double, reduceMotion: Bool, at t: Double) -> Bool {
        reduce = reduceMotion
        let changed = model.set(state: state, style: style, brain: brain, level: level)
        retarget(at: t, animated: !reduceMotion)
        return changed
    }

    /// Advance the envelope to time `t` and return the frame to draw.
    public func frame(at t: Double) -> FaceFrame {
        let dt = lastTime.map { min(max(0, t - $0), 0.1) } ?? 1.0 / 60
        lastTime = t
        model.tick(dt)
        let anim = !reduce
        let shown = model.shown
        var f = FaceFrame(style: model.style, brain: model.brain)
        f.eyeScale = eyeScale.value(t, animated: anim)
        f.eyeOpacity = eyeOpacity.value(t, animated: anim)
        let mix = sleepMix.value(t, animated: anim)
        let blink = anim ? FaceMotion.blink(t, pixel: model.style == .pixel) : 1
        f.lidScaleY = FaceMotion.lerp(blink, 0.1, mix)
        let d = anim ? FaceMotion.drift(t) : (x: 0.0, y: 0.0)
        let w = driftWeight.value(t, animated: anim)
        f.eyeOffset = (d.x * w + thinkX.value(t, animated: anim), d.y * w + thinkY.value(t, animated: anim))
        // ring (speaking) and waveform (listening) follow the level directly, with no easing in reduce motion
        f.ringOpacity = ringPresence.value(t, animated: anim) * (0.18 + 0.62 * shown)
        f.ringScale = 1 + 0.14 * shown
        f.waveOpacity = wavePresence.value(t, animated: anim)
        f.waveScaleY = 0.2 + 0.8 * shown
        f.barScaleY = (0..<FaceSpec.bars).map { anim ? FaceMotion.bar($0, t) : 0.6 }
        f.dotsOpacity = dotsPresence.value(t, animated: anim)
        f.dotOpacity = (0..<3).map { anim ? FaceMotion.dot($0, t) : 1 }
        let z = anim ? FaceMotion.zz(t) : (dy: 0.0, opacity: 0.7)
        f.zzOpacity = zzPresence.value(t, animated: anim) * z.opacity
        f.zzOffsetY = z.dy
        f.faceOpacity = anim && model.style == .hologram ? FaceMotion.flicker(t) : 1
        return f
    }
}
