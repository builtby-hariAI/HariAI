// Built by Hari - MIT License
import Foundation

public struct SetupImportError: Error, Equatable, Sendable {
    /// bad_format | bad_format_version | no_device | bad_hash | bad_signature | migrate_error | bad_role | self_hub | invalid_profile | signature_required | confirm_required
    public let code: String
    public let message: String
    public let errors: [SetupIssue]?
    /// For signature_required and confirm_required: which sensitive fields the bundle would change (role, hub, transports, sync).
    public var changes: [String]? = nil
}

/// A device's reachable identity, so a target knows who the hub is.
public struct SetupSelfIdentity: Equatable, Sendable {
    public var id: String
    public var tailscaleName: String?
    public var lanAddress: String?
    public init(id: String, tailscaleName: String? = nil, lanAddress: String? = nil) { self.id = id; self.tailscaleName = tailscaleName; self.lanAddress = lanAddress }
}

public struct SetupImportResult: Equatable, Sendable {
    public var profile: SetupProfile
    public var warnings: [SetupIssue]
    /// Sensitive fields (role, hub, transports, sync) this import changes compared with the current profile.
    public var changes: [String] = []
}

/// Export/import so a setup can be copied to another device over an already paired (authenticated, encrypted) channel.
/// The bundle never carries the device identity, secrets or key material. It carries a SHA-256 integrity hash, and an
/// HMAC-SHA-256 when both sides hold the pairing key. Byte-compatible with portable.js (same canonical JSON, same hashes).
public enum SetupPortable {
    public static let format = "hari-setup"
    public static let formatVersion = 1

    /// JSON.stringify-compatible string literal.
    static func quote(_ s: String) -> String {
        var out = "\""
        for u in s.unicodeScalars {
            switch u {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if u.value < 0x20 { out += String(format: "\\u%04x", u.value) } else { out.unicodeScalars.append(u) }
            }
        }
        return out + "\""
    }

    /// Canonical JSON: object keys sorted (UTF-16 order), no whitespace.
    public static func canonical(_ v: JSONValue) -> String {
        switch v {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .number(let n):
            if n == n.rounded(), abs(n) < 1e15 { return String(Int64(n)) }
            return "\(n)"
        case .string(let s): return quote(s)
        case .array(let a): return "[" + a.map(canonical).joined(separator: ",") + "]"
        case .object(let o):
            let keys = o.keys.sorted { Array($0.utf16).lexicographicallyPrecedes(Array($1.utf16)) }
            return "{" + keys.map { quote($0) + ":" + canonical(o[$0]!) }.joined(separator: ",") + "}"
        }
    }

    static func sha(_ s: String) -> String { SyncCrypto.hex(SyncCrypto.sha256(Data(s.utf8))) }
    static func mac(_ key: String, _ s: String) -> String { SyncCrypto.hex(SyncCrypto.hmac(Data(key.utf8), Data(s.utf8))) }

    /// Builds the bundle (as JSON, ready to send). `selfIdentity` is needed when exporting from a hub.
    public static func exportSetup(_ profile: SetupProfile, selfIdentity: SetupSelfIdentity? = nil, pairKey: String? = nil) -> JSONValue {
        var portable = profile.json.object ?? [:]
        let hub: JSONValue
        if profile.role == .hub {
            if let s = selfIdentity, !s.id.isEmpty {
                hub = .object(["id": .string(s.id), "tailscaleName": .str(s.tailscaleName.flatMap { $0.isEmpty ? nil : $0 }), "lanAddress": .str(s.lanAddress.flatMap { $0.isEmpty ? nil : $0 })])
            } else { hub = .null }
        } else { hub = portable["hub"] ?? .null }
        portable["device"] = .object(["id": .null, "name": .null, "kind": .null])
        portable["hub"] = hub
        portable["sourceRole"] = .string(profile.role.rawValue)
        portable["version"] = nil
        var body: [String: JSONValue] = [
            "format": .string(format), "formatVersion": .number(Double(formatVersion)),
            "profileVersion": .number(Double(SetupConst.profileVersion)), "profile": .object(portable),
        ]
        let text = canonical(.object(body))
        body["sha256"] = .string(sha(text))
        if let k = pairKey, !k.isEmpty { body["hmac"] = .string(mac(k, text)) }
        return .object(body)
    }

    /// device: this device. role: optional override (hub | connected | standalone); default: a hub's setup lands as `connected`
    /// pointing at that hub, other roles are kept. Throws SetupImportError.
    ///
    /// Anything that changes role, hub, transports or sync (who this device talks to, what it sends) needs BOTH a valid
    /// pairing-key HMAC and `confirm(changes) == true` (kit rc2 rule). An unsigned bundle may only change cosmetic settings,
    /// so a forged bundle can never point a device at an attacker's hub. `current` defaults to the factory profile.
    public static func importSetup(_ bundle: JSONValue, device: SetupDeviceIdentity?, role: String? = nil, pairKey: String? = nil,
                                   requireHmac: Bool = false, current: SetupProfile? = nil,
                                   confirm: (([String]) -> Bool)? = nil) throws -> SetupImportResult {
        var r = try importUnchecked(bundle, device: device, role: role, pairKey: pairKey, requireHmac: requireHmac)
        let signed = r.signed
        let cur = (current ?? SetupProfile.defaults()).json.object ?? [:]
        let next = r.result.profile.json.object ?? [:]
        var changes: [String] = []
        for k in ["role", "hub", "transports", "sync"] where (cur[k] ?? .null) != (next[k] ?? .null) { changes.append(k) }
        if !changes.isEmpty {
            let list = changes.joined(separator: ", ")
            guard signed else { throw SetupImportError(code: "signature_required", message: "an unsigned setup may only change cosmetic settings; it would change: \(list)", errors: nil, changes: changes) }
            guard let confirm, confirm(changes) else { throw SetupImportError(code: "confirm_required", message: "the user must confirm: \(list)", errors: nil, changes: changes) }
        }
        r.result.changes = changes
        return r.result
    }

    /// The checks of the older vectors (hash, optional HMAC, migration, role rules, validation) without the sensitive-change gate.
    /// Internal: tests use it to replay Node vectors made before the gate existed. App code calls `importSetup`.
    static func importUnchecked(_ bundle: JSONValue, device: SetupDeviceIdentity?, role: String? = nil, pairKey: String? = nil, requireHmac: Bool = false) throws -> (result: SetupImportResult, signed: Bool) {
        func fail(_ code: String, _ msg: String, _ errs: [SetupIssue]? = nil) -> SetupImportError { SetupImportError(code: code, message: msg, errors: errs) }
        guard case .object(var body) = bundle, body["format"] == .string(format) else { throw fail("bad_format", "not a Hari setup bundle") }
        guard body["formatVersion"] == .number(Double(formatVersion)) else { throw fail("bad_format_version", "unsupported bundle format version") }
        guard let device = device, !device.id.isEmpty else { throw fail("no_device", "importing device identity is required") }
        let shaV = body.removeValue(forKey: "sha256")
        let macV = body.removeValue(forKey: "hmac")
        let text = canonical(.object(body))
        guard shaV == .string(sha(text)) else { throw fail("bad_hash", "bundle was altered or damaged") }
        let key = (pairKey ?? "").isEmpty ? nil : pairKey
        let signed = JSONValue.truthy(macV) && key != nil
        if JSONValue.truthy(macV) || requireHmac || key != nil {
            guard JSONValue.truthy(macV), let k = key else { throw fail("bad_signature", "bundle is not signed with the pairing key") }
            guard case .string(let m)? = macV, SyncCrypto.safeEqual(Data(mac(k, text).utf8), Data(m.utf8)) else {
                throw fail("bad_signature", "bundle signature does not match the pairing key")
            }
        }
        guard case .object(var src)? = body["profile"] else { throw fail("invalid_profile", "bundle has no profile") }
        let sourceRole = src.removeValue(forKey: "sourceRole")
        src["version"] = body["profileVersion"]
        var p: [String: JSONValue]
        do { p = try SetupMigrate.migrate(.object(src)).profile.object ?? [:] }
        catch { throw fail("migrate_error", "profile cannot be migrated") }
        p["device"] = .object(["id": .string(device.id), "name": .str(JSONValue.truthy(device.name.map { .string($0) }) ? device.name : nil),
                               "kind": .str(JSONValue.truthy(device.kind.map { .string($0) }) ? device.kind : nil)])

        var target: String?
        if let r = role, !r.isEmpty { target = r } else if sourceRole == .string("hub") { target = "connected" } else { target = sourceRole?.string }
        guard let t = target, SetupConst.roles.contains(t) else { throw fail("bad_role", "unknown role") }
        let hub = p["hub"]
        p["role"] = .string(t)
        if t == "hub" { p["hub"] = .null }
        else if t == "standalone" {
            p["hub"] = .null
            var s: [String: JSONValue] = [:]
            for k in SetupConst.syncItems { s[k] = .bool(false) }
            p["sync"] = .object(s)
        } else { p["hub"] = hub ?? .null }
        if t == "connected", case .object(let h)? = hub, h["id"] == .string(device.id) { throw fail("self_hub", "a device cannot be its own hub when connected") }
        // Brains that depend on a hub make no sense without one.
        if case .object(var b)? = p["brain"] {
            if t != "connected" {
                if b["primary"] == .string("home") {
                    b["primary"] = JSONValue.truthy(b["fallback"]) ? b["fallback"]! : .string("none")
                    b["fallback"] = .null
                }
                if b["fallback"] == .string("home") { b["fallback"] = .null }
            }
            if JSONValue.truthy(b["fallback"]) && b["fallback"] == b["primary"] { b["fallback"] = .null }
            p["brain"] = .object(b)
        }
        let v = SetupValidator.validate(.object(p))
        guard v.ok else { throw fail("invalid_profile", "imported setup does not fit this device", v.errors) }
        do { return (SetupImportResult(profile: try SetupProfile(json: .object(p)), warnings: v.warnings), signed) }
        catch { throw fail("invalid_profile", "imported setup does not fit this device") }
    }
}

public struct SetupDeviceIdentity: Equatable, Sendable {
    public var id: String
    public var name: String?
    public var kind: String?
    public init(id: String, name: String? = nil, kind: String? = nil) { self.id = id; self.name = name; self.kind = kind }
}
