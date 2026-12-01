// Built by Hari - MIT License
import Foundation
import HariAICore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Fetches one snapshot of the PC. Implemented over HTTP below; tests use a closure.
public protocol PCStatsProvider: Sendable {
    func fetchStats() async throws -> PCHubSnapshot
}

public enum PCStatsError: Error, Equatable { case badStatus(Int), notASnapshot, unavailable }

public struct ClosurePCStatsProvider: PCStatsProvider {
    public var fetch: @Sendable () async throws -> PCHubSnapshot
    public init(_ fetch: @escaping @Sendable () async throws -> PCHubSnapshot) { self.fetch = fetch }
    public func fetchStats() async throws -> PCHubSnapshot { try await fetch() }
}

#if canImport(FoundationNetworking) || os(macOS) || os(iOS)
/// GET {baseURL}/stats with a 5 s timeout. The base URL (PC or Mac hub) is injected; nothing is hard-coded.
public struct HTTPPCStatsProvider: PCStatsProvider, @unchecked Sendable {
    public let baseURL: URL
    public let timeout: TimeInterval
    private let session: URLSession
    public init(baseURL: URL, timeout: TimeInterval = 5, session: URLSession = .shared) {
        self.baseURL = baseURL; self.timeout = timeout; self.session = session
    }
    public var statsURL: URL { baseURL.appendingPathComponent("stats") }

    public func fetchStats() async throws -> PCHubSnapshot {
        var req = URLRequest(url: statsURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response): (Data, URLResponse) = try await withCheckedThrowingContinuation { cont in
            session.dataTask(with: req) { data, response, error in
                if let error { cont.resume(throwing: error) }
                else if let data, let response { cont.resume(returning: (data, response)) }
                else { cont.resume(throwing: PCStatsError.unavailable) }
            }.resume()
        }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) { throw PCStatsError.badStatus(http.statusCode) }
        guard let snap = PCHubSnapshot.decode(data) else { throw PCStatsError.notASnapshot }
        return snap
    }
}
#endif

/// Holds the latest PC snapshot and serves it to the dock. Poll `refresh` about every 2 s.
public final class PCStatsFeed: DockPCStatsProvider, @unchecked Sendable {
    private let provider: PCStatsProvider
    private let deviceID: String
    private let name: String
    private let clock: @Sendable () -> Date
    private let lock = NSLock()
    private var latest: PCHubSnapshot?
    private var receivedAt: Date?

    public init(provider: PCStatsProvider, deviceID: String = "pc", name: String = "PC", clock: @escaping @Sendable () -> Date = { Date() }) {
        self.provider = provider; self.deviceID = deviceID; self.name = name; self.clock = clock
    }

    /// Fetch once. Returns the sample for `DockScreenHub.ingestPC`, or nil when the fetch failed or the data is already
    /// older than 15 s (then call `pcLost()` once `isOffline()` is true). A failed fetch keeps the last snapshot, which then ages out.
    @discardableResult
    public func refresh() async -> MonitorPCSample? {
        guard let snap = try? await provider.fetchStats() else { return nil }
        let now = clock()
        lock.lock(); latest = snap; receivedAt = now; lock.unlock()
        let stats = snap.dockStats(deviceID: deviceID, name: name, receivedAt: now, now: now)
        return stats.link == .live ? snap.monitorSample() : nil
    }

    /// For tests and for pushing a snapshot some other way (for example a stream).
    public func ingest(_ snap: PCHubSnapshot, receivedAt: Date) {
        lock.lock(); latest = snap; self.receivedAt = receivedAt; lock.unlock()
    }

    public func isOffline() -> Bool { pcStats().first?.link != .live }

    /// Never fetched reads "Connecting"; older than 15 s reads "PC offline".
    public func pcStats() -> [DockPCStats] {
        lock.lock(); let snap = latest, at = receivedAt; lock.unlock()
        guard let snap, let at else { return [DockPCStats(deviceID: deviceID, name: name, link: .connecting)] }
        return [snap.dockStats(deviceID: deviceID, name: name, receivedAt: at, now: clock())]
    }
}
