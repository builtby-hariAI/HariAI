// Built by Hari - MIT License
import Foundation
#if canImport(Network)
import Network
#endif

public enum RouteTarget: String, Sendable, Equatable, Hashable, CaseIterable { case cloud, home, local }

public enum RouteMode: String, Codable, Sendable, CaseIterable {
    case auto, alwaysCloud, alwaysHome, alwaysLocal

    var forcedTarget: RouteTarget? {
        switch self {
        case .auto: return nil
        case .alwaysCloud: return .cloud
        case .alwaysHome: return .home
        case .alwaysLocal: return .local
        }
    }
}

public enum RouterEvent: Sendable, Equatable {
    /// Which brain is answering. Drives the Claude / Home / Local badge.
    case route(RouteTarget, brainID: String)
    case token(String)
    /// The first brain failed mid-answer. Drop the partial text; the next brain starts over.
    case failover(from: RouteTarget, to: RouteTarget)
    case done
}

/// Chooses a brain per message and recovers from failures.
///  - States per target: up or down. A down target needs two probes in a row to come back.
///  - Failover happens at most once per message (partial text is dropped, the reply restarts on the next brain).
///  - In a forced mode (always cloud / home / local) there is no failover.
public actor BrainRouter {
    public struct Health: Sendable, Equatable {
        public var up = true
        public var passes = 0
    }

    private var brains: [RouteTarget: Brain]
    private var order: [RouteTarget]
    public private(set) var mode: RouteMode
    public private(set) var health: [RouteTarget: Health] = [:]
    private var monitor: Task<Void, Never>?
    public let passesToRecover: Int

    /// Mac default order is cloud, home, local. Phones use `BrainRouter.phoneOrder`.
    public static let macOrder: [RouteTarget] = [.cloud, .home, .local]
    public static let phoneOrder: [RouteTarget] = [.home, .cloud, .local]

    public init(brains: [RouteTarget: Brain], order: [RouteTarget] = BrainRouter.macOrder,
                mode: RouteMode = .auto, passesToRecover: Int = 2) {
        self.brains = brains
        self.order = order
        self.mode = mode
        self.passesToRecover = passesToRecover
        for t in RouteTarget.allCases { health[t] = Health() }
    }

    // MARK: configuration

    public func setMode(_ m: RouteMode) { mode = m }
    public func setBrain(_ brain: Brain?, for target: RouteTarget) { brains[target] = brain }
    public func hasBrain(_ target: RouteTarget) -> Bool { brains[target] != nil }

    /// The target the next message would use, for the badge.
    public func currentTarget() -> RouteTarget? { candidates().first }

    // MARK: choosing

    private func candidates(excluding: Set<RouteTarget> = []) -> [RouteTarget] {
        if let forced = mode.forcedTarget { return brains[forced] != nil && !excluding.contains(forced) ? [forced] : [] }
        let present = order.filter { brains[$0] != nil && !excluding.contains($0) }
        let up = present.filter { health[$0]?.up ?? true }
        // If everything looks down the data may be stale, so try anyway in the usual order.
        return up.isEmpty ? present : up
    }

    private func markDown(_ t: RouteTarget) { health[t] = Health(up: false, passes: 0) }

    // MARK: answering

    /// `excluding`: targets that already failed for THIS user message (a multi-round tool loop passes them on, so the next
    /// round starts on the brain that answered). `allowFailover: false` once the message has used its one failover.
    public nonisolated func respond(_ request: BrainRequest, excluding: Set<RouteTarget> = [],
                                    allowFailover: Bool = true) -> AsyncThrowingStream<RouterEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task { await self.run(request, excluding, allowFailover, continuation) }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func run(_ request: BrainRequest, _ excluded: Set<RouteTarget>, _ allowFailover: Bool,
                     _ out: AsyncThrowingStream<RouterEvent, Error>.Continuation) async {
        guard let first = candidates(excluding: excluded).first, let firstBrain = brains[first] else {
            out.finish(throwing: BrainError.unavailable("No brain is available. Add Ollama, a Claude login or a paired hub."))
            return
        }
        do {
            try await attempt(firstBrain, first, request, out)
            out.yield(.done)
            out.finish()
            return
        } catch {
            if Task.isCancelled || error is CancellationError { out.finish(throwing: error); return }
            markDown(first)
            guard mode == .auto, allowFailover, let second = candidates(excluding: excluded.union([first])).first, let secondBrain = brains[second] else {
                out.finish(throwing: error)
                return
            }
            out.yield(.failover(from: first, to: second))
            do {
                try await attempt(secondBrain, second, request, out)
                out.yield(.done)
                out.finish()
            } catch {
                if !(Task.isCancelled || error is CancellationError) { markDown(second) }
                out.finish(throwing: error)
            }
        }
    }

    private func attempt(_ brain: Brain, _ target: RouteTarget, _ request: BrainRequest,
                         _ out: AsyncThrowingStream<RouterEvent, Error>.Continuation) async throws {
        out.yield(.route(target, brainID: brain.id))
        var any = false
        for try await chunk in brain.stream(request) {
            any = true
            out.yield(.token(chunk))
        }
        if !any { throw BrainError.emptyReply }
    }

    // MARK: probes

    /// Probe every brain once. Down brains need `passesToRecover` passing rounds in a row to come back.
    public func runProbeRound() async {
        let snapshot = brains
        let results = await withTaskGroup(of: (RouteTarget, Bool).self) { group -> [(RouteTarget, Bool)] in
            for (target, brain) in snapshot { group.addTask { (target, await brain.probe()) } }
            var all: [(RouteTarget, Bool)] = []
            for await r in group { all.append(r) }
            return all
        }
        for (target, ok) in results {
            var h = health[target] ?? Health()
            if ok {
                if h.up { h.passes = 0 }
                else {
                    h.passes += 1
                    if h.passes >= passesToRecover { h = Health(up: true, passes: 0) }
                }
            } else {
                h = Health(up: false, passes: 0)
            }
            health[target] = h
        }
    }

    /// Probe every `interval` seconds until stopped. `sleep` is injectable for tests.
    public func startMonitoring(interval: TimeInterval = 30,
                                sleep: @escaping @Sendable (TimeInterval) async -> Void = { seconds in _ = try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }) {
        monitor?.cancel()
        monitor = Task { [weak self] in
            while !Task.isCancelled {
                await self?.runProbeRound()
                await sleep(interval)
            }
        }
    }

    public func stopMonitoring() { monitor?.cancel(); monitor = nil }
}

#if canImport(Network)
/// Wi-Fi up does not mean internet up, so this only nudges the router to probe sooner.
public final class NetworkWatcher: @unchecked Sendable {
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "hariai.network")

    public init() {}

    public func start(onChange: @escaping @Sendable () -> Void) {
        monitor.pathUpdateHandler = { _ in onChange() }
        monitor.start(queue: queue)
    }

    public func stop() { monitor.cancel() }
}
#endif
