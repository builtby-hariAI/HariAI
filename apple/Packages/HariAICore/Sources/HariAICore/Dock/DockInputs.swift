// Built by Hari - MIT License
import Foundation

/// Which brain is answering. Same three kinds as the router's RouteTarget.
public enum DockBrain: String, Equatable, Sendable {
    case cloud, home, local
    public init(_ t: RouteTarget) {
        switch t { case .cloud: self = .cloud; case .home: self = .home; case .local: self = .local }
    }
}

/// Mac's own stats (the app fills this from PCMSensors-style data). nil field = unknown, shown as a dash.
public struct DockMacStats: Equatable, Sendable {
    public var cpuLoad: Int?
    public var cpuTemp: Int?
    public var ramUsedGB: Double?
    public var ramTotalGB: Double?
    public init(cpuLoad: Int? = nil, cpuTemp: Int? = nil, ramUsedGB: Double? = nil, ramTotalGB: Double? = nil) {
        self.cpuLoad = cpuLoad; self.cpuTemp = cpuTemp; self.ramUsedGB = ramUsedGB; self.ramTotalGB = ramTotalGB
    }
}

/// Feed health of one PC, mirroring the stats consumer's link (see the handoff doc for the mapping).
public enum DockLink: Equatable, Sendable { case live, connecting, stale, offline, asleep, unavailable }

public struct DockPCStats: Equatable, Sendable {
    public var deviceID: String
    public var name: String
    public var link: DockLink
    /// When the last snapshot arrived (hub clock). Ages a "live" link into stale/offline if the feed went quiet.
    public var receivedAt: Date?
    public var cpuLoad: Int?
    public var cpuTemp: Int?
    public var gpuLoad: Int?
    public var gpuTemp: Int?
    public var ramUsedGB: Double?
    public var ramTotalGB: Double?
    public var gaming: Bool?
    public init(deviceID: String, name: String, link: DockLink = .connecting, receivedAt: Date? = nil,
                cpuLoad: Int? = nil, cpuTemp: Int? = nil, gpuLoad: Int? = nil, gpuTemp: Int? = nil,
                ramUsedGB: Double? = nil, ramTotalGB: Double? = nil, gaming: Bool? = nil) {
        self.deviceID = deviceID; self.name = name; self.link = link; self.receivedAt = receivedAt
        self.cpuLoad = cpuLoad; self.cpuTemp = cpuTemp; self.gpuLoad = gpuLoad; self.gpuTemp = gpuTemp
        self.ramUsedGB = ramUsedGB; self.ramTotalGB = ramTotalGB; self.gaming = gaming
    }
}

public struct DockNowPlaying: Equatable, Sendable {
    public var title: String
    public var artist: String?
    public var isPlaying: Bool
    public init(title: String, artist: String? = nil, isPlaying: Bool = true) {
        self.title = title; self.artist = artist; self.isPlaying = isPlaying
    }
}

/// A running or ringing timer (HariTimer carries the same fields).
public struct DockTimerItem: Equatable, Sendable {
    public var id: String
    public var label: String
    public var endsAt: Date
    public var isRinging: Bool
    public init(id: String, label: String, endsAt: Date, isRinging: Bool = false) {
        self.id = id; self.label = label; self.endsAt = endsAt; self.isRinging = isRinging
    }
}

public struct DockReminderItem: Equatable, Sendable {
    public var id: String
    public var title: String
    public var due: Date?
    public var isDone: Bool
    public init(id: String, title: String, due: Date?, isDone: Bool = false) {
        self.id = id; self.title = title; self.due = due; self.isDone = isDone
    }
}

/// Injected providers. The Mac app implements these over PCMSensors, the stats consumer, MediaRemote, TimerScheduler
/// and the Reminders store; tests use closures. All are cheap, synchronous reads of already-cached data.
public protocol DockMacStatsProvider: Sendable { func macStats() -> DockMacStats? }
public protocol DockPCStatsProvider: Sendable { func pcStats() -> [DockPCStats] }
public protocol DockNowPlayingProvider: Sendable { func nowPlaying() -> DockNowPlaying? }
public protocol DockScheduleProvider: Sendable {
    func timers() -> [DockTimerItem]
    func reminders() -> [DockReminderItem]
}
public protocol DockBrainProvider: Sendable { func currentBrain() -> DockBrain? }

/// All five providers as closures; handy for tests and for quick wiring.
public struct ClosureDockSource: DockMacStatsProvider, DockPCStatsProvider, DockNowPlayingProvider, DockScheduleProvider, DockBrainProvider {
    public var mac: @Sendable () -> DockMacStats? = { nil }
    public var pcs: @Sendable () -> [DockPCStats] = { [] }
    public var playing: @Sendable () -> DockNowPlaying? = { nil }
    public var timerItems: @Sendable () -> [DockTimerItem] = { [] }
    public var reminderItems: @Sendable () -> [DockReminderItem] = { [] }
    public var brain: @Sendable () -> DockBrain? = { nil }
    public init() {}
    public func macStats() -> DockMacStats? { mac() }
    public func pcStats() -> [DockPCStats] { pcs() }
    public func nowPlaying() -> DockNowPlaying? { playing() }
    public func timers() -> [DockTimerItem] { timerItems() }
    public func reminders() -> [DockReminderItem] { reminderItems() }
    public func currentBrain() -> DockBrain? { brain() }
}
