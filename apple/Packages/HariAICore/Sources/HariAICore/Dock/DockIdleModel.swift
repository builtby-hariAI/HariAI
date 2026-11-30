// Built by Hari - MIT License
import Foundation

public struct DockSettings: Equatable, Sendable {
    public var use24Hour = false
    /// A "live" PC feed with no snapshot for this long reads as stale, then offline.
    public var pcStaleAfter: TimeInterval = 15
    public var pcOfflineAfter: TimeInterval = 60
    public var maxPCs = 3
    public init() {}
}

public struct DockPCLine: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var text: String          // "CPU 34% · GPU 72% · RAM 21.4/32 GB"
    public var badge: String?        // "Stale", "Offline", ... nil when live
    public var dimmed: Bool          // true for anything but live: UI shows the last numbers faded
    public var gaming: Bool
}

public struct DockNextItem: Equatable, Sendable {
    public enum Kind: String, Sendable { case timer, reminder }
    public var kind: Kind
    public var title: String
    public var whenText: String      // "4:32" for a timer, "today 3:30 pm" / "overdue" for a reminder
    public var isOverdue: Bool
    public var text: String { "\(title) · \(whenText)" }
}

/// Everything the idle view shows, already formatted. The view only lays it out.
public struct DockIdleSnapshot: Equatable, Sendable {
    public var clock: String
    public var date: String
    public var brain: DockBrain?
    public var brainText: String
    public var macText: String
    public var pcs: [DockPCLine]
    public var nowPlaying: String?
    public var nowPlayingPaused: Bool
    public var next: DockNextItem?
}

public enum DockIdleBuilder {
    public static func effectiveLink(_ pc: DockPCStats, now: Date, settings: DockSettings) -> DockLink {
        guard pc.link == .live else { return pc.link }
        guard let at = pc.receivedAt else { return .live }
        let age = now.timeIntervalSince(at)
        if age >= settings.pcOfflineAfter { return .offline }
        if age >= settings.pcStaleAfter { return .stale }
        return .live
    }

    public static func pcLines(_ pcs: [DockPCStats], now: Date, settings: DockSettings) -> [DockPCLine] {
        pcs.sorted { ($0.name.lowercased(), $0.deviceID) < ($1.name.lowercased(), $1.deviceID) }
            .prefix(settings.maxPCs)
            .map { pc in
                let link = effectiveLink(pc, now: now, settings: settings)
                return DockPCLine(id: pc.deviceID, name: DockFormat.truncated(pc.name.isEmpty ? "PC" : pc.name, max: 16),
                                  text: DockFormat.pcLine(pc), badge: DockFormat.linkBadge(link),
                                  dimmed: link != .live, gaming: pc.gaming ?? false)
            }
    }

    /// Soonest of: running timers, reminders with a due date. Overdue reminders come first. Ringing timers are the alert screen's job.
    public static func nextItem(timers: [DockTimerItem], reminders: [DockReminderItem], now: Date,
                                calendar: Calendar, settings: DockSettings) -> DockNextItem? {
        var best: (when: Date, item: DockNextItem)?
        func consider(_ when: Date, _ item: DockNextItem) { if best == nil || when < best!.when { best = (when, item) } }
        for t in timers where !t.isRinging && t.endsAt > now {
            consider(t.endsAt, DockNextItem(kind: .timer, title: DockFormat.truncated(t.label.isEmpty ? "Timer" : t.label, max: 28),
                                            whenText: DockFormat.countdown(t.endsAt.timeIntervalSince(now)), isOverdue: false))
        }
        for r in reminders where !r.isDone {
            guard let due = r.due else { continue }
            consider(due, DockNextItem(kind: .reminder, title: DockFormat.truncated(r.title, max: 28),
                                       whenText: DockFormat.due(due, now: now, calendar: calendar, use24Hour: settings.use24Hour),
                                       isOverdue: due <= now))
        }
        return best?.item
    }

    public static func ringingCount(_ timers: [DockTimerItem]) -> Int { timers.filter(\.isRinging).count }
}

/// Aggregates the injected providers into a snapshot. Cheap to call every second.
public final class DockIdleModel: @unchecked Sendable {
    public var settings: DockSettings
    private let mac: DockMacStatsProvider?
    private let pcs: DockPCStatsProvider?
    private let playing: DockNowPlayingProvider?
    private let schedule: DockScheduleProvider?
    private let brain: DockBrainProvider?
    private let clock: @Sendable () -> Date
    private let calendar: Calendar

    public init(mac: DockMacStatsProvider? = nil, pcs: DockPCStatsProvider? = nil, nowPlaying: DockNowPlayingProvider? = nil,
                schedule: DockScheduleProvider? = nil, brain: DockBrainProvider? = nil, settings: DockSettings = DockSettings(),
                calendar: Calendar = .current, clock: @escaping @Sendable () -> Date = { Date() }) {
        self.mac = mac; self.pcs = pcs; self.playing = nowPlaying; self.schedule = schedule; self.brain = brain
        self.settings = settings; self.calendar = calendar; self.clock = clock
    }

    public func snapshot() -> DockIdleSnapshot {
        let now = clock()
        let np = playing?.nowPlaying()
        let b = brain?.currentBrain()
        return DockIdleSnapshot(
            clock: DockFormat.clock(now, calendar: calendar, use24Hour: settings.use24Hour),
            date: DockFormat.date(now, calendar: calendar),
            brain: b, brainText: DockFormat.brainBadge(b),
            macText: DockFormat.macLine(mac?.macStats()),
            pcs: DockIdleBuilder.pcLines(pcs?.pcStats() ?? [], now: now, settings: settings),
            nowPlaying: DockFormat.nowPlaying(np),
            nowPlayingPaused: np.map { !$0.isPlaying } ?? false,
            next: DockIdleBuilder.nextItem(timers: schedule?.timers() ?? [], reminders: schedule?.reminders() ?? [],
                                           now: now, calendar: calendar, settings: settings))
    }

    /// Number of ringing timers, for `DockEvent.ringing`.
    public func ringing() -> Int { DockIdleBuilder.ringingCount(schedule?.timers() ?? []) }
}
