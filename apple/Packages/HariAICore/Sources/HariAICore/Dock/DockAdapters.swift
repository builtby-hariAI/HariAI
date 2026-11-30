// Built by Hari - MIT License
import Foundation

// Maps the real Voice, Timers, Reminders and StatsFeed types onto the Dock's small input structs
// (the mappings listed in docs/handoff/dock-model.md). Pure, so they are tested on Windows.

extension DockVoice {
    public init(_ phase: VoicePhase) {
        switch phase {
        case .idle: self = .idle
        case .listening: self = .listening
        case .thinking: self = .thinking
        case .speaking: self = .speaking
        }
    }
}

extension DockTimerItem {
    public init(_ t: HariTimer) {
        self.init(id: t.id, label: t.label, endsAt: t.endsAt, isRinging: t.state == .ringing)
    }
}

extension DockReminderItem {
    public init(_ r: ReminderItem, deviceTimeZone: TimeZone = .current) {
        self.init(id: r.id, title: r.text, due: r.due?.date(deviceTimeZone: deviceTimeZone), isDone: r.completed)
    }
}

extension DockLink {
    public init(_ l: StatsLink) {
        switch l {
        case .connecting: self = .connecting
        case .live: self = .live
        case .stale: self = .stale
        case .offline: self = .offline
        case .refused: self = .unavailable
        case .ended(let why): self = why == .sleep ? .asleep : .offline
        }
    }
}

extension DockPCStats {
    /// `name` comes from the paired-device record; the feed itself does not carry one.
    public init(_ d: DeviceStats, name: String) {
        let s = d.latest
        self.init(deviceID: d.deviceID, name: name, link: DockLink(d.link), receivedAt: d.receivedAt,
                  cpuLoad: s?.cpuLoad, cpuTemp: s?.cpuTemp, gpuLoad: s?.gpuLoad, gpuTemp: s?.gpuTemp,
                  ramUsedGB: s?.ramUsedGB, ramTotalGB: s?.ramTotalGB, gaming: s?.gaming)
    }
}
