// Built by Hari - MIT License
import Foundation

/// What the dock screen shows. `alert` is a ringing timer or alarm; it beats everything, night included.
public enum DockScreen: String, Equatable, Sendable, CaseIterable { case idle, listening, thinking, speaking, night, alert }

/// Mirror of the voice session's phase (idle/listening/thinking/speaking) so the dock does not depend on the Voice files.
public enum DockVoice: String, Equatable, Sendable { case idle, listening, thinking, speaking }

public enum DockEvent: Equatable, Sendable {
    case voice(DockVoice)
    /// The brain is working on a typed or spoken ask (true) or finished / failed (false).
    case brainBusy(Bool)
    /// How many timers or alarms are ringing right now.
    case ringing(Int)
    /// Touch, hotkey or push-to-talk key: wakes the display at night.
    case userTouch
    case setSchedule(NightSchedule)
    /// Time passed (call about once a second, or when the clock minute changes).
    case tick
}

/// Night hours on the wall clock; wraps midnight. Default 11 pm to 7 am.
public struct NightSchedule: Equatable, Codable, Sendable {
    public var enabled: Bool
    public var startMinute: Int   // minutes after midnight, 0..<1440
    public var endMinute: Int

    public init(enabled: Bool = true, startHour: Int = 23, endHour: Int = 7) {
        self.init(enabled: enabled, startMinute: startHour * 60, endMinute: endHour * 60)
    }
    public init(enabled: Bool, startMinute: Int, endMinute: Int) {
        self.enabled = enabled
        self.startMinute = ((startMinute % 1440) + 1440) % 1440
        self.endMinute = ((endMinute % 1440) + 1440) % 1440
    }
    public static let standard = NightSchedule()

    public func isNight(_ date: Date, calendar: Calendar = .current) -> Bool {
        guard enabled, startMinute != endMinute else { return false }
        let c = calendar.dateComponents([.hour, .minute], from: date)
        let m = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        return startMinute < endMinute ? (m >= startMinute && m < endMinute) : (m >= startMinute || m < endMinute)
    }
}

/// What the window should do right now.
public struct DockOutput: Equatable, Sendable {
    public var screen: DockScreen
    /// 1 = normal. Night shows the clock at `dimBrightness`.
    public var brightness: Double
    /// True once the night clock has been dimmed for `sleepAfterDim`: the app may let the display sleep.
    /// The Mac itself never sleeps (that assertion is the app's, not the dock model's).
    public var displayAsleep: Bool
    public init(screen: DockScreen, brightness: Double, displayAsleep: Bool) {
        self.screen = screen; self.brightness = brightness; self.displayAsleep = displayAsleep
    }
}

/// Pure state machine. Feed it events with the current time; it never reads the clock itself.
public struct DockStateMachine: Sendable {
    public private(set) var schedule: NightSchedule
    public private(set) var screen: DockScreen = .idle
    public var wakeHold: TimeInterval = 20          // how long a night wake lasts after the last activity
    public var sleepAfterDim: TimeInterval = 600    // dimmed clock first, display sleep after this
    public var dimBrightness: Double = 0.15

    private var voice: DockVoice = .idle
    private var brainBusy = false
    private var ringing = 0
    private var wakeUntil: Date?
    private var nightSince: Date?
    private let calendar: Calendar

    public init(schedule: NightSchedule = .standard, calendar: Calendar = .current) {
        self.schedule = schedule; self.calendar = calendar
    }

    private var active: Bool { voice != .idle || brainBusy || ringing > 0 }

    @discardableResult
    public mutating func handle(_ event: DockEvent, now: Date) -> DockOutput {
        let wasActive = active
        var touched = false
        switch event {
        case .voice(let v): voice = v
        case .brainBusy(let b): brainBusy = b
        case .ringing(let n): ringing = max(0, n)
        case .userTouch: touched = true
        case .setSchedule(let s): schedule = s
        case .tick: break
        }
        if wasActive || active || touched { wakeUntil = now.addingTimeInterval(wakeHold) }
        let before = screen
        screen = compute(now)
        if screen == .night { if before != .night { nightSince = now } } else { nightSince = nil }
        return output(now: now)
    }

    public func output(now: Date) -> DockOutput {
        guard screen == .night else { return DockOutput(screen: screen, brightness: 1, displayAsleep: false) }
        let asleep = nightSince.map { now.timeIntervalSince($0) >= sleepAfterDim } ?? false
        return DockOutput(screen: .night, brightness: asleep ? 0 : dimBrightness, displayAsleep: asleep)
    }

    private func compute(_ now: Date) -> DockScreen {
        if ringing > 0 { return .alert }
        let awake = active || (wakeUntil.map { now < $0 } ?? false)
        if schedule.isNight(now, calendar: calendar) && !awake { return .night }
        switch voice {
        case .listening: return .listening
        case .speaking: return .speaking
        case .thinking: return .thinking
        case .idle: return brainBusy ? .thinking : .idle
        }
    }
}
