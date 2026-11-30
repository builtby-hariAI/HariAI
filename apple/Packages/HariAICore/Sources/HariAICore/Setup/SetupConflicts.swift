// Built by Hari - MIT License
import Foundation

/// What another device advertises about itself (caps-r: role, who it treats as hub). Lenient on purpose: it comes off the network.
public struct SetupPeer: Equatable, Sendable {
    public var id: String?
    public var role: String?
    public var online: Bool?
    public var hubId: String?
    public var tailscaleName: String?
    public var lanAddress: String?
    /// Set on the hub peer: false when its brain is not serving.
    public var brainServing: Bool?
    public init(id: String? = nil, role: String? = nil, online: Bool? = nil, hubId: String? = nil, tailscaleName: String? = nil, lanAddress: String? = nil, brainServing: Bool? = nil) {
        self.id = id; self.role = role; self.online = online; self.hubId = hubId; self.tailscaleName = tailscaleName; self.lanAddress = lanAddress; self.brainServing = brainServing
    }
    public init?(json: JSONValue) {
        guard case .object(let o) = json else { return nil }
        id = o["id"]?.string; role = o["role"]?.string; online = o["online"]?.bool; hubId = o["hubId"]?.string
        tailscaleName = o["tailscaleName"]?.string; lanAddress = o["lanAddress"]?.string; brainServing = o["brainServing"]?.bool
    }
}

/// Live network facts for conflict detection. nil means "not specified" (LAN then counts as available, like the Node default).
public struct SetupNetContext: Equatable, Sendable {
    public var tailscaleUp: Bool?
    public var lanAvailable: Bool?
    public init(tailscaleUp: Bool? = nil, lanAvailable: Bool? = nil) { self.tailscaleUp = tailscaleUp; self.lanAvailable = lanAvailable }
}

public struct SetupConflict: Equatable, Sendable {
    public enum Severity: String, Sendable { case error, warn, info }
    public var code: String
    public var severity: Severity
    public var message: String
    /// Suggested fix action ids.
    public var fix: [String]
    public var json: JSONValue {
        .object(["code": .string(code), "severity": .string(severity.rawValue), "message": .string(message), "fix": .array(fix.map { .string($0) })])
    }
}

public enum SetupConflicts {
    /// Compares THIS device's profile with what peers advertise. Errors first, then warnings, then info; insertion order kept within a severity.
    public static func detect(_ profile: SetupProfile, peers: [SetupPeer] = [], ctx: SetupNetContext = SetupNetContext()) -> [SetupConflict] {
        var out: [SetupConflict] = []
        func add(_ code: String, _ sev: SetupConflict.Severity, _ msg: String, _ fix: [String] = []) { out.append(SetupConflict(code: code, severity: sev, message: msg, fix: fix)) }
        let selfId = profile.device.id
        let others = peers.filter { p in if let id = p.id, !id.isEmpty { return id != selfId } else { return false } }
        let hubPeers = others.filter { $0.role == "hub" }

        if profile.role == .hub && !hubPeers.isEmpty {
            add("two_hubs", .error, "This device and another device both think they are the hub.", ["make_this_connected", "keep_this_hub_and_demote_other"])
        } else if profile.role != .hub && hubPeers.count > 1 {
            add("two_hubs", .error, "More than one device on your network is acting as the hub.", ["pick_hub"])
        }

        if profile.role == .connected, let h = profile.hub {
            if let hub = others.first(where: { $0.id == h.id }) {
                if let r = hub.role, r != "hub" { add("hub_not_hub", .error, "The device chosen as hub is not acting as a hub.", ["pick_hub"]) }
                if hub.online == false { add("hub_offline", .warn, "The hub is offline.", ["use_local_fallback"]) }
            } else {
                add("hub_unknown", .warn, "The hub has not been seen yet.", ["wait_for_hub", "pick_hub"])
            }
            if others.contains(where: { $0.role == "connected" && ($0.hubId?.isEmpty == false) && $0.hubId != h.id }) {
                add("hub_disagreement", .warn, "Other connected devices point at a different hub.", ["pick_hub"])
            }
            let viaTs = !(h.tailscaleName ?? "").isEmpty && profile.transports.tailscale
            let viaLan = !(h.lanAddress ?? "").isEmpty && profile.transports.lan
            if !viaTs && !viaLan {
                add("transport_mismatch", .error, "The hub can only be reached over a transport that is turned off on this device.", ["enable_tailscale", "enable_lan"])
            }
        }

        if profile.role != .standalone {
            let tsUsable = profile.transports.tailscale && ctx.tailscaleUp == true
            let lanUsable = profile.transports.lan && ctx.lanAvailable != false
            if !tsUsable && !lanUsable { add("no_route", .warn, "No way to reach other devices right now (Tailscale is down and LAN is off).", ["start_tailscale", "enable_lan"]) }
        }
        return out.filter { $0.severity == .error } + out.filter { $0.severity == .warn } + out.filter { $0.severity == .info }
    }
}
