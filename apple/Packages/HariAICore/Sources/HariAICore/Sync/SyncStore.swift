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
    /// "wipe" or "unpair" while a notice is waiting to be delivered.
    public var pending: String?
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
    public private(set) var state: SyncState

    public init(dir: URL, deviceName: String?, secrets: SecretStore, now: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 * 1000 }) {
        self.dir = dir; self.secrets = secrets; self.now = now
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dec = JSONDecoder()
        if let d = try? Data(contentsOf: dir.appendingPathComponent("peers.json")), let s = try? dec.decode(StoredSync.self, from: d) {
            data = s
        } else {
            let id = SyncCrypto.hex(SyncCrypto.randomBytes(16))
            data = StoredSync(selfID: id, selfName: deviceName ?? "HariAI-\(id.prefix(4))")
        }
        if let d = try? Data(contentsOf: dir.appendingPathComponent("state.json")), let s = try? dec.decode(SyncState.self, from: d) {
            state = s
        } else {
            state = SyncState()
        }
        if let n = deviceName, n != data.selfName { data.selfName = n }
        saveData()
        pruneTombstones()
    }

    // MARK: identity and role

    public var selfID: String { data.selfID }
    public var selfName: String { data.selfName }
    public var roleSetting: RoleSetting { data.roleSetting }

    public func setRoleSetting(_ s: RoleSetting) { data.roleSetting = s; saveData() }
    public func setAutoRole(_ r: DeviceRole) { data.roleAuto = r; saveData() }
    public var autoRole: DeviceRole { data.roleAuto }

    public func role(hubNames: [String]) -> DeviceRole {
        Roles.effective(setting: data.roleSetting, auto: data.roleAuto, deviceName: data.selfName, hubNames: hubNames)
    }

    // MARK: peers

    /// Peers with a queued wipe/unpair notice are hidden: they are no longer paired.
    public func listPeers() -> [PeerRecord] { data.peers.values.filter { $0.pending == nil }.sorted { $0.name < $1.name } }
    public func pendingPeers() -> [PeerRecord] { data.peers.values.filter { $0.pending != nil } }
    public func peer(_ id: String) -> PeerRecord? { data.peers[id] }

    public func pairKey(_ id: String) -> Data? {
        guard let s = (try? secrets.get(Self.keyPrefix + id)) ?? nil else { return nil }
        return Data(base64Encoded: s)
    }

    public func addPeer(_ p: PeerRecord, pairKey: Data) throws {
        try secrets.set(Self.keyPrefix + p.id, value: pairKey.base64EncodedString())
        data.peers[p.id] = p
        saveData()
    }

    public func updatePeer(_ id: String, _ change: (inout PeerRecord) -> Void) {
        guard var p = data.peers[id] else { return }
        change(&p)
        data.peers[id] = p
        saveData()
    }

    public func setPending(_ id: String, _ kind: String) { updatePeer(id) { $0.pending = kind } }

    public func removePeer(_ id: String) {
        data.peers[id] = nil
        saveData()
        try? secrets.delete(Self.keyPrefix + id)
        try? FileManager.default.removeItem(at: baseFile(id))
    }

    public func forgetAll() {
        for id in Array(data.peers.keys) { removePeer(id) }
        state = SyncState()
        saveState()
    }

    // MARK: per-peer base (path -> hash at the last good sync)

    private func baseFile(_ id: String) -> URL {
        let safe = id.filter { "0123456789abcdef".contains($0) }
        return dir.appendingPathComponent("base-\(safe).json")
    }

    public func base(_ id: String) -> [String: String] {
        guard let d = try? Data(contentsOf: baseFile(id)) else { return [:] }
        return (try? JSONDecoder().decode([String: String].self, from: d)) ?? [:]
    }

    public func setBase(_ id: String, _ b: [String: String]) {
        if let d = try? JSONEncoder().encode(b) { try? d.write(to: baseFile(id), options: .atomic) }
    }

    // MARK: tombstones (deletes travel to the other devices; items go to Trash, never destroyed)

    public static let tombstoneTTL: Double = 90 * 24 * 3600 * 1000
    static let maxTombstones = 20000

    public func mutateState(_ change: (inout SyncState) -> Void) { change(&state); saveState() }

    public func activeNoteTomb(_ p: String) -> Tombstone? { state.notes[p].flatMap { $0.isActive ? $0 : nil } }
    public func activeFactTomb(_ k: String) -> Tombstone? { state.memory[k].flatMap { $0.isActive ? $0 : nil } }

    public func markNoteDeleted(_ p: String, hash: String) { state.notes[p] = Tombstone(d: now(), r: 0, h: hash) }
    public func markFactDeleted(_ k: String) { state.memory[k] = Tombstone(d: now(), r: 0) }

    public func revoke(notes p: String) { if var t = state.notes[p] { t.r = max(now(), t.d + 1); state.notes[p] = t } }
    public func revoke(fact k: String) { if var t = state.memory[k] { t.r = max(now(), t.d + 1); state.memory[k] = t } }

    public func exportTombs() -> JSONValue {
        pruneTombstones()
        let enc: ([String: Tombstone]) -> JSONValue = { (try? JSONValue.from($0)) ?? .object([:]) }
        return .object(["notes": enc(state.notes), "memory": enc(state.memory)])
    }

    /// Never trust a peer: check shape, bound the size and the clock values.
    public func mergeInTombs(_ remote: JSONValue?) {
        guard let remote, remote.object != nil else { return }
        let horizon = now() + 24 * 3600 * 1000
        var n = state.notes.count + state.memory.count
        for kind in ["notes", "memory"] {
            for (k, v) in remote[kind]?.object ?? [:] {
                n += 1
                if n > Self.maxTombstones { return }
                let badKey: Bool = (kind == "notes") ? (NoteRules.safeRelPath(k) == nil) : (k.isEmpty || k.count > 600)
                if badKey { continue }
                guard let d = v["d"]?.number, d >= 0, d <= horizon else { continue }
                let r = v["r"]?.number ?? 0
                guard r >= 0, r <= horizon else { continue }
                var h = v["h"]?.string ?? ""
                if h.count != 64 || !h.allSatisfy({ "0123456789abcdef".contains($0) }) { h = "" }
                if kind == "notes" {
                    if var cur = state.notes[k] {
                        if d > cur.d { cur.d = d.rounded(.down); if !h.isEmpty { cur.h = h } }
                        cur.r = max(cur.r, r.rounded(.down))
                        state.notes[k] = cur
                    } else { state.notes[k] = Tombstone(d: d.rounded(.down), r: r.rounded(.down), h: h) }
                } else {
                    if var cur = state.memory[k] {
                        if d > cur.d { cur.d = d.rounded(.down) }
                        cur.r = max(cur.r, r.rounded(.down))
                        state.memory[k] = cur
                    } else { state.memory[k] = Tombstone(d: d.rounded(.down), r: r.rounded(.down)) }
                }
            }
        }
    }

    func pruneTombstones() {
        let cutoff = now() - Self.tombstoneTTL
        state.notes = state.notes.filter { max($0.value.d, $0.value.r) >= cutoff }
        state.memory = state.memory.filter { max($0.value.d, $0.value.r) >= cutoff }
        state.trashFacts = state.trashFacts.filter { $0.deletedAt >= cutoff }
        saveState()
    }

    public func trashFact(_ e: MemoryEntry) {
        state.trashFacts.append(TrashedFact(fact: e.fact, source: e.source.rawValue, date: e.date, deletedAt: now()))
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

    public func wipeTrash() { try? FileManager.default.removeItem(at: dir.appendingPathComponent("trash")) }

    public func save() { saveState() }

    // MARK: persistence

    private func saveData() {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let d = try? enc.encode(data) { try? d.write(to: dir.appendingPathComponent("peers.json"), options: .atomic) }
    }

    private func saveState() {
        if let d = try? JSONEncoder().encode(state) { try? d.write(to: dir.appendingPathComponent("state.json"), options: .atomic) }
    }
}
