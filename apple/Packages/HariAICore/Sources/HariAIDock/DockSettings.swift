// Built by Hari - MIT License
import Foundation
import HariAICore

// Name note: HariAICore already has `DockSettings` (idle-row display options: 24 hour, PC stale times). This file holds the
// dock's full user options, so it is `DockUserSettings` to avoid a clash. Merge the old one in later if wanted.

/// What the dock screen shows. The four slots of the day plan.
/// `monitor` is never chosen by the schedule: only a manual override (iPad `dock/screen`, hotkey) or the PC-started-gaming auto-switch shows it.
public enum DockSlot: String, Codable, CaseIterable, Sendable { case home, desk, evening, free, monitor }
public enum DockTransition: String, Codable, CaseIterable, Sendable { case fade, slide }
/// `automatic`: dense while typing or talking, big (far) when idle; on workdays between `autoDenseStart` and `autoDenseEnd` always dense.
public enum DockTextSize: String, Codable, CaseIterable, Sendable { case automatic, far, near, dense }
public enum DockVoiceOutput: String, Codable, CaseIterable, Sendable { case macBuiltIn }   // AppleSpeechSynthesizer
public enum DockTalkKey: String, Codable, CaseIterable, Sendable { case rightOption }       // DockInputController default, hold to talk
public enum DockMicrophone: String, Codable, CaseIterable, Sendable { case none, available }

// HomeHubOptions (HomeHubModel.swift), MonitorOptions (MonitorModel.swift) and DeskOptions (TradingDeskModel.swift) are the one
// source of truth for each screen's options; DockUserSettings below holds them. Each decodes tolerantly (bad key = its default).

/// The day plan. All times are minutes after local midnight.
public struct DockScheduleConfig: Codable, Equatable, Sendable {
    /// Weekdays: home until this minute, then desk until `deskUntil`, then evening for the rest of the day.
    public var homeUntil = 9 * 60 + 30
    public var deskUntil = 16 * 60
    /// Weekends show `free` all day (when on). Dim, off and dark still apply.
    public var weekendFree = true
    public var dimAt = 23 * 60
    public var dimLevel = 0.3
    /// Screen off from `offStart` to `offEnd` (may wrap midnight; equal means never).
    public var offStart = 2 * 60
    public var offEnd = 7 * 60
    public var darkStart = 19 * 60
    public var darkEnd = 7 * 60
    /// Workdays: automatic text size is dense from here to `autoDenseEnd` (the desk hours, 8:00 to 16:00).
    public var autoDenseStart = 8 * 60
    public var autoDenseEnd = 16 * 60

    public init() {}
    /// The state machine's night window (dim start to off end) so `DockScreen.night` and the day plan agree.
    public var nightSchedule: NightSchedule { NightSchedule(enabled: true, startMinute: dimAt, endMinute: offEnd) }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        func m(_ k: Keys, _ def: Int) -> Int { Self.clampMinute((try? c.decodeIfPresent(Int.self, forKey: k)) ?? def) }
        homeUntil = m(.homeUntil, homeUntil); deskUntil = m(.deskUntil, deskUntil)
        weekendFree = (try? c.decodeIfPresent(Bool.self, forKey: .weekendFree)) ?? weekendFree
        dimAt = m(.dimAt, dimAt)
        let lvl = (try? c.decodeIfPresent(Double.self, forKey: .dimLevel)) ?? dimLevel
        dimLevel = lvl.isFinite ? min(1, max(0, lvl)) : dimLevel
        offStart = m(.offStart, offStart); offEnd = m(.offEnd, offEnd)
        darkStart = m(.darkStart, darkStart); darkEnd = m(.darkEnd, darkEnd)
        autoDenseStart = m(.autoDenseStart, autoDenseStart); autoDenseEnd = m(.autoDenseEnd, autoDenseEnd)
    }
    private enum Keys: String, CodingKey { case homeUntil, deskUntil, weekendFree, dimAt, dimLevel, offStart, offEnd, darkStart, darkEnd, autoDenseStart, autoDenseEnd }
    static func clampMinute(_ v: Int) -> Int { min(1439, max(0, v)) }
}

/// Every dock option in one versioned, atomically saved file.
public struct DockUserSettings: Codable, Equatable, Sendable {
    public static let currentVersion = 1

    public var version = DockUserSettings.currentVersion
    public var schedule = DockScheduleConfig()
    public var transition = DockTransition.fade
    public var burnInShift = true
    public var textSize = DockTextSize.automatic
    public var voiceOutput = DockVoiceOutput.macBuiltIn
    public var talkKey = DockTalkKey.rightOption
    /// No microphone yet (a USB mic comes later). The dock shows "No microphone" and the talk key shows that state.
    public var microphone = DockMicrophone.none
    public var homeHub = HomeHubOptions()      // HomeHubModel.swift
    public var monitor = MonitorOptions()      // MonitorModel.swift
    public var desk = DeskOptions()            // TradingDeskModel.swift

    public init() {}

    /// Tolerant: a missing or bad key falls back to its default, so an old or hand-edited file never loses the rest.
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        version = (try? c.decodeIfPresent(Int.self, forKey: .version)) ?? Self.currentVersion
        schedule = (try? c.decodeIfPresent(DockScheduleConfig.self, forKey: .schedule)) ?? schedule
        transition = (try? c.decodeIfPresent(DockTransition.self, forKey: .transition)) ?? transition
        burnInShift = (try? c.decodeIfPresent(Bool.self, forKey: .burnInShift)) ?? burnInShift
        textSize = (try? c.decodeIfPresent(DockTextSize.self, forKey: .textSize)) ?? textSize
        voiceOutput = (try? c.decodeIfPresent(DockVoiceOutput.self, forKey: .voiceOutput)) ?? voiceOutput
        talkKey = (try? c.decodeIfPresent(DockTalkKey.self, forKey: .talkKey)) ?? talkKey
        microphone = (try? c.decodeIfPresent(DockMicrophone.self, forKey: .microphone)) ?? microphone
        homeHub = (try? c.decodeIfPresent(HomeHubOptions.self, forKey: .homeHub)) ?? homeHub
        monitor = (try? c.decodeIfPresent(MonitorOptions.self, forKey: .monitor)) ?? monitor
        desk = (try? c.decodeIfPresent(DeskOptions.self, forKey: .desk)) ?? desk
    }
    private enum Keys: String, CodingKey { case version, schedule, transition, burnInShift, textSize, voiceOutput, talkKey, microphone, homeHub, monitor, desk }
}

public enum DockSettingsError: Error, Equatable { case newerVersion(Int), unreadable }

/// Loads, migrates and saves `DockUserSettings`. Save writes a temp file and swaps it in, so a crash never leaves half a file.
public enum DockSettingsStore {
    /// Missing file: defaults. A file from a newer app: throws `newerVersion` (the caller keeps defaults and must not overwrite it).
    public static func load(from url: URL) throws -> DockUserSettings {
        guard let data = try? Data(contentsOf: url) else { return DockUserSettings() }
        return try decode(data)
    }

    public static func decode(_ data: Data) throws -> DockUserSettings {
        guard let json = try? JSONValue.parse(data), json.object != nil else { throw DockSettingsError.unreadable }
        let v = Int(json["version"]?.number ?? 0)
        if v > DockUserSettings.currentVersion { throw DockSettingsError.newerVersion(v) }
        let migrated = try migrate(json, from: v)
        var s = try migrated.decode(DockUserSettings.self)
        s.version = DockUserSettings.currentVersion
        return s
    }

    /// v0 was a flat file: `nightStartHour`, `nightEndHour`, `darkMode` (Bool, true = always dark is not kept), `burnIn`, `bigText`.
    static func migrate(_ json: JSONValue, from v: Int) throws -> JSONValue {
        guard v < 1, var o = json.object else { return json }
        var sched: [String: JSONValue] = [:]
        if let h = o["nightStartHour"]?.number { sched["dimAt"] = .number(h * 60) }
        if let h = o["nightEndHour"]?.number { sched["offEnd"] = .number(h * 60); sched["darkEnd"] = .number(h * 60) }
        if !sched.isEmpty { o["schedule"] = .object(sched) }
        if let b = o["burnIn"]?.bool { o["burnInShift"] = .bool(b) }
        if let big = o["bigText"]?.bool { o["textSize"] = .string(big ? "near" : "far") }   // v0 only knew far/near
        for k in ["nightStartHour", "nightEndHour", "darkMode", "burnIn", "bigText"] { o[k] = nil }
        o["version"] = .number(1)
        return .object(o)
    }

    public static func encode(_ s: DockUserSettings) throws -> Data {
        let e = JSONEncoder(); e.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try e.encode(s)
    }

    public static func save(_ s: DockUserSettings, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try encode(s).write(to: url, options: .atomic)
    }
}

/// What the talk key shows. With no microphone it shows `noMicrophone` instead of trying to listen and failing.
public enum DockTalkKeyStatus: String, Sendable { case ready, noMicrophone = "No microphone" }

public extension DockUserSettings {
    var talkKeyStatus: DockTalkKeyStatus { microphone == .available ? .ready : .noMicrophone }
    /// Whether a hotkey or face press may open the microphone. The app checks this before forwarding input to the voice session.
    var talkEnabled: Bool { microphone == .available }
}
