// Built by Hari - MIT License
import Foundation

/// How often the face should redraw. Pure value logic so it is tested on Windows; HariFace only reads it.
public enum FacePace: Equatable, Sendable {
    /// Stop the display link completely (0 fps).
    case paused
    /// Minimum seconds between frames.
    case interval(Double)

    public var isPaused: Bool { self == .paused }
    /// Frames per second, 0 when paused.
    public var fps: Double { if case .interval(let s) = self { return 1 / s }; return 0 }
}

/// Decides the face frame rate from what is on screen. Tuning lives in the constants below.
public struct FacePacer: Equatable, Sendable {
    public static let activeInterval = 1.0 / 30      // listening, speaking, thinking, level or a transition still moving
    public static let calmInterval = 1.0 / 10        // idle breathing and sleep zz
    /// Channels fade for at most 0.5 s and the level envelope needs about 1.3 s to snap; keep 30 fps that long.
    public static let settleSeconds = 1.6

    public var state: FaceState
    /// The view is on screen at all (iOS scenePhase is active, the app is not in the background).
    public var visible: Bool
    /// macOS: no window of the app is visible (NSWindow occlusionState lacks .visible).
    public var occluded: Bool
    /// Dock night mode (the face is not shown) or display asleep.
    public var night: Bool
    public var reduceMotion: Bool
    /// The drawn level has not caught up with its target yet (FaceAnimator.needsLoop).
    public var levelMoving: Bool
    /// Seconds since the state, style, brain or level last changed.
    public var secondsSinceChange: Double

    public init(state: FaceState = .idle, visible: Bool = true, occluded: Bool = false, night: Bool = false,
                reduceMotion: Bool = false, levelMoving: Bool = false, secondsSinceChange: Double = .infinity) {
        self.state = state; self.visible = visible; self.occluded = occluded; self.night = night
        self.reduceMotion = reduceMotion; self.levelMoving = levelMoving; self.secondsSinceChange = secondsSinceChange
    }

    public var pace: FacePace {
        if !visible || occluded || night { return .paused }
        let settling = levelMoving || secondsSinceChange < Self.settleSeconds
        if reduceMotion {
            // Nothing loops with reduce motion: draw only while a fade or the level is still moving.
            return settling ? .interval(Self.activeInterval) : .paused
        }
        if settling { return .interval(Self.activeInterval) }
        switch state {
        case .listening, .speaking, .thinking: return .interval(Self.activeInterval)
        case .idle, .sleep: return .interval(Self.calmInterval)
        }
    }
}

