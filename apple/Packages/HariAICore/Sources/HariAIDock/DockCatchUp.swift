// Built by Hari - MIT License
import Foundation

// WHEN TO RUN THE BRIEFING. At 07:00 local on weekdays; if that run was missed (the Mac slept) it runs ONCE on the next
// wake or launch, any time that day, as a "Catch-up". At most once per day, tracked through a store.

public protocol BriefingRunStore: AnyObject {
    func lastRunDay() -> String?                 // "yyyy-MM-dd" in the user's local calendar
    func recordRun(day: String)
}

public final class InMemoryBriefingRunStore: BriefingRunStore, @unchecked Sendable {
    private let lock = NSLock()
    private var day: String?
    public init(lastRunDay: String? = nil) { day = lastRunDay }
    public func lastRunDay() -> String? { lock.lock(); defer { lock.unlock() }; return day }
    public func recordRun(day: String) { lock.lock(); self.day = day; lock.unlock() }
}

public enum BriefingSkipReason: Equatable, Sendable { case weekend, alreadyRanToday, beforeRunTime }

public enum BriefingDecision: Equatable, Sendable {
    case run(BriefingKind)
    case skip(BriefingSkipReason)
}

public struct BriefingScheduler: Sendable {
    public var calendar: Calendar
    public var hour = 7, minute = 0
    public var graceMinutes = 15                 // inside this window after 07:00 counts as on time
    public var skipWeekends = true
    public init(calendar: Calendar = .current) { self.calendar = calendar }

    public func dayKey(_ d: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        func p(_ n: Int, _ w: Int) -> String { let s = String(n); return String(repeating: "0", count: max(0, w - s.count)) + s }
        return "\(p(c.year ?? 0, 4))-\(p(c.month ?? 0, 2))-\(p(c.day ?? 0, 2))"
    }

    public func runTime(on d: Date) -> Date {
        calendar.date(bySettingHour: hour, minute: minute, second: 0, of: d) ?? d
    }

    private func isWeekend(_ d: Date) -> Bool { let w = calendar.component(.weekday, from: d); return w == 1 || w == 7 }

    /// Pure decision, records nothing.
    public func decide(now: Date, store: BriefingRunStore) -> BriefingDecision {
        if skipWeekends && isWeekend(now) { return .skip(.weekend) }
        if store.lastRunDay() == dayKey(now) { return .skip(.alreadyRanToday) }
        let at = runTime(on: now)
        if now < at { return .skip(.beforeRunTime) }
        return .run(now < at.addingTimeInterval(Double(graceMinutes) * 60) ? .morning : .catchUp)
    }

    /// Decide and, when it says run, record today as done so a second call the same day skips.
    public func claim(now: Date, store: BriefingRunStore) -> BriefingDecision {
        let d = decide(now: now, store: store)
        if case .run = d { store.recordRun(day: dayKey(now)) }
        return d
    }

    /// The next 07:00 local weekday strictly after `date` (for arming a timer).
    public func nextRun(after date: Date) -> Date? {
        var from = date
        for _ in 0..<10 {
            guard let n = calendar.nextDate(after: from, matching: DateComponents(hour: hour, minute: minute, second: 0),
                                            matchingPolicy: .nextTime) else { return nil }
            if !(skipWeekends && isWeekend(n)) { return n }
            from = n
        }
        return nil
    }
}
