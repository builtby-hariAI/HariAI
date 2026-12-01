// Built by Hari - MIT License
import Foundation

/// Setup profile v2: the single source of truth for how an app on this device behaves (hub / connected / standalone).
/// Port of the kit's packages/setup (profile.js). Pure data, no I/O, no secrets, no personal data in presets.
/// JSON shape is identical to the Windows/Node implementation so a profile can move between platforms unchanged.
public enum SetupConst {
    public static let profileVersion = 2
    public static let roles = ["hub", "connected", "standalone"]
    public static let brains = ["claude-cli", "own-key", "local", "home", "none"]
    public static let syncItems = ["memory", "notes", "settings", "chatHistory", "personality"]
    public static let gameModes = ["pause", "light", "ignore"]
    public static let channels = ["stable", "beta"]
    public static let deviceKinds = ["pc", "mac", "phone"]
    public static let logDaysMax = 365
}

public enum SetupRole: String, Sendable, CaseIterable { case hub, connected, standalone }
public enum SetupBrainKind: String, Sendable, CaseIterable {
    case claudeCLI = "claude-cli", ownKey = "own-key", local, home, none
}
public enum SetupGameMode: String, Sendable, CaseIterable { case pause, light, ignore }
public enum SetupChannel: String, Sendable, CaseIterable { case stable, beta }
public enum SetupDeviceKind: String, Sendable, CaseIterable { case pc, mac, phone }

public struct SetupShapeError: Error, Equatable, Sendable { public let path: String }

public struct SetupProfile: Equatable, Sendable {
    public struct Device: Equatable, Sendable {
        public var id: String?
        public var name: String?
        public var kind: SetupDeviceKind?
        public init(id: String? = nil, name: String? = nil, kind: SetupDeviceKind? = nil) { self.id = id; self.name = name; self.kind = kind }
    }
    public struct Hub: Equatable, Sendable {
        public var id: String
        public var tailscaleName: String?
        public var lanAddress: String?
        public init(id: String, tailscaleName: String? = nil, lanAddress: String? = nil) { self.id = id; self.tailscaleName = tailscaleName; self.lanAddress = lanAddress }
    }
    public struct Transports: Equatable, Sendable {
        public var tailscale: Bool
        public var lan: Bool
        public init(tailscale: Bool = true, lan: Bool = false) { self.tailscale = tailscale; self.lan = lan }
    }
    public struct Sync: Equatable, Sendable {
        public var memory = false, notes = false, settings = false, chatHistory = false, personality = false
        public init() {}
        public init(all v: Bool) { memory = v; notes = v; settings = v; chatHistory = v; personality = v }
        public subscript(item: String) -> Bool {
            get {
                switch item {
                case "memory": return memory
                case "notes": return notes
                case "settings": return settings
                case "chatHistory": return chatHistory
                case "personality": return personality
                default: return false
                }
            }
            set {
                switch item {
                case "memory": memory = newValue
                case "notes": notes = newValue
                case "settings": settings = newValue
                case "chatHistory": chatHistory = newValue
                case "personality": personality = newValue
                default: break
                }
            }
        }
        /// Enabled items in canonical order.
        public var enabledItems: [String] { SetupConst.syncItems.filter { self[$0] } }
    }
    public struct Brain: Equatable, Sendable {
        public var primary: SetupBrainKind = .none
        public var fallback: SetupBrainKind?
        public var localModelEnabled = false
        public var localModel: String?
        public var keyRef: String?
        public init(primary: SetupBrainKind = .none, fallback: SetupBrainKind? = nil, localModelEnabled: Bool = false, localModel: String? = nil, keyRef: String? = nil) {
            self.primary = primary; self.fallback = fallback; self.localModelEnabled = localModelEnabled; self.localModel = localModel; self.keyRef = keyRef
        }
    }
    public struct Privacy: Equatable, Sendable {
        public var logDays: Int
        public var encryption: Bool
        public init(logDays: Int = 30, encryption: Bool = true) { self.logDays = logDays; self.encryption = encryption }
    }
    public struct Updates: Equatable, Sendable {
        public var channel: SetupChannel
        public var daily: Bool
        public init(channel: SetupChannel = .stable, daily: Bool = true) { self.channel = channel; self.daily = daily }
    }

    public var version = SetupConst.profileVersion
    public var device = Device()
    public var role: SetupRole = .standalone
    /// The hub this device follows. nil when standalone or when this device is the hub.
    public var hub: Hub?
    public var transports = Transports()
    public var sync = Sync()
    public var brain = Brain()
    /// pause: local AI held while a game runs | light: same, cloud/hub chat continues | ignore: nothing.
    public var gameMode: SetupGameMode = .pause
    public var pcManagerEnabled = true
    public var privacy = Privacy()
    public var updates = Updates()

    public init() {}

    public static func defaults() -> SetupProfile { SetupProfile() }

    // MARK: JSON (same keys and explicit nulls as the Node implementation)

    public var json: JSONValue {
        func s(_ v: String?) -> JSONValue { v.map { .string($0) } ?? .null }
        var syncObj: [String: JSONValue] = [:]
        for k in SetupConst.syncItems { syncObj[k] = .bool(sync[k]) }
        return .object([
            "version": .number(Double(version)),
            "device": .object(["id": s(device.id), "name": s(device.name), "kind": s(device.kind?.rawValue)]),
            "role": .string(role.rawValue),
            "hub": hub.map { .object(["id": .string($0.id), "tailscaleName": s($0.tailscaleName), "lanAddress": s($0.lanAddress)]) } ?? .null,
            "transports": .object(["tailscale": .bool(transports.tailscale), "lan": .bool(transports.lan)]),
            "sync": .object(syncObj),
            "brain": .object(["primary": .string(brain.primary.rawValue), "fallback": s(brain.fallback?.rawValue),
                              "localModelEnabled": .bool(brain.localModelEnabled), "localModel": s(brain.localModel), "keyRef": s(brain.keyRef)]),
            "gameMode": .object(["behavior": .string(gameMode.rawValue)]),
            "pcManager": .object(["enabled": .bool(pcManagerEnabled)]),
            "privacy": .object(["logDays": .number(Double(privacy.logDays)), "encryption": .bool(privacy.encryption)]),
            "updates": .object(["channel": .string(updates.channel.rawValue), "daily": .bool(updates.daily)]),
        ])
    }

    /// Strict decode. Run `SetupValidator.validate` first for rule-level diagnostics; this only fails on shape.
    public init(json j: JSONValue) throws {
        func fail(_ p: String) -> SetupShapeError { SetupShapeError(path: p) }
        func optStr(_ v: JSONValue?, _ path: String) throws -> String? {
            guard let v = v, v != .null else { return nil }
            guard let s = v.string else { throw fail(path) }
            return s
        }
        func req<T>(_ v: T?, _ path: String) throws -> T { guard let v = v else { throw fail(path) }; return v }
        guard let o = j.object else { throw fail("") }
        version = try req(SafeInt.exact(try req(o["version"]?.number, "version"), in: 0...Int(Int32.max)), "version")
        let d = try req(o["device"]?.object, "device")
        let kindS = try optStr(d["kind"], "device.kind")
        device = Device(id: try optStr(d["id"], "device.id"), name: try optStr(d["name"], "device.name"),
                        kind: try kindS.map { try req(SetupDeviceKind(rawValue: $0), "device.kind") })
        role = try req(SetupRole(rawValue: try req(o["role"]?.string, "role")), "role")
        if let h = o["hub"], h != .null {
            let ho = try req(h.object, "hub")
            hub = Hub(id: try req(ho["id"]?.string, "hub.id"), tailscaleName: try optStr(ho["tailscaleName"], "hub.tailscaleName"), lanAddress: try optStr(ho["lanAddress"], "hub.lanAddress"))
        } else { hub = nil }
        let t = try req(o["transports"]?.object, "transports")
        transports = Transports(tailscale: try req(t["tailscale"]?.bool, "transports.tailscale"), lan: try req(t["lan"]?.bool, "transports.lan"))
        let sy = try req(o["sync"]?.object, "sync")
        var syncNew = Sync()
        for k in SetupConst.syncItems { syncNew[k] = try req(sy[k]?.bool, "sync." + k) }
        sync = syncNew
        let b = try req(o["brain"]?.object, "brain")
        let fb = try optStr(b["fallback"], "brain.fallback")
        brain = Brain(primary: try req(SetupBrainKind(rawValue: try req(b["primary"]?.string, "brain.primary")), "brain.primary"),
                      fallback: try fb.map { try req(SetupBrainKind(rawValue: $0), "brain.fallback") },
                      localModelEnabled: try req(b["localModelEnabled"]?.bool, "brain.localModelEnabled"),
                      localModel: try optStr(b["localModel"], "brain.localModel"), keyRef: try optStr(b["keyRef"], "brain.keyRef"))
        let g = try req(o["gameMode"]?.object, "gameMode")
        gameMode = try req(SetupGameMode(rawValue: try req(g["behavior"]?.string, "gameMode.behavior")), "gameMode.behavior")
        pcManagerEnabled = try req(o["pcManager"]?.object?["enabled"]?.bool, "pcManager.enabled")
        let pr = try req(o["privacy"]?.object, "privacy")
        let ld = try req(pr["logDays"]?.number, "privacy.logDays")
        guard ld == ld.rounded(), abs(ld) < 1e9 else { throw fail("privacy.logDays") }
        privacy = Privacy(logDays: Int(ld), encryption: try req(pr["encryption"]?.bool, "privacy.encryption"))
        let u = try req(o["updates"]?.object, "updates")
        updates = Updates(channel: try req(SetupChannel(rawValue: try req(u["channel"]?.string, "updates.channel")), "updates.channel"),
                          daily: try req(u["daily"]?.bool, "updates.daily"))
    }

    public func validate() -> SetupValidation { SetupValidator.validate(json) }
}

// MARK: Presets

public enum SetupPreset {
    /// "Hari's setup": Mac mini is the hub, the PC is a connected device (still a full citizen: Game Mode, PC Manager,
    /// local AI once enabled). Sync everything incl. personality. Claude CLI (logged-in `claude -p`, never an API key) enabled and first on both devices; order: claude-cli, then the hub (home), then local only if enabled.
    /// No preset or default turns on always-on listening: voice uses the mic only when the user starts it.
    /// Local models stay off until enabled. Beta channel. No identity: hub identity is filled at pairing.
    public static func hari(deviceKind: String = "pc") -> SetupProfile {
        var p = SetupProfile.defaults()
        p.device.kind = SetupDeviceKind(rawValue: deviceKind)
        p.role = deviceKind == "mac" ? .hub : .connected
        p.sync = SetupProfile.Sync(all: true)
        p.brain = deviceKind == "mac" ? SetupProfile.Brain(primary: .claudeCLI) : SetupProfile.Brain(primary: .claudeCLI, fallback: .home)
        p.updates = SetupProfile.Updates(channel: .beta, daily: true)
        return p
    }

    /// "Friend simple": this PC is the hub, nothing syncs, Claude off, local model enabled (model chosen later).
    public static func friend() -> SetupProfile {
        var p = SetupProfile.defaults()
        p.device.kind = .pc
        p.role = .hub
        p.brain = SetupProfile.Brain(primary: .local, fallback: nil, localModelEnabled: true)
        return p
    }

    /// name: "hari" | "friend". Returns nil for an unknown preset (the Node version throws "unknown preset: <name>").
    public static func make(_ name: String, deviceKind: String = "pc") -> SetupProfile? {
        switch name {
        case "hari": return hari(deviceKind: deviceKind)
        case "friend": return friend()
        default: return nil
        }
    }
}

// MARK: small JSON helpers shared by the Setup files

extension JSONValue {
    /// JS truthiness of a parsed JSON value (missing/null/false/0/"" are falsy).
    static func truthy(_ v: JSONValue?) -> Bool {
        guard let v = v else { return false }
        switch v {
        case .null: return false
        case .bool(let b): return b
        case .number(let n): return n != 0 && !n.isNaN
        case .string(let s): return !s.isEmpty
        case .array, .object: return true
        }
    }
    /// Number.isInteger
    var isInteger: Bool { if case .number(let n) = self { return n.isFinite && n == n.rounded() } else { return false } }
    var isPlainObject: Bool { if case .object = self { return true } else { return false } }
    static func str(_ s: String?) -> JSONValue { s.map { .string($0) } ?? .null }
}
