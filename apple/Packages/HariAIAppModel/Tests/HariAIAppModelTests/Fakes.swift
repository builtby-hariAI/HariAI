// Built by Hari - MIT License
import Foundation
import HariAICore
@testable import HariAIAppModel

/// A brain that replies from a script, or fails with a given error.
struct FakeBrain: Brain {
    var id = "fake"
    var kind: BrainKind = .home
    var chunks: [String] = []
    var error: Error?
    var up = true
    func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { c in
            for s in chunks { c.yield(s) }
            if let error { c.finish(throwing: error) } else { c.finish() }
        }
    }
    func probe() async -> Bool { up }
}

/// Records what it was asked and replays scripted events.
final class FakeRunner: ChatRunner, @unchecked Sendable {
    var events: [AgentLoop.Event] = []
    var error: Error?
    var delayForever = false
    private(set) var histories: [[ChatMessage]] = []
    private(set) var spokenFlags: [Bool] = []
    func run(history: [ChatMessage], spoken: Bool) async -> AsyncThrowingStream<AgentLoop.Event, Error> {
        histories.append(history); spokenFlags.append(spoken)
        let ev = events, err = error, hang = delayForever
        return AsyncThrowingStream { c in
            let t = Task {
                for e in ev { c.yield(e) }
                if hang { try? await Task.sleep(nanoseconds: 60_000_000_000) }
                if let err { c.finish(throwing: err) } else { c.finish() }
            }
            c.onTermination = { _ in t.cancel() }
        }
    }
}

final class FakeAuth: Authenticator, @unchecked Sendable {
    var can = true
    var result = true
    var calls = 0
    func canAuthenticate() -> Bool { can }
    func authenticate(reason: String) async -> Bool { calls += 1; return result }
}

final class FakeDeviceService: DeviceService, @unchecked Sendable {
    var enabled = false
    var list: [PeerRecord] = []
    var pairError: Error?
    var syncError: Error?
    private(set) var pairCalls: [(String, String)] = []
    var isEnabled: Bool { get async { enabled } }
    func setEnabled(_ on: Bool) async { enabled = on }
    func peers() async -> [PeerRecord] { list }
    func pair(host: String, code: String) async throws -> PeerRecord {
        pairCalls.append((host, code))
        if let pairError { throw pairError }
        let p = peer(id: "hub1", name: host, role: .hub)
        list.append(p)
        return p
    }
    func unpair(_ id: String) async { list.removeAll { $0.id == id } }
    func sync(peerID: String) async throws -> SyncService.Summary {
        if let syncError { throw syncError }
        var s = SyncService.Summary(); s.notesUpdated = 2; return s
    }
}

func peer(id: String, name: String, role: DeviceRole? = nil, caps: [String] = [], lastSync: String? = nil) -> PeerRecord {
    var o: [String: JSONValue] = ["id": .string(id), "name": .string(name), "pairedAt": .string("2026-11-30T10:00:00Z"),
                                  "caps": .array(caps.map { .string($0) })]
    if let lastSync { o["lastSync"] = .string(lastSync) }
    if let role { o["role"] = .string(role.rawValue) }
    let data = try! JSONValue.object(o).serialized()
    return try! JSONDecoder().decode(PeerRecord.self, from: data)
}

final class FakeControl: HubControl, @unchecked Sendable {
    var current = HubStats(cpuTempC: 61, gpuTempC: 72, cpuLoadPercent: 12, ramUsedPercent: 40, gameMode: false, openableApps: ["Steam", "Spotify"])
    var error: Error?
    private(set) var opened: [String] = []
    private(set) var gameModeRequests: [Bool] = []
    var gameModeAnswer: Bool?
    func stats(peerID: String) async throws -> HubStats { if let error { throw error }; return current }
    func setGameMode(peerID: String, on: Bool) async throws -> Bool {
        if let error { throw error }
        gameModeRequests.append(on)
        return gameModeAnswer ?? on
    }
    func openApp(peerID: String, name: String) async throws { if let error { throw error }; opened.append(name) }
}

final class FakeNotes: NoteSink, @unchecked Sendable {
    var saved: [(String, String?)] = []
    var fail = false
    func save(text: String, title: String?) throws -> String {
        if fail { throw NearbyError.unavailable }
        saved.append((text, title)); return "Quick note.md"
    }
}

final class FakeReminders: ReminderScheduler, @unchecked Sendable {
    var allowed = true
    var pending = 0
    var scheduled: [(String, Date)] = []
    func requestAuthorization() async -> Bool { allowed }
    func pendingCount() async -> Int { pending }
    func schedule(text: String, at date: Date) async throws { scheduled.append((text, date)) }
}

struct FakeNearby: NearbySending {
    var isAvailable = true
    var found: [NearbyPeerInfo] = [NearbyPeerInfo(id: "p1", name: "Mac mini", transport: .localSend)]
    var script: [NearbyProgress] = [.waitingForAccept, .sending(fraction: 0.5), .done]
    var error: Error?
    func peers() async -> [NearbyPeerInfo] { found }
    func send(_ files: [OutgoingFile], to peer: NearbyPeerInfo) -> AsyncThrowingStream<NearbyProgress, Error> {
        AsyncThrowingStream { c in
            for p in script { c.yield(p) }
            if let error { c.finish(throwing: error) } else { c.finish() }
        }
    }
}

/// Fixed clock for tests.
let t0 = Date(timeIntervalSince1970: 1_800_000_000)   // 2027-01-15 08:00:00 UTC
