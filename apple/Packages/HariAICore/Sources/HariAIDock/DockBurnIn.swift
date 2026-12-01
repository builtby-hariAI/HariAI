// Built by Hari - MIT License
import Foundation
import HariAICore

public struct DockOffset: Equatable, Sendable {
    public var x: Double, y: Double
    public static let zero = DockOffset(x: 0, y: 0)
    public init(x: Double, y: Double) { self.x = x; self.y = y }
}

/// Burn-in avoidance (the panel is treated as OLED): the whole idle or night layout creeps around a 3x3 orbit,
/// one step every 5 minutes, at most 6 pt from centre. Neighbouring steps are one cell apart (no jumps).
public enum DockOrbit {
    public static let stepSeconds: TimeInterval = 300
    public static let amplitude = 6.0
    /// Serpentine through the 3x3 grid, so every step moves one cell.
    static let cells: [(Int, Int)] = [(-1, -1), (0, -1), (1, -1), (1, 0), (0, 0), (-1, 0), (-1, 1), (0, 1), (1, 1)]
    public static var stepCount: Int { cells.count }

    public static func step(elapsed: TimeInterval) -> Int {
        guard elapsed.isFinite, elapsed >= 0 else { return 0 }
        return Int(min(elapsed / stepSeconds, 1e9)) % cells.count
    }

    /// `elapsed`: seconds on any steady clock (the app passes seconds since the reference date, so a restart does not always begin centred).
    public static func offset(elapsed: TimeInterval) -> DockOffset {
        let c = cells[step(elapsed: elapsed)]
        return DockOffset(x: Double(c.0) * amplitude, y: Double(c.1) * amplitude)
    }
}

public enum DockAmbient {
    public static let dimAfter: TimeInterval = 30 * 60
    public static let dimmedOpacity = 0.5
    /// Grid and haze fade to half after 30 minutes with nothing going on, so no bright static pattern stays all day.
    public static func opacity(idleFor: TimeInterval) -> Double { idleFor >= dimAfter ? dimmedOpacity : 1 }
}

/// The clock colon blinks once a second on the idle screen only. Never at night or while talking.
public enum DockClockText {
    public static func colonVisible(screen: DockScreen, now: Date) -> Bool {
        guard screen == .idle else { return true }
        return Int(floor(now.timeIntervalSince1970)) % 2 == 0
    }
    /// A hidden colon becomes a space (same cell, so the digits do not move when the view uses tabular figures).
    public static func render(_ clock: String, colonVisible: Bool) -> String {
        colonVisible ? clock : clock.replacingOccurrences(of: ":", with: " ")
    }
}

/// How long the idle screen has been showing. Resets whenever anything else is on screen.
public struct DockIdleClock: Equatable, Sendable {
    private var since: Date?
    public init() {}
    public mutating func update(screen: DockScreen, now: Date) {
        if screen == .idle { if since == nil { since = now } } else { since = nil }
    }
    public func idleFor(_ now: Date) -> TimeInterval { since.map { max(0, now.timeIntervalSince($0)) } ?? 0 }
}

/// What the window does with the output of the state machine, in plain numbers.
public struct DockDisplayPlan: Equatable, Sendable {
    public var brightness: Double
    /// Opacity of the soft grid and haze (1, or 0.5 after 30 idle minutes, 0 at night).
    public var ambientOpacity: Double
    public var showGrid: Bool
    public var showHaze: Bool
    /// The app may sleep the display. The Mac itself never sleeps.
    public var displayAsleep: Bool
    public var keepMacAwake: Bool
    public var orbit: DockOffset

    public static func make(output: DockOutput, idleFor: TimeInterval, elapsed: TimeInterval) -> DockDisplayPlan {
        let night = output.screen == .night
        let ambient = night ? 0 : DockAmbient.opacity(idleFor: idleFor)
        let orbits = output.screen == .idle || night
        return DockDisplayPlan(brightness: output.brightness, ambientOpacity: ambient, showGrid: !night, showHaze: !night,
                               displayAsleep: output.displayAsleep, keepMacAwake: true,
                               orbit: orbits ? DockOrbit.offset(elapsed: elapsed) : .zero)
    }
}
