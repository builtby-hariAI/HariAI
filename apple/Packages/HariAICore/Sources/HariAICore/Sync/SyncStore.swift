// Built by Hari - MIT License
import Foundation

public enum DeviceRole: String, Codable, Sendable { case hub, satellite }
public enum RoleSetting: String, Codable, Sendable { case auto, hub, satellite }

/// Hub holds the sensitive data (memory, notes, history) and serves the home brain. Satellites cache what they need.
/// For the owner this is usually their Mac; for a friend, their own PC is the hub.
public enum Roles {
    public static func effective(setting: RoleSetting, auto: DeviceRole, deviceName: String, hubNames: [String]) -> DeviceRole {
        if setting == .hub { return .hub }
        if setting == .satellite { return .satellite }
        let n = deviceName.lowercased()
        if hubNames.contains(where: { !$0.isEmpty && n.contains($0.lowercased()) }) { return .hub }
        return auto == .satellite ? .satellite : .hub
    }

    /// Sensitive data never flows satellite to satellite.
    public static func sensitiveAllowed(me: DeviceRole, peer: DeviceRole) -> Bool { !(me == .satellite && peer == .satellite) }

    /// The pure rule as the Node side states it (an unknown peer role passes it). `SyncService.plan` is stricter on purpose:
    /// it sends nothing sensitive to a peer whose role was never recorded.
    public static func sensitiveAllowed(me: DeviceRole, peer: DeviceRole?) -> Bool { !(me == .satellite && peer == .satellite) }
}

/// Device names are cleaned the same way on every platform: ASCII word characters, space, dot and dash, 40 characters
/// (Node: `replace(/[^\w .-]/g, '').slice(0, 40)`). Conflict-copy names are built from the cleaned name on BOTH devices.
public enum DeviceNames {
    private static let allowed: Set<Unicode.Scalar> = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_ .-".unicodeScalars)

    public static func clean(_ s: String?) -> String {
        let t = String(String.UnicodeScalarView((s ?? "device").unicodeScalars.filter { allowed.contains($0) }.prefix(40)))
        return t.isEmpty ? "device" : t
    }
}

public struct PeerRecord: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var host: String?
    public var port: Int?
    public var pairedAt: String
    public var lastSync: String?
    public var role: DeviceRole?
    public var caps: [String]
    /// "wipe" or "unpair" while a notice is waiting to be delivered (spec addition, only with `Config.extensions`).
    public var pending: String?
    /// The peer's protocol version as we learned it (a v2 pairing, a caps exchange, or a received v2 offer). nil = unknown = v1.
    public var proto: Int?
    /// When the pending notice was queued (ISO 8601), for the "waiting to be wiped" list.
    public var pendingSince: String?
}

/// A wipe or unpair notice that has not been delivered yet (protocol v2: a wipe stays queued until delivered or cancelled).
public struct PendingNotice: Equatable, Sendable {
    public var id: String
    public var name: String
    public var kind: String
    public var since: String?
    public var hasAddress: Bool
}

/// A fact deleted from memory.md, kept in Trash for 90 days.
public struct TrashedFact: Codable, Equatable, Sendable {
    public var fact: String
    public var source: String
    public var date: String
    public var deletedAt: Double
}

public struct SyncState: Codable, Equatable, Sendable {
    public var notes: [String: Tombstone] = [:]
    public var memory: [String: Tombstone] = [:]
    public var seenNotes: [String: String] = [:]
    public var seenFacts: [String] = []
    public var trashFacts: [TrashedFact] = []
}

private struct StoredSync: Codable {
    var selfID: String
    var selfName: String
    var roleSetting: RoleSetting = .auto
    var roleAuto: DeviceRole = .hub
    var peers: [String: PeerRecord] = [:]
}

/// Device identity, paired peers, per-peer sync base and tombstones, in <app support>/sync/.
/// Pair keys are in the Keychain (SecretStore), never in these files. Nothing here is synced.
public final class SyncStore: @unchecked Sendable {
    public static let keyPrefix = "pair:"

    private let dir: URL
    private let secrets: SecretStore
    private let now: @Sendable () -> Double
    private var data: StoredSync
    private var _state: SyncState
    /// Every public member takes this lock: the app (main thread) and the SyncService actor share one store.
    private let lock = NSRecursiveLock()
    private func locked<T>(_ body: () throws -> T) rethrows -> T { lock.lock(); defer { lock.unlock() }; return try body() }

    public var state: SyncState { locked { _state } }

    public init(dir: URL, deviceName: String?, secrets: SecretStore, now: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 * 1000 }) {
        self.dir = dir; self.secrets = secrets; self.now = now
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dec = JSONDecoder()
        if let d = try? Data(contentsOf: dir.appendingPathComponent("peers.json")), let s = try? dec.decode(StoredSync.self, from: d) {
            data = s
        } else {
            let id = SyncCrypto.hex(SyncCrypto.randomBytes(16))
            data = StoredSync(selfID: id, selfName: DeviceNames.clean(deviceName ?? "HariAI-\(id.prefix(4))"))
        }
        if let d = try? Data(contentsOf: dir.appendingPathComponent("state.json")), let s = try? dec.decode(SyncState.self, from: d) {
            _state = s
        } else {
            _state = SyncState()
        }
        if let n = deviceName { data.selfName = DeviceNames.clean(n) }
        data.selfName = DeviceNames.clean(data.selfName)
        saveData()
        pruneTombstones()
    }

    // MARK: identity and role

    public var selfID: String { locked { data.selfID } }
    public var selfName: String { locked { data.selfName } }
    public var roleSetting: RoleSetting { locked { data.roleSetting } }

    public func setRoleSetting(_ s: RoleSetting) { locked { data.roleSetting = s; saveData() } }
    public func setAutoRole(_ r: DeviceRole) { locked { data.roleAuto = r; saveData() } }
    public var autoRole: DeviceRole { locked { data.roleAuto } }

    public func role(hubNames: [String]) -> DeviceRole {
        locked { Roles.effective(setting: data.roleSetting, auto: data.roleAuto, deviceName: data.selfName, hubNames: hubNames) }
    }

    // MARK: peers

    /// Peers with a queued wipe/unpair notice are hidden: they are no longer paired.
    public func listPeers() -> [PeerRecord] { locked { data.peers.values.filter { $0.pending == nil }.sorted { $0.name < $1.name } } }
    public func pendingPeers() -> [PeerRecord] { locked { data.peers.values.filter { $0.pending != nil } } }
    public func peer(_ id: String) -> PeerRecord? { locked { data.peers[id] } }

    public func pairKey(_ id: String) -> Data? {
        guard let s = (try? secrets.get(Self.keyPrefix + id)) ?? nil else { return nil }
        return Data(base64Encoded: s)
    }

    public func addPeer(_ p: PeerRecord, pairKey: Data) throws {
        try locked {
            try secrets.set(Self.keyPrefix + p.id, value: pairKey.base64EncodedString())
            data.peers[p.id] = p
            saveData()
        }
    }

    public func updatePeer(_ id: String, _ change: (inout PeerRecord) -> Void) {
        locked {
            guard var p = data.peers[id] else { return }
            change(&p)
            data.peers[id] = p
            saveData()
        }
    }

    /// The peer's role is a LOCAL record, set when the user pairs (or changes it here). It is never read from a message.
    public func setPeerRole(_ id: String, _ role: DeviceRole?) { updatePeer(id) { $0.role = role } }

    public func setPending(_ id: String, _ kind: String) {
        updatePeer(id) { $0.pending = kind; if $0.pendingSince == nil { $0.pendingSince = TimeStamp.now() } }
    }

    /// Queued wipe/unpair notices, for the Settings list. A wipe stays here until it is delivered or the person cancels it.
    public func pendingList() -> [PendingNotice] {
        pendingPeers().sorted { $0.name < $1.name }.compactMap { p in
            p.pending.map { PendingNotice(id: p.id, name: p.name, kind: $0, since: p.pendingSince, hasAddress: p.host != nil && p.port != nil) }
        }
    }

    /// Where this store keeps its files (the protocol v2 sidecars live next to them).
    public var directory: URL { dir }
    public func nowMs() -> Double { now() }

    public func removePeer(_ id: String) {
        locked {
            data.peers[id] = nil
            saveData()
            try? secrets.delete(Self.keyPrefix + id)
            try? FileManager.default.removeItem(at: baseFile(id))   // our own bookkeeping file, not user data
        }
    }

    public func forgetAll() {
        locked {
            for id in Array(data.peers.keys) { removePeer(id) }
            _state = SyncState()
            saveState()
        }
    }

    // MARK: per-peer base (path -> hash at the last good sync)

    private func baseFile(_ id: String) -> URL {
        let safe = id.filter { "0123456789abcdef".contains($0) }
        return dir.appendingPathComponent("base-\(safe).json")
    }

    public func base(_ id: String) -> [String: String] {
        locked {
            guard let d = try? Data(contentsOf: baseFile(id)) else { return [:] }
            return (try? JSONDecoder().decode([String: String].self, from: d)) ?? [:]
        }
    }

    public func setBase(_ id: String, _ b: [String: String]) {
        locked { if let d = try? JSONEncoder().encode(b) { try? d.write(to: baseFile(id), options: .atomic) } }
    }

    // MARK: tombstones (spec addition: only used when `SyncService.Config.extensions` is on)

    public static let tombstoneTTL: Double = 90 * 24 * 3600 * 1000
    static let maxTombstones = 20000
    /// One message may carry at most this many tombstones (notes + facts together). The rest are ignored.
    public static let maxTombstonesPerMessage = 500

    public func mutateState(_ change: (inout SyncState) -> Void) { locked { change(&_state); saveState() } }

    public func activeNoteTomb(_ p: String) -> Tombstone? { locked { _state.notes[p].flatMap { $0.isActive ? $0 : nil } } }
    public func activeFactTomb(_ k: String) -> Tombstone? { locked { _state.memory[k].flatMap { $0.isActive ? $0 : nil } } }

    public func markNoteDeleted(_ p: String, hash: String) { locked { _state.notes[p] = Tombstone(d: now(), r: 0, h: hash) } }
    public func markFactDeleted(_ k: String) { locked { _state.memory[k] = Tombstone(d: now(), r: 0) } }

    public func revoke(notes p: String) { locked { if var t = _state.notes[p] { t.r = max(now(), t.d + 1); _state.notes[p] = t } } }
    public func revoke(fact k: String) { locked { if var t = _state.memory[k] { t.r = max(now(), t.d + 1); _state.memory[k] = t } } }

    /// The note tombstones (pruned), for the paged v2 list.
    public func noteTombstones() -> [String: Tombstone] { locked { pruneTombstones(); return _state.notes } }

    public func exportTombs() -> JSONValue {
        locked {
            pruneTombstones()
            let enc: ([String: Tombstone]) -> JSONValue = { (try? JSONValue.from($0)) ?? .object([:]) }
            return .object(["notes": enc(_state.notes), "memory": enc(_state.memory)])
        }
    }

    /// Never trust a peer: check shape, bound the size (per message and in total) and the clock values.
    public func mergeInTombs(_ remote: JSONValue?) {
        guard let remote, remote.object != nil else { return }
        locked {
            let horizon = now() + 24 * 3600 * 1000
            var total = _state.notes.count + _state.memory.count
            var seen = 0
            for kind in ["notes", "memory"] {
                for (k, v) in (remote[kind]?.object ?? [:]).sorted(by: { $0.key.jsLess(than: $1.key) }) {
                    seen += 1
                    if seen > Self.maxTombstonesPerMessage { return }
                    let badKey: Bool = (kind == "notes") ? (NoteRules.safeRelPath(k) == nil) : (k.isEmpty || k.count > 600)
                    if badKey { continue }
                    guard let d = v["d"]?.number, d >= 0, d <= horizon else { continue }
                    let r = v["r"]?.number ?? 0
                    guard r >= 0, r <= horizon else { continue }
                    var h = v["h"]?.string ?? ""
                    if h.count != 64 || !h.allSatisfy({ "0123456789abcdef".contains($0) }) { h = "" }
                    let known = kind == "notes" ? _state.notes[k] != nil : _state.memory[k] != nil
                    if !known { total += 1; if total > Self.maxTombstones { return } }
                    if kind == "notes" {
                        if var cur = _state.notes[k] {
                            if d > cur.d { cur.d = d.rounded(.down); if !h.isEmpty { cur.h = h } }
                            cur.r = max(cur.r, r.rounded(.down))
                            _state.notes[k] = cur
                        } else { _state.notes[k] = Tombstone(d: d.rounded(.down), r: r.rounded(.down), h: h) }
                    } else {
                        if var cur = _state.memory[k] {
                            if d > cur.d { cur.d = d.rounded(.down) }
                            cur.r = max(cur.r, r.rounded(.down))
                            _state.memory[k] = cur
                        } else { _state.memory[k] = Tombstone(d: d.rounded(.down), r: r.rounded(.down)) }
                    }
                }
            }
        }
    }

    func pruneTombstones() {
        locked {
            let cutoff = now() - Self.tombstoneTTL
            _state.notes = _state.notes.filter { max($0.value.d, $0.value.r) >= cutoff }
            _state.memory = _state.memory.filter { max($0.value.d, $0.value.r) >= cutoff }
            _state.trashFacts = _state.trashFacts.filter { $0.deletedAt >= cutoff }
            saveState()
        }
    }

    public func trashFact(_ e: MemoryEntry) {
        locked { _state.trashFacts.append(TrashedFact(fact: e.fact, source: e.source.rawValue, date: e.date, deletedAt: now())) }
    }

    /// Move a note to <sync>/trash/notes/<ms>/<path>. Never a permanent delete.
    public func trashNote(notesDir: URL, rel: String) {
        guard let safe = NoteRules.safeRelPath(rel) else { return }
        let fm = FileManager.default
        var src = notesDir
        var dest = dir.appendingPathComponent("trash/notes/\(Int64(now()))", isDirectory: true)
        for part in safe.components(separatedBy: "/") { src.appendPathComponent(part); dest.appendPathComponent(part) }
        try? fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        if (try? fm.moveItem(at: src, to: dest)) == nil {
            try? fm.copyItem(at: src, to: dest)
            #if canImport(Darwin)
            try? fm.trashItem(at: src, resultingItemURL: nil)
            #endif
            // Off Apple there is no trashItem: the copy above is kept and the source is left in place (never a permanent delete).
        }
    }

    /// Where a local wipe parks files when the system Trash is not available: <sync>/trash/wipe/<ms>/. Kept, never deleted.
    public func wipeParkingFolder() -> URL {
        let u = dir.appendingPathComponent("trash/wipe/\(Int64(now()))", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }

    /// Forget sync bookkeeping after a wipe. The Trash copies and the facts in Trash stay.
    public func resetStateKeepingTrash() {
        locked { let facts = _state.trashFacts; _state = SyncState(); _state.trashFacts = facts; saveState() }
    }

    public func save() { locked { saveState() } }

    // MARK: persistence

    private func saveData() {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let d = try? enc.encode(data) { try? d.write(to: dir.appendingPathComponent("peers.json"), options: .atomic) }
    }

    private func saveState() {
        if let d = try? JSONEncoder().encode(_state) { try? d.write(to: dir.appendingPathComponent("state.json"), options: .atomic) }
    }
}
