// Built by Hari - MIT License
import Foundation

/// UI-agnostic wizard state machine (port of wizard.js). A UI renders `current(state)` and feeds answers back; it holds no logic.
/// Answers are JSON so the state is safe to persist. Every function returns a NEW state.
///   var s = SetupWizard.start()
///   while !SetupWizard.current(s).done { s = SetupWizard.answer(s, value).state }
///   let r = SetupWizard.finish(s, deviceId: "...")
public struct SetupWizardState: Equatable, Sendable {
    public var answers: [String: JSONValue] = [:]
    public var index = 0
    public var done = false
    public init() {}
    public var json: JSONValue { .object(["answers": .object(answers), "index": .number(Double(index)), "done": .bool(done)]) }
}

public struct SetupWizardStep: Equatable, Sendable {
    public var id: String
    public var index: Int
    public var total: Int
    public var done: Bool
    public var canGoBack: Bool
    public var answer: JSONValue?
    public var steps: [String]
    public var json: JSONValue {
        var o: [String: JSONValue] = ["id": .string(id), "index": .number(Double(index)), "total": .number(Double(total)), "done": .bool(done),
                                      "canGoBack": .bool(canGoBack), "steps": .array(steps.map { .string($0) })]
        if let a = answer { o["answer"] = a }
        return .object(o)
    }
}

public struct SetupWizardResult: Equatable, Sendable {
    public var profile: JSONValue
    public var validation: SetupValidation
    /// Typed profile when the answers produced a well-formed one (it can still carry rule errors; see `validation`).
    public var typed: SetupProfile? { try? SetupProfile(json: profile) }
    public var json: JSONValue { .object(["profile": profile, "validation": validation.json]) }
}

public enum SetupWizard {
    public static let presetChoices = ["hari", "friend", "custom"]

    /// Ordered steps that apply for the answers given so far.
    public static func stepsFor(_ a: [String: JSONValue]) -> [String] {
        var steps = ["preset"]
        if a["preset"] == .string("hari") { steps.append("device-kind") }
        if a["preset"] == .string("custom") {
            steps += ["device-kind", "role"]
            if a["role"] == .string("connected") { steps.append("hub") }
            steps.append("transports")
            if a["role"] != .string("standalone") { steps.append("sync") }
            steps += ["brain", "game-mode", "privacy", "updates"]
        }
        steps.append("review")
        return steps
    }

    private static func isBool(_ v: JSONValue?) -> Bool { if case .bool? = v { return true } else { return false } }
    private static func oneOf(_ v: JSONValue, _ list: [String]) -> Bool { if case .string(let s) = v { return list.contains(s) } else { return false } }

    /// nil when the value is fine for the step, else the message to show.
    static func check(_ id: String, _ v: JSONValue) -> String? {
        let o = v.object
        switch id {
        case "preset": return oneOf(v, presetChoices) ? nil : "pick hari, friend or custom"
        case "device-kind": return oneOf(v, SetupConst.deviceKinds) ? nil : "pick pc, mac or phone"
        case "role": return oneOf(v, SetupConst.roles) ? nil : "pick hub, connected or standalone"
        case "hub": if let s = o?["id"]?.string, !s.isEmpty { return nil }; return "the hub needs an id"
        case "transports":
            if let o = o, isBool(o["tailscale"]), isBool(o["lan"]), o["tailscale"] == .bool(true) || o["lan"] == .bool(true) { return nil }
            return "turn on Tailscale or LAN"
        case "sync":
            if let o = o, SetupConst.syncItems.allSatisfy({ isBool(o[$0]) }) { return nil }
            return "choose yes or no for each item"
        case "brain": if let o = o, oneOf(o["primary"] ?? .null, SetupConst.brains) { return nil }; return "pick a brain"
        case "game-mode": return oneOf(v, SetupConst.gameModes) ? nil : "pick pause, light or ignore"
        case "privacy":
            if let o = o, o["logDays"]?.isInteger == true, isBool(o["encryption"]) { return nil }
            return "set log days and encryption"
        case "updates":
            if let o = o, oneOf(o["channel"] ?? .null, SetupConst.channels), isBool(o["daily"]) { return nil }
            return "pick a channel and daily on/off"
        case "review": return v == .bool(true) ? nil : "confirm to finish"
        default: return "unknown step"
        }
    }

    public static func start() -> SetupWizardState { SetupWizardState() }

    public static func current(_ state: SetupWizardState) -> SetupWizardStep {
        let steps = stepsFor(state.answers)
        let id = steps[min(state.index, steps.count - 1)]
        return SetupWizardStep(id: id, index: state.index, total: steps.count, done: state.done, canGoBack: state.index > 0, answer: state.answers[id], steps: steps)
    }

    /// On an invalid value the state is returned unchanged together with the message to show.
    public static func answer(_ state: SetupWizardState, _ value: JSONValue) -> (state: SetupWizardState, error: String?) {
        if state.done { return (state, "already finished") }
        let id = current(state).id
        if let msg = check(id, value) { return (state, msg) }
        var answers = state.answers
        answers[id] = value
        // Changing the preset or role invalidates later answers.
        if id == "preset" || id == "role" {
            let keep = Set(stepsFor(answers))
            for k in Array(answers.keys) where !keep.contains(k) { answers.removeValue(forKey: k) }
        }
        let steps = stepsFor(answers)
        if id == "review" {
            var s = SetupWizardState(); s.answers = answers; s.index = state.index; s.done = true
            return (s, nil)
        }
        var next = SetupWizardState()
        next.answers = answers
        next.index = state.index + 1
        if next.index >= steps.count { next.index = steps.count - 1 }
        return (next, nil)
    }

    public static func back(_ state: SetupWizardState) -> SetupWizardState {
        var s = state
        if state.done { s.done = false } else { s.index = max(0, state.index - 1) }
        return s
    }

    // MARK: building the profile

    private static func set(_ p: inout JSONValue, _ path: [String], _ v: JSONValue) {
        guard let k = path.first else { p = v; return }
        var o = p.object ?? [:]
        var child = o[k] ?? .null
        set(&child, Array(path.dropFirst()), v)
        o[k] = child
        p = .object(o)
    }

    static func build(_ a: [String: JSONValue], deviceId: String?, deviceName: String?) -> JSONValue {
        var p: JSONValue
        if a["preset"] == .string("friend") { p = SetupPreset.friend().json }
        else if a["preset"] == .string("hari") { p = SetupPreset.hari(deviceKind: a["device-kind"] == .string("mac") ? "mac" : "pc").json }
        else {
            p = SetupProfile.defaults().json
            set(&p, ["device", "kind"], JSONValue.truthy(a["device-kind"]) ? a["device-kind"]! : .null)
            let role = JSONValue.truthy(a["role"]) ? a["role"]! : .string("standalone")
            set(&p, ["role"], role)
            if role == .string("connected"), let h = a["hub"], JSONValue.truthy(h) {
                let ho = h.object ?? [:]
                set(&p, ["hub"], .object(["id": ho["id"] ?? .null,
                                          "tailscaleName": JSONValue.truthy(ho["tailscaleName"]) ? ho["tailscaleName"]! : .null,
                                          "lanAddress": JSONValue.truthy(ho["lanAddress"]) ? ho["lanAddress"]! : .null]))
            }
            if let t = a["transports"]?.object { set(&p, ["transports"], .object(["tailscale": t["tailscale"] ?? .null, "lan": t["lan"] ?? .null])) }
            if let s = a["sync"], JSONValue.truthy(s), role != .string("standalone") { set(&p, ["sync"], s) }
            if let b = a["brain"]?.object {
                var merged = p.object?["brain"]?.object ?? [:]
                for (k, v) in b { merged[k] = v }
                set(&p, ["brain"], .object(merged))
            }
            let brain = p.object?["brain"]?.object ?? [:]
            if brain["primary"] == .string("local") || brain["fallback"] == .string("local") { set(&p, ["brain", "localModelEnabled"], .bool(true)) }
            if let g = a["game-mode"], JSONValue.truthy(g) { set(&p, ["gameMode", "behavior"], g) }
            if let pr = a["privacy"]?.object { set(&p, ["privacy"], .object(["logDays": pr["logDays"] ?? .null, "encryption": pr["encryption"] ?? .null])) }
            if let u = a["updates"]?.object { set(&p, ["updates"], .object(["channel": u["channel"] ?? .null, "daily": u["daily"] ?? .null])) }
        }
        set(&p, ["device", "id"], .str(deviceId))
        set(&p, ["device", "name"], .str(deviceName))
        if p.object?["role"] == .string("hub") { set(&p, ["hub"], .null) }
        return p
    }

    /// Builds the profile from the answers and reports validation. Throws nothing.
    public static func finish(_ state: SetupWizardState, deviceId: String? = nil, deviceName: String? = nil) -> SetupWizardResult {
        let profile = build(state.answers, deviceId: deviceId, deviceName: deviceName)
        return SetupWizardResult(profile: profile, validation: SetupValidator.validate(profile))
    }

    /// Live preview at any point (e.g. for the review step).
    public static func preview(_ state: SetupWizardState, deviceId: String? = nil, deviceName: String? = nil) -> SetupWizardResult {
        finish(state, deviceId: deviceId, deviceName: deviceName)
    }
}
