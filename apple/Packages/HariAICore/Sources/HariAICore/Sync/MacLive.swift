// Built by Hari - MIT License
import Foundation

/// Decisions the Mac app needs for a live cross-device run, kept here so they are testable without the app.
public enum MacLive {
    /// What this device says on `/api/hello`: standalone until devices are on, then its real sync role.
    public static func helloRole(devicesEnabled: Bool, role: DeviceRole) -> HubHelloInfo.Role {
        guard devicesEnabled else { return .standalone }
        return role == .hub ? .hub : .satellite
    }

    /// Tombstones, wipe and unpair notices: on for hub and connected roles, off for standalone (same as Windows).
    public static func syncExtensions(_ role: HubHelloInfo.Role) -> Bool { role != .standalone }

    /// Brain order on a Mac: this Mac's own brain (Claude Code CLI, "cloud") first. A satellite asks its hub first.
    /// The local model is only in the list when the owner enabled it, so nothing starts Ollama by default.
    public static func brainOrder(role: DeviceRole?, localEnabled: Bool, phone: Bool = false) -> [RouteTarget] {
        var o: [RouteTarget] = (phone || role == .satellite) ? [.home, .cloud] : [.cloud]
        if localEnabled { o.append(.local) }
        return o
    }

    /// The brain a hub serves to its satellites: Claude CLI, else the local model only when enabled. nil if neither.
    public static func servingBrain(cloud: Brain?, local: Brain?, localEnabled: Bool) -> Brain? {
        cloud ?? (localEnabled ? local : nil)
    }
}

/// The Mac app's `HubHost`: real role and display name for the hello hint, plus the app's game mode and audit sink.
public struct AppHubHost: HubHost {
    public let appVersion: String
    private let hello: @Sendable () async -> HubHelloInfo
    private let game: @Sendable () async -> Bool
    private let auditSink: @Sendable (_ action: String, _ target: String, _ result: String, _ deviceID: String) async -> Void
    private let open: @Sendable () async -> Bool

    public init(appVersion: String, hello: @escaping @Sendable () async -> HubHelloInfo,
                isGameMode: @escaping @Sendable () async -> Bool = { false },
                isAppOpen: @escaping @Sendable () async -> Bool = { true },
                audit: @escaping @Sendable (_ action: String, _ target: String, _ result: String, _ deviceID: String) async -> Void = { _, _, _, _ in }) {
        self.appVersion = appVersion; self.hello = hello; self.game = isGameMode; self.open = isAppOpen; self.auditSink = audit
    }
    public func isAppOpen() async -> Bool { await open() }
    public func isGameMode() async -> Bool { await game() }
    public func helloInfo() async -> HubHelloInfo { await hello() }
    public func features() async -> [String] { ["brain", "memory", "notes", "settings"] }
    public func audit(action: String, target: String, result: String, deviceID: String) async {
        await auditSink(action, target, result, deviceID)
    }
}

/// Keeps one stats subscription per paired PC. `reconcile` is called whenever the peer list changes.
public actor StatsWiring {
    public nonisolated let manager: StatsManager
    private let open: @Sendable (String) async throws -> StatsSession
    private let clock: @Sendable () -> Date
    private var lastTry: [String: Date] = [:]
    public static let retryAfter: TimeInterval = 30

    public init(manager: StatsManager = StatsManager(), clock: @escaping @Sendable () -> Date = { Date() },
                open: @escaping @Sendable (String) async throws -> StatsSession) {
        self.manager = manager; self.clock = clock; self.open = open
    }

    public nonisolated var store: PeerStatsStore { manager.store }

    private static func isDead(_ link: StatsLink?) -> Bool {
        switch link {
        case .offline?, .ended?, .refused?: return true
        default: return false
        }
    }

    /// Only a hub subscribes (satellites do not collect stats). Subscribes to every non-hub peer with an address, drops peers
    /// that are gone, and retries a dead link at most every 30 s.
    public func reconcile(peers: [PeerRecord], myRole: DeviceRole) async {
        let wanted = myRole == .hub ? peers.filter { $0.role != .hub && $0.host != nil && $0.pending == nil } : []
        let ids = Set(wanted.map { $0.id })
        for id in await manager.connectedDevices() where !ids.contains(id) { await manager.deviceDisconnected(id); lastTry[id] = nil }
        for p in wanted {
            let connected = await manager.connectedDevices().contains(p.id)
            if connected && !Self.isDead(manager.store.device(p.id)?.link) { continue }
            let now = clock()
            if let t = lastTry[p.id], now.timeIntervalSince(t) < Self.retryAfter { continue }
            lastTry[p.id] = now
            guard let session = try? await open(p.id) else { continue }
            await manager.deviceConnected(p.id, session: session)
        }
    }

    public func stopAll() async {
        for id in await manager.connectedDevices() { await manager.deviceDisconnected(id) }
        lastTry = [:]
    }
}
