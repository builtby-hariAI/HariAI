// Built by Hari - MIT License
import Foundation

public struct SetupIssue: Equatable, Sendable {
    public let path: String
    public let code: String
    public let message: String
    public var json: JSONValue { .object(["path": .string(path), "code": .string(code), "message": .string(message)]) }
}

public struct SetupValidation: Equatable, Sendable {
    public var errors: [SetupIssue]
    public var warnings: [SetupIssue]
    public var ok: Bool { errors.isEmpty }
    public var json: JSONValue {
        .object(["ok": .bool(ok), "errors": .array(errors.map(\.json)), "warnings": .array(warnings.map(\.json))])
    }
}

/// Validates a profile given as parsed JSON (so wrong types from an untrusted file are reported, never trapped).
/// Port of validate.js; messages and error order match. Never throws.
public enum SetupValidator {
    private static let secretLike = try! NSRegularExpression(pattern: "^(sk-|ghp_|xox[bp]-|AIza)|BEGIN [A-Z ]*PRIVATE KEY")
    private static let lanLike = try! NSRegularExpression(pattern: "^[A-Za-z0-9.:\\-]+$")

    private static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }
    /// non-empty string of at most 200 UTF-16 units
    private static func str(_ v: JSONValue?) -> Bool {
        if case .string(let s)? = v { return s.utf16.count > 0 && s.utf16.count <= 200 }
        return false
    }
    private static func isBool(_ v: JSONValue?) -> Bool { if case .bool? = v { return true } else { return false } }
    private static func present(_ v: JSONValue?) -> Bool { v != nil && v != .null }
    private static func isObj(_ v: JSONValue?) -> Bool { if case .object? = v { return true } else { return false } }
    private static func includes(_ list: [String], _ v: JSONValue?) -> Bool { if case .string(let s)? = v { return list.contains(s) } else { return false } }

    public static func validate(_ p: JSONValue) -> SetupValidation {
        var errors: [SetupIssue] = [], warnings: [SetupIssue] = []
        func err(_ path: String, _ code: String, _ message: String) { errors.append(SetupIssue(path: path, code: code, message: message)) }
        func warn(_ path: String, _ code: String, _ message: String) { warnings.append(SetupIssue(path: path, code: code, message: message)) }
        guard case .object(let o) = p else {
            err("", "not_object", "profile must be an object")
            return SetupValidation(errors: errors, warnings: warnings)
        }
        let top: Set<String> = ["version", "device", "role", "hub", "transports", "sync", "brain", "gameMode", "pcManager", "privacy", "updates"]
        for k in o.keys.sorted() where !top.contains(k) { err(k, "unknown_key", "unknown key " + k) }
        if o["version"] != .number(Double(SetupConst.profileVersion)) { err("version", "bad_version", "expected version \(SetupConst.profileVersion)") }

        if case .object(let d)? = o["device"] {
            if present(d["id"]) && !str(d["id"]) { err("device.id", "bad_value", "device id must be a short string or null") }
            if present(d["kind"]) && !includes(SetupConst.deviceKinds, d["kind"]) { err("device.kind", "bad_value", "kind must be pc, mac, phone or null") }
        } else { err("device", "bad_type", "device must be an object") }

        let roleV = o["role"]
        let role: String? = roleV?.string
        if !includes(SetupConst.roles, roleV) { err("role", "bad_role", "role must be one of " + SetupConst.roles.joined(separator: ", ")) }

        let hubV = o["hub"]
        if present(hubV) {
            if case .object(let h)? = hubV {
                if !str(h["id"]) { err("hub.id", "bad_value", "hub.id is required when a hub is set") }
                for k in ["tailscaleName", "lanAddress"] where present(h[k]) && !str(h[k]) { err("hub." + k, "bad_value", k + " must be a string or null") }
                if str(h["lanAddress"]), case .string(let lan)? = h["lanAddress"], !matches(lanLike, lan) { err("hub.lanAddress", "bad_value", "lanAddress looks wrong") }
            } else { err("hub", "bad_type", "hub must be an object or null") }
        }
        if role == "connected" && !present(hubV) { err("hub", "hub_required", "a connected device needs to know which device is the hub") }
        if role == "standalone" && present(hubV) { err("hub", "hub_not_allowed", "a standalone device has no hub") }
        if role == "hub", case .object(let h)? = hubV, case .object(let d)? = o["device"], h["id"] != d["id"] {
            err("hub", "hub_is_other", "a hub device cannot point at a different hub")
        }

        if case .object(let t)? = o["transports"], isBool(t["tailscale"]), isBool(t["lan"]) {
            if role != "standalone" && t["tailscale"] == .bool(false) && t["lan"] == .bool(false) {
                err("transports", "no_transport", "at least one transport is needed to reach other devices")
            }
        } else { err("transports", "bad_type", "transports needs boolean tailscale and lan") }

        var syncObj: [String: JSONValue]?
        if case .object(let s)? = o["sync"] {
            syncObj = s
            for k in SetupConst.syncItems where !isBool(s[k]) { err("sync." + k, "bad_value", k + " must be true or false") }
            for k in s.keys.sorted() where !SetupConst.syncItems.contains(k) { err("sync." + k, "unknown_key", "unknown sync item") }
            if role == "standalone" && SetupConst.syncItems.contains(where: { JSONValue.truthy(s[$0]) }) { err("sync", "sync_needs_peers", "a standalone device has nothing to sync with") }
        } else { err("sync", "bad_type", "sync must be an object") }

        if case .object(let b)? = o["brain"] {
            let primary = b["primary"], fallback = b["fallback"]
            if !includes(SetupConst.brains, primary) { err("brain.primary", "bad_value", "unknown brain") }
            if present(fallback) && (!includes(SetupConst.brains, fallback) || fallback == .string("none")) { err("brain.fallback", "bad_value", "unknown fallback brain") }
            if present(fallback) && fallback == primary { err("brain.fallback", "same_as_primary", "fallback must differ from primary") }
            if !isBool(b["localModelEnabled"]) { err("brain.localModelEnabled", "bad_value", "must be true or false") }
            if present(b["localModel"]) && !str(b["localModel"]) { err("brain.localModel", "bad_value", "localModel must be a model name or null") }
            if present(b["keyRef"]) {
                var bad = !str(b["keyRef"])
                if !bad, case .string(let k)? = b["keyRef"], matches(secretLike, k) { bad = true }
                if bad { err("brain.keyRef", "secret_in_profile", "keyRef must be the name of a stored key, never the key itself") }
            }
            let isPrimary = { (n: String) in primary == .string(n) }, isFallback = { (n: String) in fallback == .string(n) }
            if (isPrimary("own-key") || isFallback("own-key")) && !JSONValue.truthy(b["keyRef"]) { err("brain.keyRef", "key_ref_required", "own-key needs a keyRef (name of the key in the OS credential store)") }
            if (isPrimary("local") || isFallback("local")) && b["localModelEnabled"] == .bool(false) { err("brain.localModelEnabled", "local_not_enabled", "local brain chosen but local models are off") }
            if JSONValue.truthy(b["localModel"]) && !JSONValue.truthy(b["localModelEnabled"]) { err("brain.localModel", "model_without_enable", "a local model is set but local models are off") }
            if (isPrimary("home") || isFallback("home")) && role == "standalone" { err("brain", "home_needs_hub", "home brain needs a hub") }
            if isPrimary("home") && role == "hub" { warn("brain.primary", "home_on_hub", "a hub is the home brain; its own fallback or local brain is used") }
        } else { err("brain", "bad_type", "brain must be an object") }

        if case .object(let g)? = o["gameMode"], includes(SetupConst.gameModes, g["behavior"]) {} else {
            err("gameMode.behavior", "bad_value", "gameMode.behavior must be one of " + SetupConst.gameModes.joined(separator: ", "))
        }
        if case .object(let m)? = o["pcManager"], isBool(m["enabled"]) {} else { err("pcManager.enabled", "bad_value", "must be true or false") }

        if case .object(let pr)? = o["privacy"] {
            if let ld = pr["logDays"], ld.isInteger, let n = ld.number, n >= 0, n <= Double(SetupConst.logDaysMax) {} else {
                err("privacy.logDays", "bad_value", "logDays must be 0 to \(SetupConst.logDaysMax)")
            }
            if !isBool(pr["encryption"]) { err("privacy.encryption", "bad_value", "encryption must be true or false") }
            else if pr["encryption"] == .bool(false), let s = syncObj, JSONValue.truthy(s["personality"]) || JSONValue.truthy(s["chatHistory"]) {
                err("privacy.encryption", "encryption_required", "personality and chat history may only sync with encryption on")
            }
        } else { err("privacy", "bad_type", "privacy must be an object") }

        if case .object(let u)? = o["updates"], includes(SetupConst.channels, u["channel"]), isBool(u["daily"]) {} else {
            err("updates", "bad_value", "updates needs channel (stable|beta) and daily (boolean)")
        }
        return SetupValidation(errors: errors, warnings: warnings)
    }
}
