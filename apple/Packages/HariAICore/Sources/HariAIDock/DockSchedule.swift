// Built by Hari - MIT License
import Foundation

public enum DockAppearance: String, Codable, Sendable { case light, dark }

/// A manual screen choice. It ends at the next schedule boundary (the next time the plan would change on its own).
public struct DockOverride: Codable, Equatable, Sendable {
    public var slot: DockSlot
    public var until: Date
    public init(slot: DockSlot, until: Date) { self.slot = slot; self.until = until }
}

/// What the dock does at one moment.
public struct DockPlan: Equatable, Sendable {
    public var slot: DockSlot            // what is shown (the override if one is active)
    public var scheduledSlot: DockSlot   // what the schedule alone would show
    public var brightness: Double        // 1 full, dimLevel dim, 0 off
    public var appearance: DockAppearance
    public var overridden: Bool
    public var isOff: Bool { brightness <= 0 }
}

/// The day plan as pure functions of a date. Uses the wall clock of `calendar`, so DST days follow the clock on the wall:
/// a time that does not exist (spring forward) is read on the clock after the jump, a repeated one (fall back) is just two passes.
public struct DockScheduleEngine: Sendable {
    public var config: DockScheduleConfig
    public var calendar: Calendar

    public init(config: DockScheduleConfig = DockScheduleConfig(), calendar: Calendar = .current) {
        self.config = config; self.calendar = calendar
    }

    static func inRange(_ m: Int, _ start: Int, _ end: Int) -> Bool {
        if start == end { return false }
        return start < end ? (m >= start && m < end) : (m >= start || m < end)
    }

    private func minuteOfDay(_ d: Date) -> Int {
        let c = calendar.dateComponents([.hour, .minute], from: d)
        return (c.hour ?? 0) * 60 + (c.minute ?? 0)
    }

    public func isWeekend(_ d: Date) -> Bool {
        let w = calendar.component(.weekday, from: d)   // 1 = Sunday, 7 = Saturday in every calendar
        return w == 1 || w == 7
    }

    public func scheduledSlot(at d: Date) -> DockSlot {
        if config.weekendFree && isWeekend(d) { return .free }
        let m = minuteOfDay(d)
        if m < config.homeUntil { return .home }
        if m < config.deskUntil { return .desk }
        return .evening
    }

    public func brightness(at d: Date) -> Double {
        let m = minuteOfDay(d)
        if Self.inRange(m, config.offStart, config.offEnd) { return 0 }
        if Self.inRange(m, config.dimAt, config.offEnd) { return config.dimLevel }
        return 1
    }

    public func appearance(at d: Date) -> DockAppearance {
        Self.inRange(minuteOfDay(d), config.darkStart, config.darkEnd) ? .dark : .light
    }

    /// The text size to draw: far, near or dense. `busy` = typing or talking right now.
    public func effectiveTextSize(_ setting: DockTextSize, at d: Date, busy: Bool) -> DockTextSize {
        guard setting == .automatic else { return setting }
        if busy { return .dense }
        if !isWeekend(d), Self.inRange(minuteOfDay(d), config.autoDenseStart, config.autoDenseEnd) { return .dense }
        return .far
    }

    public func plan(at d: Date, override: DockOverride? = nil) -> DockPlan {
        let sched = scheduledSlot(at: d)
        var slot = sched, over = false
        if let o = override, d < o.until { slot = o.slot; over = true }
        return DockPlan(slot: slot, scheduledSlot: sched, brightness: brightness(at: d),
                        appearance: appearance(at: d), overridden: over)
    }

    private func sameScheduled(_ a: Date, _ b: Date) -> Bool {
        scheduledSlot(at: a) == scheduledSlot(at: b) && brightness(at: a) == brightness(at: b) && appearance(at: a) == appearance(at: b)
    }

    /// The first moment after `d` when the schedule changes the slot, brightness or theme.
    public func nextBoundary(after d: Date) -> Date {
        let minutes = Set([config.homeUntil, config.deskUntil, config.dimAt, config.offStart, config.offEnd,
                           config.darkStart, config.darkEnd, 0]).sorted()
        let day0 = calendar.startOfDay(for: d)
        for offset in 0...9 {
            guard let day = calendar.date(byAdding: .day, value: offset, to: day0) else { continue }
            for m in minutes {
                guard let t = calendar.date(bySettingHour: m / 60, minute: m % 60, second: 0, of: day, matchingPolicy: .nextTime),
                      t > d else { continue }
                if !sameScheduled(t, t.addingTimeInterval(-1)) { return t }
            }
        }
        return d.addingTimeInterval(24 * 3600)
    }

    /// A manual screen that lasts until the next schedule boundary.
    public func makeOverride(_ slot: DockSlot, now: Date) -> DockOverride {
        DockOverride(slot: slot, until: nextBoundary(after: now))
    }
}
