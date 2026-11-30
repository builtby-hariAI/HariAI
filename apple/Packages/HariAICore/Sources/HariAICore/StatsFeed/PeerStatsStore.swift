// Built by Hari - MIT License
import Foundation
#if canImport(Combine)
import Combine
#endif

/// Connection health of one PC's feed, as the dock shows it.
public enum StatsLink: Equatable, Sendable {
    case connecting                 // subscribed, no snapshot yet
    case live
    case stale                      // 2 intervals without a snapshot
    case offline                    // 60 s without a snapshot, or the session ended
    case refused(StatsRefusal)      // PC said no (disabled, not_connected, busy, bad_request)
    case ended(StatsEndReason)      // PC closed the feed (sleep, unsub, ...)
}

/// What the dock binds to for one PC.
public struct DeviceStats: Equatable, Sendable {
    public var deviceID: String
    public var link: StatsLink = .connecting
    public var mode: StatsMode = .live
    public var latest: PeerStats?       // last snapshot, kept while stale/offline so the UI can dim it
    public var receivedAt: Date?        // hub clock at arrival (PC clocks differ)
    public var intervalMs: Int?
    public var pcmPresent: Bool?        // nil until the PC says
    public var gaming: Bool? { latest?.gaming }
    public var gameMode: Bool? { latest?.gameMode }
    public var game: String? { latest?.game }
}

/// Current stats per device. On Apple it is an ObservableObject (objectWillChange fires before each change; receive
/// on the main queue in the UI). Elsewhere it is a plain thread-safe class so tests run on Windows.
public final class PeerStatsStore: @unchecked Sendable {
    private let lock = NSLock()
    private var map: [String: DeviceStats] = [:]
    public var onChange: (@Sendable () -> Void)?
    #if canImport(Combine)
    public let objectWillChange = ObservableObjectPublisher()
    #endif

    public init() {}

    public var devices: [String: DeviceStats] { lock.lock(); defer { lock.unlock() }; return map }
    public func device(_ id: String) -> DeviceStats? { lock.lock(); defer { lock.unlock() }; return map[id] }

    /// Mutates under the lock; announces the change (main queue for SwiftUI) only when something really changed.
    func update(_ id: String, _ f: (inout DeviceStats) -> Void) {
        lock.lock()
        var d = map[id] ?? DeviceStats(deviceID: id)
        let before = map[id]
        f(&d)
        map[id] = d
        lock.unlock()
        if before != d { announce() }
    }

    func remove(_ id: String) {
        lock.lock(); let had = map.removeValue(forKey: id) != nil; lock.unlock()
        if had { announce() }
    }

    private func announce() {
        #if canImport(Combine)
        let publisher = objectWillChange
        if Thread.isMainThread { publisher.send() } else { DispatchQueue.main.async { publisher.send() } }
        #endif
        onChange?()
    }
}

#if canImport(Combine)
extension PeerStatsStore: ObservableObject {}
#endif
