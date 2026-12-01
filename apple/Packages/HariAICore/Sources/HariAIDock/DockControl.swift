// Built by Hari - MIT License
import Foundation
import HariAICore

/// The dock's live control state for the iPad hub endpoint: the settings, the manual override, and the plan right now.
/// Thread safe. The app owns one, applies `plan()` to the window each second, and passes `handle` to its `HubHost.dockControl`.
///
/// Routes (all under `/api/control/dock/`, behind the hub's paired-token auth, peer check and control rate limit):
///   GET  state     -> current plan, override, settings
///   POST screen    {"screen":"home|desk|evening|free"} sets an override until the next schedule boundary; {"screen":"auto"} clears it
///   POST settings  {"burnInShift":bool, "transition":"fade|slide", "textSize":"automatic|far|near|dense", "weekendFree":bool,
///                   "microphone":"none|available"}  (any subset)
public final class DockControl: @unchecked Sendable {
    private let lock = NSLock()
    private var settings: DockUserSettings
    private var override: DockOverride?
    private let calendar: Calendar
    private let clock: @Sendable () -> Date
    private let persist: (@Sendable (DockUserSettings) -> Void)?

    public init(settings: DockUserSettings = DockUserSettings(), calendar: Calendar = .current,
                clock: @escaping @Sendable () -> Date = { Date() },
                persist: (@Sendable (DockUserSettings) -> Void)? = nil) {
        self.settings = settings; self.calendar = calendar; self.clock = clock; self.persist = persist
    }

    public var currentSettings: DockUserSettings { lock.lock(); defer { lock.unlock() }; return settings }

    /// What the window should do now. An expired override is dropped here.
    public func plan() -> DockPlan {
        lock.lock(); defer { lock.unlock() }
        return planLocked(clock())
    }

    private func planLocked(_ now: Date) -> DockPlan {
        if let o = override, now >= o.until { override = nil }
        return DockScheduleEngine(config: settings.schedule, calendar: calendar).plan(at: now, override: override)
    }

    public func setOverride(_ slot: DockSlot?) {
        lock.lock(); defer { lock.unlock() }
        let now = clock()
        override = slot.map { DockScheduleEngine(config: settings.schedule, calendar: calendar).makeOverride($0, now: now) }
    }

    public func update(_ change: (inout DockUserSettings) -> Void) {
        lock.lock()
        change(&settings)
        let s = settings
        lock.unlock()
        persist?(s)
    }

    // MARK: endpoint

    public func state() -> JSONValue {
        lock.lock(); defer { lock.unlock() }
        let now = clock()
        let p = planLocked(now)
        let iso = ISO8601DateFormatter()
        var o: [String: JSONValue] = [
            "screen": .string(p.slot.rawValue), "scheduled_screen": .string(p.scheduledSlot.rawValue),
            "brightness": .number(p.brightness), "theme": .string(p.appearance.rawValue),
            "overridden": .bool(p.overridden),
            "settings": .object(["burnInShift": .bool(settings.burnInShift), "transition": .string(settings.transition.rawValue),
                                 "textSize": .string(settings.textSize.rawValue),
                                 "effectiveTextSize": .string(DockScheduleEngine(config: settings.schedule, calendar: calendar).effectiveTextSize(settings.textSize, at: now, busy: false).rawValue),
                                 "voiceOutput": .string(settings.voiceOutput.rawValue), "talkKey": .string(settings.talkKey.rawValue),
                                 "microphone": .string(settings.microphone.rawValue), "talkKeyState": .string(settings.talkKeyStatus.rawValue),
                                 "autoDenseStart": .number(Double(settings.schedule.autoDenseStart)), "autoDenseEnd": .number(Double(settings.schedule.autoDenseEnd)),
                                 "weekendFree": .bool(settings.schedule.weekendFree)]),
        ]
        if let ov = override { o["override_until"] = .string(iso.string(from: ov.until)) }
        return .object(o)
    }

    public func handle(method: String, route: String, body: JSONValue) -> HubDockReply {
        switch (method, route) {
        case ("GET", "state"):
            return .ok(state())
        case ("POST", "screen"):
            guard let s = body["screen"]?.string else { return .badRequest }
            if s == "auto" { setOverride(nil) }
            else if let slot = DockSlot(rawValue: s) { setOverride(slot) }
            else { return .badRequest }
            return .ok(state())
        case ("POST", "settings"):
            guard let o = body.object, !o.isEmpty else { return .badRequest }
            var changes: [(inout DockUserSettings) -> Void] = []
            for (k, v) in o {
                switch k {
                case "burnInShift": guard let b = v.bool else { return .badRequest }; changes.append { $0.burnInShift = b }
                case "weekendFree": guard let b = v.bool else { return .badRequest }; changes.append { $0.schedule.weekendFree = b }
                case "transition": guard let t = v.string.flatMap(DockTransition.init(rawValue:)) else { return .badRequest }; changes.append { $0.transition = t }
                case "textSize": guard let t = v.string.flatMap(DockTextSize.init(rawValue:)) else { return .badRequest }; changes.append { $0.textSize = t }
                case "autoDenseStart", "autoDenseEnd":
                    guard let n = v.number, n.isFinite, n >= 0, n < 1440, n == n.rounded() else { return .badRequest }
                    let m = Int(n); let isStart = k == "autoDenseStart"
                    changes.append { if isStart { $0.schedule.autoDenseStart = m } else { $0.schedule.autoDenseEnd = m } }
                case "microphone": guard let t = v.string.flatMap(DockMicrophone.init(rawValue:)) else { return .badRequest }; changes.append { $0.microphone = t }
                default: return .badRequest   // unknown key: nothing is applied
                }
            }
            update { s in for c in changes { c(&s) } }
            return .ok(state())
        default:
            return .notFound
        }
    }
}
