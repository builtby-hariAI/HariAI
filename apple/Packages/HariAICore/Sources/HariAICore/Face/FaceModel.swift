// Built by Hari - MIT License
import Foundation

// Portable state model for the HariAI face (hari-app-kit packages/face: face-core.js + SWIFT-PORT.md).
// No SwiftUI here, so it is tested on Windows; FaceView.swift draws it.

public enum FaceState: String, CaseIterable, Sendable { case idle, listening, thinking, speaking, sleep }
public enum FaceStyle: String, CaseIterable, Sendable { case minimal, metallic, pixel, hologram }
public enum FaceBrain: String, CaseIterable, Sendable { case cloud, local, home }

extension FaceState {
    /// Trim + lowercase; Primus `night` is `sleep`. nil for anything else (caller keeps the previous value).
    public static func parse(_ v: String?) -> FaceState? {
        let s = (v ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return s == "night" ? .sleep : FaceState(rawValue: s)
    }
    /// Only these states show level-driven visuals (ring + waveform).
    public var levelDriven: Bool { self == .listening || self == .speaking }
}
extension FaceStyle {
    public static func parse(_ v: String?) -> FaceStyle? { FaceStyle(rawValue: (v ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) }
}
extension FaceBrain {
    public static func parse(_ v: String?) -> FaceBrain? { FaceBrain(rawValue: (v ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) }
}

public enum FaceLevel {
    /// Clamp to 0...1; NaN and infinities become 0.
    public static func normalize(_ v: Double) -> Double { v.isFinite ? min(1, max(0, v)) : 0 }
    /// Parse a loose string ("0.5", "loud") the way the web component does.
    public static func normalize(_ v: String?) -> Double { normalize(Double((v ?? "").trimmingCharacters(in: .whitespaces)) ?? 0) }

    public static let attack = 0.06, release = 0.22, epsilon = 0.002

    /// One envelope step: `shown += (target - shown) * (1 - exp(-dt / tau))`, snapping when within epsilon.
    public static func smooth(current: Double, target: Double, dt: Double) -> Double {
        let tau = target > current ? attack : release
        let k = 1 - exp(-max(0, dt) / tau)
        let next = current + (target - current) * k
        return abs(next - target) < epsilon ? target : next
    }
}

/// Validated state holder. Invalid enum values are ignored (the old value stays); level is clamped.
public struct FaceModel: Equatable, Sendable {
    public private(set) var state: FaceState
    public private(set) var style: FaceStyle
    public private(set) var brain: FaceBrain
    public private(set) var level: Double
    /// Smoothed level actually drawn.
    public private(set) var shown: Double

    public init(state: FaceState = .idle, style: FaceStyle = .minimal, brain: FaceBrain = .local, level: Double = 0) {
        self.state = state; self.style = style; self.brain = brain
        self.level = FaceLevel.normalize(level); self.shown = self.level
    }

    /// Apply a patch; returns true if anything changed. nil leaves a field alone.
    @discardableResult
    public mutating func set(state: FaceState? = nil, style: FaceStyle? = nil, brain: FaceBrain? = nil, level: Double? = nil) -> Bool {
        let before = self
        if let s = state { self.state = s }
        if let s = style { self.style = s }
        if let b = brain { self.brain = b }
        if let l = level { self.level = FaceLevel.normalize(l) }
        return before != self
    }

    /// String-keyed patch for hosts that pass raw values: unknown enum strings are ignored.
    @discardableResult
    public mutating func set(stateString: String? = nil, styleString: String? = nil, brainString: String? = nil, levelString: String? = nil) -> Bool {
        set(state: stateString.flatMap(FaceState.parse), style: styleString.flatMap(FaceStyle.parse), brain: brainString.flatMap(FaceBrain.parse),
            level: levelString.map { FaceLevel.normalize($0) })
    }

    public var target: Double { state.levelDriven ? level : 0 }
    /// The display link is needed only while the drawn level has not caught up.
    public var needsLoop: Bool { shown != target }

    /// Advance the drawn level by dt seconds.
    @discardableResult
    public mutating func tick(_ dt: Double) -> Double {
        shown = FaceLevel.smooth(current: shown, target: target, dt: dt)
        return shown
    }
}
