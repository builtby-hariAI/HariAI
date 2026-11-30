// Built by Hari - MIT License
import Foundation

/// What this device detected about itself. Defaults match the Node engine.
public struct SetupCaps: Equatable, Sendable {
    /// "win32" | "darwin" | "ios" | "linux" ... (Node's process.platform names; "darwin" for macOS, "ios" for iPhone/iPad)
    public var os: String?
    public var ramGb: Double?
    /// nil when there is no discrete/usable GPU
    public var gpuVramGb: Double?
    public var hasGPU: Bool
    public var tailscaleUp = false
    public var lanAvailable = false
    public var claudeCliLoggedIn = false
    public var keyPresent = false
    public var hasVoice = true
    public var gameModeActive = false
    public init(os: String? = nil, ramGb: Double? = nil, hasGPU: Bool = false, gpuVramGb: Double? = nil, tailscaleUp: Bool = false, lanAvailable: Bool = false,
                claudeCliLoggedIn: Bool = false, keyPresent: Bool = false, hasVoice: Bool = true, gameModeActive: Bool = false) {
        self.os = os; self.ramGb = ramGb; self.hasGPU = hasGPU; self.gpuVramGb = gpuVramGb; self.tailscaleUp = tailscaleUp; self.lanAvailable = lanAvailable
        self.claudeCliLoggedIn = claudeCliLoggedIn; self.keyPresent = keyPresent; self.hasVoice = hasVoice; self.gameModeActive = gameModeActive
    }
    /// From the vector/JSON shape: { os, ramGb, gpu: {vramGb}|null, tailscaleUp, ... }. Missing keys keep their defaults.
    public init(json: JSONValue?) {
        self.init()
        guard case .object(let o)? = json else { return }
        os = o["os"]?.string
        ramGb = o["ramGb"]?.number
        if case .object(let g)? = o["gpu"] { hasGPU = true; gpuVramGb = g["vramGb"]?.number }
        if let b = o["tailscaleUp"]?.bool { tailscaleUp = b }
        if let b = o["lanAvailable"]?.bool { lanAvailable = b }
        if let b = o["claudeCliLoggedIn"]?.bool { claudeCliLoggedIn = b }
        if let b = o["keyPresent"]?.bool { keyPresent = b }
        if let b = o["hasVoice"]?.bool { hasVoice = b }
        if let b = o["gameModeActive"]?.bool { gameModeActive = b }
    }
}

public struct SetupListener: Equatable, Sendable {
    public var name: String
    /// "loopback" | "tailscale" | "lan". Never all interfaces.
    public var bind: String
}

public struct SetupDecision: Equatable, Sendable {
    public struct Brain: Equatable, Sendable { public var use: String?; public var via: String?; public var reason: String }
    public struct Sync: Equatable, Sendable { public var items: [String]; public var active: Bool }
    /// "hub" | "connected" | "standalone" | "local-fallback" | "read-only"
    public var mode: String
    public var queueWrites: Bool
    /// Game Mode (pause or light) is holding THIS device's local AI. Hub/cloud chat is not affected.
    public var localAiHeld: Bool
    /// Service name -> on/off, in Node's key order is not significant.
    public var services: [String: Bool]
    public var listeners: [SetupListener]
    public var hidden: [String]
    public var cards: [String]
    public var brain: Brain
    public var sync: Sync
    /// "local" | "ask-hub" | "hub-source" | "synced"
    public var personality: String
    public var hubReachable: Bool
    public var conflicts: [SetupConflict]
    public var warnings: [String]

    public func service(_ name: String) -> Bool { services[name] ?? false }

    public var json: JSONValue {
        .object([
            "mode": .string(mode), "queueWrites": .bool(queueWrites), "localAiHeld": .bool(localAiHeld),
            "services": .object(services.mapValues { .bool($0) }),
            "listeners": .array(listeners.map { .object(["name": .string($0.name), "bind": .string($0.bind)]) }),
            "hidden": .array(hidden.map { .string($0) }), "cards": .array(cards.map { .string($0) }),
            "brain": .object(["use": .str(brain.use), "via": .str(brain.via), "reason": .string(brain.reason)]),
            "sync": .object(["items": .array(sync.items.map { .string($0) }), "active": .bool(sync.active)]),
            "personality": .string(personality), "hubReachable": .bool(hubReachable),
            "conflicts": .array(conflicts.map(\.json)), "warnings": .array(warnings.map { .string($0) }),
        ])
    }
}

public enum SetupDecider {
    /// Local model needs 16 GB RAM, or 8 GB plus a GPU with 4 GB VRAM.
    public static func localModelCapable(_ c: SetupCaps) -> Bool {
        let ram = c.ramGb ?? 0
        return ram >= 16 || (ram >= 8 && c.hasGPU && (c.gpuVramGb ?? 0) >= 4)
    }

    /// Pure: profile + detected capabilities + peers -> what each app turns on.
    /// Game Mode decision: `pause` and `light` hold only this device's LOCAL AI (model/GPU). Hub chat, Claude CLI,
    /// own-key brain and a hub serving its non-local brain keep working. `ignore` does nothing.
    public static func decide(_ profile: SetupProfile, caps c: SetupCaps = SetupCaps(), peers: [SetupPeer] = []) -> SetupDecision {
        let role = profile.role
        let conflicts = SetupConflicts.detect(profile, peers: peers, ctx: SetupNetContext(tailscaleUp: c.tailscaleUp, lanAvailable: c.lanAvailable))
        var cards: [String] = [], warnings: [String] = []

        let tsUsable = profile.transports.tailscale && c.tailscaleUp
        let lanUsable = profile.transports.lan && c.lanAvailable
        let remote = role != .standalone && (tsUsable || lanUsable)

        var hubReachable = false
        var hubPeer: SetupPeer?
        if role == .connected, let h = profile.hub {
            hubPeer = peers.first { $0.id == h.id }
            let route = (tsUsable && !(h.tailscaleName ?? "").isEmpty) || (lanUsable && !(h.lanAddress ?? "").isEmpty)
            if let hp = hubPeer { hubReachable = hp.online != false && route && (hp.role == nil || hp.role == "hub") }
        }
        let hubBrainOk = hubReachable && hubPeer?.brainServing != false

        let gm: SetupGameMode = c.gameModeActive ? profile.gameMode : .ignore
        let localHeld = gm == .pause || gm == .light
        let localAllowedNow = !localHeld

        let capable = localModelCapable(c)
        func usable(_ k: SetupBrainKind) -> Bool {
            switch k {
            case .claudeCLI: return c.claudeCliLoggedIn
            case .ownKey: return c.keyPresent && !(profile.brain.keyRef ?? "").isEmpty
            case .local: return profile.brain.localModelEnabled && capable && localAllowedNow
            case .home: return role == .connected && hubBrainOk
            case .none: return false
            }
        }
        let order: [SetupBrainKind] = [profile.brain.primary] + (profile.brain.fallback.map { [$0] } ?? [])
        let chosen = order.first(where: usable)
        let brain = SetupDecision.Brain(
            use: chosen?.rawValue,
            via: chosen == .home ? "hub" : (chosen != nil ? "this-device" : nil),
            reason: chosen != nil ? (chosen == order[0] ? "primary" : "fallback") : "none-available")

        var mode = role.rawValue
        if role == .connected && !hubReachable {
            let localOk = order.contains { $0 != .home && usable($0) }
            mode = localOk ? "local-fallback" : "read-only"
        }
        let queueWrites = mode == "local-fallback" || mode == "read-only"

        let syncItems = profile.sync.enabledItems
        let hubServesBrain = role == .hub && remote && order.contains { $0 != .home && usable($0) }
        let syncServer = role == .hub && remote && !syncItems.isEmpty
        let syncClient = role == .connected && hubReachable && !syncItems.isEmpty
        let pcManager = profile.pcManagerEnabled && c.os == "win32"
        let nearby = tsUsable || lanUsable
        let services: [String: Bool] = [
            "syncServer": syncServer,
            "syncClient": syncClient,
            "homeBrainServer": hubServesBrain,
            "homeBrainClient": role == .connected && hubReachable && order.contains(.home),
            "localModel": order.contains(.local) && profile.brain.localModelEnabled && capable && localAllowedNow,
            "claudeCli": order.contains(.claudeCLI) && usable(.claudeCLI),
            "ownKeyBrain": order.contains(.ownKey) && usable(.ownKey),
            "nearby": nearby,
            "pcManager": pcManager,
            "gameModeWatcher": profile.gameMode != .ignore,
            "updater": true,
            "logRotation": profile.privacy.logDays > 0,
        ]

        // Listeners: never all interfaces. Loopback always; remote binds only on an allowed, up transport.
        var listeners = [SetupListener(name: "local-api", bind: "loopback")]
        var remoteBinds: [String] = []
        if tsUsable { remoteBinds.append("tailscale") }
        if lanUsable { remoteBinds.append("lan") }
        if role == .hub && remote {
            for b in remoteBinds {
                listeners.append(SetupListener(name: "pairing", bind: b))
                if syncServer { listeners.append(SetupListener(name: "sync", bind: b)) }
                if hubServesBrain { listeners.append(SetupListener(name: "home-brain", bind: b)) }
            }
        }
        if nearby && profile.transports.lan && lanUsable { listeners.append(SetupListener(name: "nearby", bind: "lan")) }

        var hidden: [String] = []
        if role != .hub { hidden += ["hub-admin", "home-brain-status"] }
        if role == .standalone { hidden += ["sync-settings", "peer-list"] }
        if !order.contains(.claudeCLI) { hidden.append("claude-login") }
        if !order.contains(.ownKey) { hidden.append("api-key") }
        if !profile.brain.localModelEnabled { hidden.append("local-model-picker") }
        if !pcManager { hidden.append("pc-manager") }
        if profile.gameMode == .ignore { hidden.append("game-mode-status") }
        if !profile.sync.personality { hidden.append("personality-sync") }

        // Cards, in the spec order: add_model, add_tailscale, add_voice, paused_game_mode, then extras.
        if chosen == nil && !(role == .connected && order.contains(.home) && hubBrainOk) { cards.append("add_model") }
        if !tsUsable && !lanUsable { cards.append("add_tailscale") }
        if !c.hasVoice { cards.append("add_voice") }
        if localHeld && profile.brain.localModelEnabled { cards.append("paused_game_mode") }
        if role == .connected && !hubReachable { cards.append("hub_offline") }
        if order.contains(.claudeCLI) && !c.claudeCliLoggedIn { cards.append("claude_login") }
        if order.contains(.ownKey) && !c.keyPresent { cards.append("add_key") }
        if profile.brain.localModelEnabled && !capable { cards.append("low_hardware") }
        if profile.brain.localModelEnabled && capable && (profile.brain.localModel ?? "").isEmpty { cards.append("pick_model") }
        if conflicts.contains(where: { $0.severity == .error }) { cards.append("fix_setup_conflict") }

        let personality: String
        if !profile.sync.personality { personality = role == .connected ? "ask-hub" : "local" }
        else { personality = role == .standalone ? "local" : (role == .hub ? "hub-source" : "synced") }

        if role == .hub && order[0] == .home { warnings.append("home brain is meaningless on a hub; using fallback") }
        if c.gameModeActive && localHeld { warnings.append("game mode \(gm.rawValue): local model stopped, cloud or hub chat still available") }

        let syncActive = syncServer || syncClient
        return SetupDecision(mode: mode, queueWrites: queueWrites, localAiHeld: localHeld, services: services, listeners: listeners, hidden: hidden, cards: cards,
                             brain: brain, sync: SetupDecision.Sync(items: syncActive ? syncItems : [], active: syncActive),
                             personality: personality, hubReachable: hubReachable, conflicts: conflicts, warnings: warnings)
    }
}
