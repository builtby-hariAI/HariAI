// Built by Hari - MIT License
import Foundation

public enum SetupMigrateError: Error, Equatable, Sendable {
    case notObject
    case noVersion
    /// The profile was written by a newer app; never downgraded silently.
    case tooNew(found: Int)
}

public struct SetupMigration: Equatable, Sendable {
    public var profile: JSONValue
    public var from: Int
    public var to: Int
    public var steps: Int
}

/// Version migration: pure steps N -> N+1 over parsed JSON (port of migrate.js). The input is not mutated.
/// v1 (legacy): { version:1, role:'solo'|'hub'|'satellite', hubId?, tailscale?:bool, lan?:bool, sync?:bool|string[],
///                brain?:'claude'|'local'|'home'|'key'|'none', logDays?, update?:'stable'|'beta' }
public enum SetupMigrate {
    private static func step1(_ o: [String: JSONValue]) -> SetupProfile {
        var n = SetupProfile.defaults()
        switch o["role"]?.string {
        case "hub": n.role = .hub
        case "satellite": n.role = .connected
        default: n.role = .standalone
        }
        if n.role == .connected, JSONValue.truthy(o["hubId"]), let hid = o["hubId"] {
            let id: String
            switch hid {
            case .string(let s): id = s
            case .number(let d): id = d == d.rounded() && abs(d) < 1e15 ? String(Int64(d)) : String(d)
            case .bool(let b): id = b ? "true" : "false"
            default: id = ""
            }
            n.hub = SetupProfile.Hub(id: id)
        }
        n.transports = SetupProfile.Transports(tailscale: o["tailscale"] != .bool(false), lan: o["lan"] == .bool(true))
        // Legacy `sync: true` meant the old everyday items. Personality is a newer, separate opt-in: never inferred (kit rc2).
        if o["sync"] == .bool(true) { n.sync = SetupProfile.Sync(all: true); n.sync["personality"] = false }
        else if case .array(let items)? = o["sync"] {
            for k in items { if let s = k.string, SetupConst.syncItems.contains(s) { n.sync[s] = true } }
        }
        let b: SetupBrainKind
        switch o["brain"]?.string {
        case "claude": b = .claudeCLI
        case "local": b = .local
        case "home": b = .home
        case "key": b = .ownKey
        default: b = .none
        }
        n.brain.primary = b
        if b == .local { n.brain.localModelEnabled = true }
        if b == .ownKey { n.brain.keyRef = "default" }
        if let ld = o["logDays"], ld.isInteger, let d = ld.number { n.privacy.logDays = Int(max(0, min(Double(SetupConst.logDaysMax), d))) }
        if o["update"] == .string("beta") { n.updates.channel = .beta }
        if n.role == .standalone {
            n.sync = SetupProfile.Sync(all: false)
            if n.brain.primary == .home { n.brain.primary = .none }
        }
        if n.role == .connected && n.hub == nil { // legacy satellite that never learned its hub
            n.role = .standalone
            n.sync = SetupProfile.Sync(all: false)
        }
        return n
    }

    public static func migrate(_ input: JSONValue) throws -> SetupMigration {
        let isArray: Bool = { if case .array = input { return true } else { return false } }()
        guard case .object(let o) = input else {
            if isArray { throw SetupMigrateError.noVersion }
            throw SetupMigrateError.notObject
        }
        guard let vv = o["version"], vv.isInteger, let vd = vv.number, vd >= 1 else { throw SetupMigrateError.noVersion }
        guard let vi = SafeInt.exact(vd, in: 1...Int(Int32.max)) else { throw SetupMigrateError.tooNew(found: Int(Int32.max)) }
        var v = vi
        if v > SetupConst.profileVersion { throw SetupMigrateError.tooNew(found: v) }
        let from = v
        var cur = input
        while v < SetupConst.profileVersion {
            switch v {
            case 1: cur = step1(cur.object ?? [:]).json
            default: throw SetupMigrateError.noVersion
            }
            v += 1
        }
        return SetupMigration(profile: cur, from: from, to: v, steps: v - from)
    }
}
