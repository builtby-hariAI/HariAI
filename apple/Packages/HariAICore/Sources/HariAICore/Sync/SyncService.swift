// Built by Hari - MIT License
import Foundation
#if canImport(Network)
import Network
#endif

/// Runs a closure at most once, from any thread. Used to settle a continuation exactly once.
final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    /// Returns true when this call ran the closure.
    @discardableResult
    func run(_ f: () -> Void) -> Bool { lock.lock(); let first = !done; done = true; lock.unlock(); if first { f() }; return first }
    var isDone: Bool { lock.lock(); defer { lock.unlock() }; return done }
}

/// Fails with SyncError.timeout when `op` takes longer than `seconds`. Unlike a task group the caller is not held up by `op`
/// itself: the late result is dropped.
func raceTimeout<T: Sendable>(_ seconds: TimeInterval, _ op: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<T, Error>) in
        let once = Once()
        Task { do { let v = try await op(); once.run { cont.resume(returning: v) } } catch { once.run { cont.resume(throwing: error) } } }
        Task { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)); once.run { cont.resume(throwing: SyncError.timeout) } }
    }
}

/// What a paired device answers to `caps` (spec: device-roles.md, messages.schema.json `caps-r`).
public struct DeviceCaps: Equatable, Sendable {
    public var spec: Int
    public var role: String
    public var appVersion: String
    public var brainServing: Bool
    public var models: [String]
    public var brainBusy: Bool
    public var gameMode: Bool
    public var features: [String]
    /// The peer's protocol version (1 when its `caps-r` carries none).
    public var protocolVersion: Int = 1
}

/// What the listener is doing, for the "Devices" status line.
public enum ListenerState: Sendable, Equatable {
    case ready(UInt16)
    case waiting(String)
    case failed(String)
}

/// Device sync client and server. Speaks `hariai-sync/1` as written in hari-app-kit spec/ (sync-protocol.md, home-brain.md,
/// device-roles.md): pairing with a 6-digit code, mutually authenticated sessions with fresh X25519 keys, ChaCha20-Poly1305
/// frames, then `offer`/`reply`/`want`/`file`/`end` for memory.md, notes and settings, `caps`/`caps-r`, and the home brain
/// (`brain-req`/`brain-evt`/`brain-cancel`). Off by default. Turning on "Devices" is the only thing that opens a listener.
///
/// Roles come from LOCAL records only: the device's own role setting and the role the user recorded for each paired peer when
/// pairing. Nothing a peer sends can change them.
///
/// Spec additions (tombstoned deletes, remote wipe, unpair notices) are OFF unless `Config.extensions` is true, because
/// the spec has no such messages yet (see docs/handoff/review-fixes.md for the proposed spec text).
public actor SyncService {
    public struct Summary: Equatable, Sendable {
        public var memoryChanged = false
        public var notesUpdated = 0
        public var conflicts = 0
        public var settingsApplied = 0
        public var ended: String?
        /// Deletes that were NOT applied or announced because too many notes looked gone at once (an unmounted volume, an eviction).
        public var deletesHeld = 0
        public init() {}
    }

    public enum TransportMode: Sendable, Equatable {
        case tailscale            // bind only to this device's Tailscale address
        case lan                  // opt-in fallback for friends without Tailscale: only the private LAN address
        case explicit(String)     // tests / manual
    }

    public struct Config: Sendable {
        public var memory: MemoryStore
        public var notes: NotesStore
        public var settings: SyncSettingsAdapter
        public var hubNames: [String]
        public var cacheMemory = true
        public var cacheNotes = true
        /// The model this device offers as the home brain (a hub with Ollama). nil on phones.
        public var provider: Brain?
        public var gameMode: @Sendable () -> Bool
        /// Extra `features` for `caps-r` (only names the spec lists are sent: voice, pc_manager).
        public var advertisedCaps: @Sendable () -> [String]
        public var onWipe: @Sendable () -> Void
        /// Spec additions beyond spec 1: tombstones, `wipe` and `unpair` notices. Off by default.
        public var extensions = false
        /// Where a wipe puts files. Never a permanent delete.
        public var trasher: Trasher
        /// A satellite asks the person before a hub's wipe notice is obeyed. The default says no.
        public var confirmWipe: @Sendable () async -> Bool
        public var appVersion: String
        public var onListener: @Sendable (ListenerState) -> Void
        /// The highest protocol version this device speaks. v2 (docs/proposals/sync-protocol-v2.md) is used with a peer only when
        /// both sides say 2; otherwise v1 runs unchanged. Tombstones, wipe, unpair and the ok/refused answers are always on in a v2 session.
        public var protocolVersion = SyncService.protocolVersion
        /// Refuse the v1 pairing fallback when this device starts a pairing.
        public var requireV2Pairing = false
        /// How long the hub waits for the answer to a `wipe` while the person confirms on the satellite. The person gets 10 s less.
        public var wipeAckSeconds: TimeInterval = SyncService.wipeAckSeconds

        public init(memory: MemoryStore, notes: NotesStore, settings: SyncSettingsAdapter, hubNames: [String] = [],
                    provider: Brain? = nil, gameMode: @escaping @Sendable () -> Bool = { false },
                    advertisedCaps: @escaping @Sendable () -> [String] = { [] }, onWipe: @escaping @Sendable () -> Void = {},
                    extensions: Bool = false, trasher: Trasher = FileManagerTrasher(),
                    confirmWipe: @escaping @Sendable () async -> Bool = { false }, appVersion: String = "0.1.0",
                    onListener: @escaping @Sendable (ListenerState) -> Void = { _ in },
                    protocolVersion: Int = SyncService.protocolVersion, requireV2Pairing: Bool = false,
                    wipeAckSeconds: TimeInterval = SyncService.wipeAckSeconds) {
            self.memory = memory; self.notes = notes; self.settings = settings; self.hubNames = hubNames
            self.provider = provider; self.gameMode = gameMode; self.advertisedCaps = advertisedCaps; self.onWipe = onWipe
            self.extensions = extensions; self.trasher = trasher; self.confirmWipe = confirmWipe; self.appVersion = appVersion
            self.onListener = onListener
            self.protocolVersion = protocolVersion; self.requireV2Pairing = requireV2Pairing; self.wipeAckSeconds = wipeAckSeconds
        }
    }

    public typealias Connector = @Sendable (String, UInt16) async throws -> FramedConnection

    public static let defaultPort: UInt16 = 47821
    static let maxMemory = 1024 * 1024
    static let maxWants = 5000
    /// Home brain limits (spec: home-brain.md rule 6).
    static let maxBrainBytes = 1024 * 1024
    static let maxBrainMessages = 200
    static let maxBrainTokens = 32768
    static let maxHeldDeletes = 50
    /// Highest protocol version this code speaks.
    public static let protocolVersion = 2
    /// The hub waits this long for `ok`/`refused` after a `wipe` (both when it dials and when the satellite dials it). The person has
    /// 10 s less to answer on the satellite, so a refusal always reaches the hub inside its wait. Other acks wait 5 s.
    public static let wipeAckSeconds: TimeInterval = 120
    public static let confirmSeconds: TimeInterval = 110

    public let store: SyncStore
    private let config: Config
    private let connect: Connector
    private var enabled: Bool
    private var pairing: PairingWindow?
    private var brainPeers = Set<String>()     // one request at a time per peer
    private var active = 0
    private var flushing = false
    /// Protocol v2 sidecars: stable-id memory facts (facts.json) and per-note version vectors (notes-vv.json).
    let facts: FactStore
    let versions: NoteVersions
    #if canImport(Network)
    private var listener: NWListener?
    private var lastListen: (mode: TransportMode, port: UInt16)?
    private var restartAttempts = 0
    #endif
    private var generation = 0
    public private(set) var listeningPort: UInt16?

    struct PairingWindow {
        var id = UUID()
        var onCode: @Sendable (String) -> Void
        /// Asks the person to TYPE the code (nil = cancel). A yes/no is not enough: the code must be compared, not clicked through.
        var enterCode: @Sendable (String) async -> String?
        var timeout: TimeInterval
        var peerRole: DeviceRole?
    }

    public init(store: SyncStore, config: Config, enabled: Bool = false,
                connector: @escaping Connector = SyncService.defaultConnector) {
        self.store = store; self.config = config; self.enabled = enabled; self.connect = connector
        let clock = store.nowMs
        facts = FactStore(dir: store.directory, node: String(store.selfID.prefix(8)), now: { clock() })
        versions = NoteVersions(file: store.directory.appendingPathComponent("notes-vv.json"))
    }

    // MARK: version negotiation

    /// Negotiated version = min(ours, the peer's, 2). v2 runs only when it is 2; otherwise v1 behaviour, unchanged.
    func negotiated(_ peer: PeerRecord?) -> Int { min(config.protocolVersion, peer?.proto ?? 1, Self.protocolVersion) }
    private func peerV2(_ peer: PeerRecord?) -> Bool { negotiated(peer) >= 2 }
    /// Tombstones, wipe, unpair and ok/refused are spec additions in v1 (Config.extensions) and always on in a v2 session.
    private func extFor(_ peer: PeerRecord?) -> Bool { config.extensions || peerV2(peer) }

    /// What the peer's version is as we know it right now (1 when unknown).
    public func peerProtocol(_ id: String) -> Int? { store.peer(id).map { negotiated($0) } }

    #if canImport(Network)
    public static let defaultConnector: Connector = { host, port in try await NWFramedConnection.connect(host: host, port: port) }
    #else
    /// Network.framework is Apple-only. Other platforms inject a connector (tests do).
    public static let defaultConnector: Connector = { _, _ in throw SyncError.refused("no TCP transport on this platform") }
    #endif

    // MARK: basics

    public var isEnabled: Bool { enabled }
    public func enable() { enabled = true }
    public func disable() async { enabled = false; pairing = nil; await stopListening() }

    private func requireEnabled() throws { if !enabled { throw SyncError.disabled } }

    private var role: DeviceRole { store.role(hubNames: config.hubNames) }
    public var deviceRole: DeviceRole { role }
    public var deviceID: String { store.selfID }
    public var deviceName: String { store.selfName }
    public func peers() -> [PeerRecord] { store.listPeers() }

    /// The only ways a role changes: the person picks it here. These go through the actor so the store is never touched
    /// from two threads at once.
    public func setRoleSetting(_ s: RoleSetting) { store.setRoleSetting(s) }
    public func setPeerRole(_ id: String, _ role: DeviceRole?) { store.setPeerRole(id, role) }

    private func b64(_ d: Data) -> JSONValue { .string(d.base64EncodedString()) }
    private func unb64(_ v: JSONValue?, len: Int? = nil) throws -> Data {
        guard let s = v?.string, let d = Data(base64Encoded: s) else { throw SyncError.badMessage("bad field") }
        if let len, d.count != len { throw SyncError.badMessage("bad field length") }
        return d
    }
    private func isID(_ s: String?) -> Bool {
        guard let s, s.count == 32 else { return false }
        return s.allSatisfy { "0123456789abcdef".contains($0) }
    }
    private func cleanName(_ s: String?) -> String { DeviceNames.clean(s) }

    // MARK: plan (which sensitive categories flow in this session)

    private struct Plan { var sens: Bool; var useMem: Bool; var useNotes: Bool }

    /// Decided from OUR records: our role and the role we recorded for this peer. Sensitive data never flows satellite to satellite.
    private func plan(peer: PeerRecord) -> Plan {
        let me = role
        let sens = peer.role != nil && !(me == .satellite && peer.role == .satellite)   // unknown peer role: nothing sensitive flows
        return Plan(sens: sens, useMem: sens && (me == .hub || config.cacheMemory), useNotes: sens && (me == .hub || config.cacheNotes))
    }

    // MARK: deletes, tombstones, memory helpers (tombstones are a spec addition: only with Config.extensions)

    private func factKeys(_ text: String) -> [String] { MemoryFormat.parse(text).entries.map { MemoryFormat.factKey($0.fact) } }

    /// Too many things vanishing at once is an unmounted volume or an eviction, not a delete.
    static func looksLikeMassDelete(gone: Int, of total: Int, nothingLeft: Bool) -> Bool {
        if gone == 0 { return false }
        if gone > maxHeldDeletes { return true }
        if nothingLeft && total >= 2 { return true }
        return total >= 4 && gone * 2 > total
    }

    /// Returns how many deletes were held back instead of announced.
    @discardableResult
    private func detectLocalNoteDeletes() -> Int {
        var held = 0
        var isDir: ObjCBool = false
        // A missing or unreadable notes folder never produces tombstones.
        if FileManager.default.fileExists(atPath: config.notes.dir.path, isDirectory: &isDir), isDir.boolValue {
            let cur = NotesSync.buildManifest(config.notes)
            let seen = store.state.seenNotes
            let gone = seen.filter { cur[$0.key] == nil && store.activeNoteTomb($0.key) == nil }
            if Self.looksLikeMassDelete(gone: gone.count, of: seen.count, nothingLeft: cur.isEmpty) { held += gone.count }
            else { for (p, h) in gone { store.markNoteDeleted(p, hash: h) } }
        }
        return held
    }

    /// v2: notes deletes become tombstones as in v1; memory deletes are found by diffing memory.md against the id sidecar.
    /// `useMem` false skips the facts (a satellite that does not cache memory). Returns how many deletes were held back.
    private func detectLocalDeletesV2(useMem: Bool) -> Int {
        var held = detectLocalNoteDeletes()
        if useMem { held += facts.reconcile(config.memory.read(), mass: { Self.looksLikeMassDelete(gone: $0, of: $1, nothingLeft: $2) }) }
        store.save()
        return held
    }

    @discardableResult
    private func detectLocalDeletes() -> Int {
        var held = detectLocalNoteDeletes()
        let keys = Set(factKeys(config.memory.read()))
        let seenFacts = store.state.seenFacts
        let goneFacts = seenFacts.filter { !keys.contains($0) && store.activeFactTomb($0) == nil }
        if Self.looksLikeMassDelete(gone: goneFacts.count, of: seenFacts.count, nothingLeft: keys.isEmpty) { held += goneFacts.count }
        else { for k in goneFacts { store.markFactDeleted(k) } }
        store.save()
        return held
    }

    /// Files with an active tombstone go to Trash; a file edited after the delete wins and revokes it.
    /// At most `maxHeldDeletes` files, and never more than half of the notes at once. Returns how many were held back.
    private func applyNoteTombs() -> Int {
        var due: [String] = []
        for (p, t) in store.state.notes where t.isActive {
            guard let u = config.notes.url(for: p), FileManager.default.fileExists(atPath: u.path),
                  let data = try? Data(contentsOf: u) else { continue }
            let mtime = ((try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date()).timeIntervalSince1970 * 1000
            if NotesSync.sha(data) == t.h || mtime.rounded(.down) <= t.d { due.append(p) }
            else { store.revoke(notes: p) }
        }
        let total = config.notes.list().count
        if Self.looksLikeMassDelete(gone: due.count, of: total, nothingLeft: due.count >= total) {
            store.save()
            return due.count
        }
        for p in due { store.trashNote(notesDir: config.notes.dir, rel: p) }
        store.save()
        return 0
    }

    /// Drop manifest entries the peer still has but we know were deleted; a newer remote edit revokes the delete.
    private func reconcileRemote(_ remote: [String: ManifestEntry], peer: PeerRecord) -> [String: ManifestEntry] {
        guard extFor(peer) else { return remote }
        var out = remote
        for (p, r) in remote {
            guard let t = store.activeNoteTomb(p) else { continue }
            if r.h == t.h || r.m <= t.d { out[p] = nil } else { store.revoke(notes: p) }
        }
        return out
    }

    private func mergeMem(_ local: String, _ remote: String) -> String {
        let tombs = config.extensions ? store.state.memory : [:]
        let r = MemoryFormat.merge(local: local, remote: remote, tombs: tombs)
        let had = Set(factKeys(local))
        for e in r.removed where had.contains(MemoryFormat.factKey(e.fact)) { store.mutateState { $0.trashFacts.append(TrashedFact(fact: e.fact, source: e.source.rawValue, date: e.date, deletedAt: Date().timeIntervalSince1970 * 1000)) } }
        for k in r.revived { store.revoke(fact: k) }
        return r.text
    }

    private func localSettingsJSON() async -> JSONValue {
        let f = SettingsSync.filterOut(await config.settings.current(), allowlist: config.settings.allowlist)
        return (try? JSONValue.from(f)) ?? .object([:])
    }

    private func applySettings(from remote: JSONValue?) async -> Int {
        guard let remote, let decoded: [String: SyncedSetting] = try? remote.decode() else { return 0 }
        let patch = SettingsSync.merge(local: await config.settings.current(), remote: decoded, allowlist: config.settings.allowlist)
        if !patch.isEmpty { await config.settings.apply(patch) }
        return patch.count
    }

    private func stringsJSON(_ items: [String]) -> JSONValue { .array(items.map { JSONValue.string($0) }) }
    private func port16(_ p: Int?) -> UInt16? { p.flatMap { UInt16(exactly: $0) } }

    private func manifestJSON(_ m: [String: ManifestEntry]) -> JSONValue { (try? JSONValue.from(m)) ?? .object([:]) }

    private func snapshotFiles(_ paths: JSONValue?) -> [JSONValue] {
        var out: [JSONValue] = []
        for v in (paths?.array ?? []).prefix(Self.maxWants) {
            guard let p = v.string, NoteRules.safeRelPath(p) != nil, let u = config.notes.url(for: p),
                  let data = try? Data(contentsOf: u), data.count <= NoteRules.maxBytes else { continue }
            let m = (((try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date()).timeIntervalSince1970 * 1000).rounded(.down)
            out.append(.object(["t": .string("file"), "path": .string(p), "m": .number(m), "data": b64(data)]))
        }
        return out
    }

    private func sendSnapshot(_ ch: SecureChannel, _ files: [JSONValue]) async throws {
        for f in files { try await ch.send(f) }
        try await ch.send(.object(["t": .string("end")]))
    }

    private func receiveFiles(_ ch: SecureChannel, remote: [String: ManifestEntry], local: [String: ManifestEntry],
                              base: [String: String], peerName: String, summary: inout Summary, v2: Bool = false) async throws {
        while true {
            let m = try await ch.recv(timeout: 30)
            if m["t"]?.string == "end" { return }
            guard m["t"]?.string == "file", let path = m["path"]?.string, let meta = remote[path] else { throw SyncError.badMessage("unexpected message") }
            let content = try unb64(m["data"])
            let applied = v2
                ? NotesSync.applyFileV2(store: config.notes, rel: path, content: content, remote: meta, local: local,
                                        localName: store.selfName, remoteName: peerName, versions: versions)
                : NotesSync.applyFile(store: config.notes, rel: path, content: content, remote: meta, local: local, base: base,
                                      localName: store.selfName, remoteName: peerName)
            switch applied {
            case .updated: summary.notesUpdated += 1
            case .conflict: summary.conflicts += 1
            case .rejected, .kept: break
            }
        }
    }

    private func finishBase(_ peerID: String, _ p: Plan) {
        if p.useNotes {
            var base: [String: String] = [:]
            for (rel, v) in NotesSync.buildManifest(config.notes) { base[rel] = v.h }
            store.setBase(peerID, base)
            store.mutateState { $0.seenNotes = base }
        }
        if p.useMem { let keys = factKeys(config.memory.read()); store.mutateState { $0.seenFacts = keys } }
        store.save(); versions.save()
        store.updatePeer(peerID) { $0.lastSync = TimeStamp.now() }
    }

    // MARK: the sync conversation (inside an authenticated SecureChannel)

    private func runInitiator(_ ch: SecureChannel, peer: PeerRecord) async throws -> Summary {
        var summary = Summary()
        let p = plan(peer: peer)
        if p.sens && config.extensions { summary.deletesHeld += detectLocalDeletes() }
        let localMem = config.memory.read()
        let local = NotesSync.buildManifest(config.notes)
        // Spec: offer {memory, manifest, settings}. Nothing else (no role, no caps) unless extensions add `tombs`.
        var offer: [String: JSONValue] = [:]
        offer["t"] = .string("offer")
        offer["settings"] = await localSettingsJSON()
        offer["memory"] = .string(p.sens ? localMem : "")
        offer["manifest"] = p.sens ? manifestJSON(local) : JSONValue.object([:])
        if config.extensions && p.sens { offer["tombs"] = store.exportTombs() }
        try await ch.send(.object(offer))
        let r = try await ch.recv(timeout: 30)
        let rt = r["t"]?.string
        if config.extensions && (rt == "wipe" || rt == "unpair") {
            _ = try await applyControl(ch, peer: peer, kind: rt ?? "")
            summary.ended = rt
            return summary
        }
        guard rt == "reply", let remoteMem = r["memory"]?.string, remoteMem.utf8.count <= Self.maxMemory else { throw SyncError.badMessage("bad reply") }
        summary.settingsApplied = await applySettings(from: r["settings"])
        if p.sens && config.extensions { store.mergeInTombs(r["tombs"]) }
        if p.useNotes && config.extensions { summary.deletesHeld += applyNoteTombs() }
        // Re-read, merge and write in one step: a fact the `remember` tool added while we waited for the peer is merged, not lost.
        if p.useMem { summary.memoryChanged = (try? config.memory.update { mergeMem($0, remoteMem) }) ?? false }
        let localNow = p.useNotes ? NotesSync.buildManifest(config.notes) : [:]
        let remote = p.useNotes ? reconcileRemote(NotesSync.cleanManifest(r["manifest"]), peer: peer) : [:]
        let base = store.base(peer.id)
        let wants = p.useNotes ? NotesSync.planWants(local: localNow, remote: remote, base: base) : []
        try await ch.send(.object(["t": .string("want"), "paths": stringsJSON(wants)]))
        try await sendSnapshot(ch, snapshotFiles(r["want"]))
        try await receiveFiles(ch, remote: remote, local: localNow, base: base, peerName: peer.name, summary: &summary)
        finishBase(peer.id, p)
        return summary
    }

    private func runResponder(_ ch: SecureChannel, peer: PeerRecord, offer o: JSONValue) async throws {
        guard let offMem = o["memory"]?.string, offMem.utf8.count <= Self.maxMemory else { throw SyncError.badMessage("bad offer") }
        let p = plan(peer: peer)
        var held = 0
        if p.sens && config.extensions { held += detectLocalDeletes() }
        let mySettings = await localSettingsJSON()
        var summary = Summary()
        summary.settingsApplied = await applySettings(from: o["settings"])
        if p.sens && config.extensions { store.mergeInTombs(o["tombs"]) }
        if p.useNotes && config.extensions { held += applyNoteTombs() }
        var merged = ""
        if p.useMem { _ = try? config.memory.update { cur in merged = mergeMem(cur, offMem); return merged } }
        let remote = p.useNotes ? reconcileRemote(NotesSync.cleanManifest(o["manifest"]), peer: peer) : [:]
        let local = p.useNotes ? NotesSync.buildManifest(config.notes) : [:]
        let base = store.base(peer.id)
        let wants = p.useNotes ? NotesSync.planWants(local: local, remote: remote, base: base) : []
        var reply: [String: JSONValue] = [:]
        reply["t"] = .string("reply")
        reply["memory"] = .string(merged)
        reply["manifest"] = manifestJSON(local)
        reply["settings"] = mySettings
        reply["want"] = stringsJSON(wants)
        if config.extensions && p.sens { reply["tombs"] = store.exportTombs() }
        try await ch.send(.object(reply))
        let w = try await ch.recv(timeout: 30)
        guard w["t"]?.string == "want", w["paths"]?.array != nil else { throw SyncError.badMessage("bad want") }
        let outgoing = snapshotFiles(w["paths"])
        try await receiveFiles(ch, remote: remote, local: local, base: base, peerName: peer.name, summary: &summary)
        try await sendSnapshot(ch, outgoing)
        finishBase(peer.id, p)
    }

    // MARK: protocol v2 session (both sides said protocolVersion 2)
    //
    // offer {v:2, facts, other, manifest(+vv), settings, tombs, tombs_next} / reply {v:2, ..., want}. Tombstones come in pages of 500
    // (items {k:"n",p,d,r,h} / {k:"m",id,hlc}); a page with tombs_next is continued by tombs-req {cursor} -> tombs {tombs, next}.

    private func tombSnapshot() -> [JSONValue] { TombPaging.items(notes: store.noteTombstones(), memory: facts.exportTombs()) }

    private func nextJSON(_ s: String?) -> JSONValue { s.map { .string($0) } ?? .null }

    private func validPage(_ m: JSONValue) -> Bool {
        guard let a = m["tombs"]?.array, a.count <= TombPaging.pageSize else { return false }
        switch m["next"] { case nil, .some(.null), .some(.string): return true; default: return false }
    }

    /// Answer the peer's tombs-req from our snapshot; the count stops a peer that never stops asking.
    private func serveTombPage(_ ch: SecureChannel, _ m: JSONValue, _ snap: [JSONValue], served: inout Int) async throws {
        served += 1
        guard served <= TombPaging.maxPages, TombPaging.cursorOK(m["cursor"]) else { throw SyncError.badMessage("bad tombs-req") }
        let pg = TombPaging.page(snap, cursor: m["cursor"])
        try await ch.send(.object(["t": .string("tombs"), "tombs": .array(pg.tombs), "next": nextJSON(pg.next)]))
    }

    /// Fetch the rest of the peer's tombstones after its first page. All pages are collected before any is applied.
    private func pullTombs(_ ch: SecureChannel, first: JSONValue?, next: JSONValue?) async throws -> [JSONValue] {
        var items = Array((first?.array ?? []).prefix(TombPaging.pageSize))
        var pages = 1
        var cursor = next?.string.flatMap { $0.isEmpty ? nil : $0 }
        while let c = cursor {
            pages += 1
            guard TombPaging.cursorOK(.string(c)), pages <= TombPaging.maxPages else { throw SyncError.badMessage("bad tombstone paging") }
            try await ch.send(.object(["t": .string("tombs-req"), "cursor": .string(c)]))
            let m = try await ch.recv(timeout: 30)
            guard m["t"]?.string == "tombs", validPage(m), let page = m["tombs"]?.array else { throw SyncError.badMessage("bad tombs") }
            items += page
            cursor = m["next"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        }
        return items
    }

    /// Note tombstones go to the store; the memory ones are returned for the fact merge.
    private func applyTombItems(_ items: [JSONValue]) -> [JSONValue] {
        let s = TombPaging.split(items)
        store.mergeNoteTombChunks(s.notes)
        return s.memory
    }

    /// Merge the peer's facts into memory.md in one step (re-reading the file, so a fact the `remember` tool added meanwhile is
    /// reconciled and kept). Returns true when the file changed.
    private func mergeFactsV2(_ body: JSONValue, tombs memTombs: [JSONValue]) -> Bool {
        (try? config.memory.update { cur in
            facts.reconcile(cur, mass: { Self.looksLikeMassDelete(gone: $0, of: $1, nothingLeft: $2) })
            let r = facts.merge(localText: cur, remoteFacts: body["facts"], remoteOther: body["other"], remoteTombs: memTombs)
            for f in r.removed {
                if let src = MemorySource(rawValue: f.source) { store.trashFact(MemoryEntry(fact: f.fact, source: src, date: f.date)) }
            }
            return r.text
        }) ?? false
    }

    private func v2Body(_ p: Plan, snap: [JSONValue], settings: JSONValue) -> [String: JSONValue] {
        let pg: (tombs: [JSONValue], next: String?) = p.sens ? TombPaging.page(snap, cursor: nil) : ([], nil)
        return ["v": .number(2),
                "facts": .array(p.sens ? facts.exportFacts().map { $0.json } : []),
                "other": .array(p.sens ? facts.otherLines(config.memory.read()).map { .string($0) } : []),
                "settings": settings, "tombs": .array(pg.tombs), "tombs_next": nextJSON(pg.next)]
    }

    private func goodV2Body(_ o: JSONValue) -> Bool {
        guard let f = o["facts"]?.array, f.count <= FactStore.maxFacts, o["other"]?.array != nil,
              let t = o["tombs"]?.array, t.count <= TombPaging.pageSize else { return false }
        switch o["tombs_next"] { case nil, .some(.null), .some(.string): return true; default: return false }
    }

    private func runInitiatorV2(_ ch: SecureChannel, peer: PeerRecord) async throws -> Summary {
        var summary = Summary()
        let p = plan(peer: peer)
        if p.sens { summary.deletesHeld += detectLocalDeletesV2(useMem: p.useMem) }
        let snap = p.sens ? tombSnapshot() : []
        let local = p.sens && p.useNotes ? NotesSync.buildManifestV2(config.notes, versions: versions, selfID: store.selfID, base: store.base(peer.id)) : [:]
        var offer = v2Body(p, snap: snap, settings: await localSettingsJSON())
        offer["t"] = .string("offer")
        offer["manifest"] = manifestJSON(local)
        try await ch.send(.object(offer))
        var served = 0
        var r: JSONValue
        while true {
            r = try await ch.recv(timeout: 30)
            if r["t"]?.string == "tombs-req" { try await serveTombPage(ch, r, snap, served: &served); continue }
            break
        }
        let rt = r["t"]?.string
        if rt == "wipe" || rt == "unpair" {
            _ = try await applyControl(ch, peer: peer, kind: rt ?? "")
            summary.ended = rt
            return summary
        }
        guard rt == "reply", r["v"]?.number == 2, goodV2Body(r) else { throw SyncError.badMessage("bad reply") }
        summary.settingsApplied = await applySettings(from: r["settings"])
        var memTombs: [JSONValue] = []
        if p.sens { memTombs = applyTombItems(try await pullTombs(ch, first: r["tombs"], next: r["tombs_next"])) }
        if p.useNotes { summary.deletesHeld += applyNoteTombs() }
        if p.useMem { summary.memoryChanged = mergeFactsV2(r, tombs: memTombs) }
        let base = store.base(peer.id)
        let remote = p.useNotes ? reconcileRemote(NotesSync.cleanManifestV2(r["manifest"]), peer: peer) : [:]
        var localNow = p.useNotes ? NotesSync.buildManifestV2(config.notes, versions: versions, selfID: store.selfID, base: base) : [:]
        if p.useNotes { NotesSync.mergeEqualVV(local: &localNow, remote: remote, versions: versions) }
        let wants = p.useNotes ? NotesSync.planWantsV2(local: localNow, remote: remote) : []
        try await ch.send(.object(["t": .string("want"), "paths": stringsJSON(wants)]))
        try await sendSnapshot(ch, snapshotFiles(r["want"]))
        try await receiveFiles(ch, remote: remote, local: localNow, base: base, peerName: peer.name, summary: &summary, v2: true)
        finishBase(peer.id, p)
        return summary
    }

    private func runResponderV2(_ ch: SecureChannel, peer: PeerRecord, offer o: JSONValue) async throws {
        guard goodV2Body(o), o["settings"]?.object != nil else { throw SyncError.badMessage("bad offer") }
        var summary = Summary()
        let p = plan(peer: peer)
        if p.sens { summary.deletesHeld += detectLocalDeletesV2(useMem: p.useMem) }
        let snap = p.sens ? tombSnapshot() : []
        let mySettings = await localSettingsJSON()
        summary.settingsApplied = await applySettings(from: o["settings"])
        var memTombs: [JSONValue] = []
        if p.sens { memTombs = applyTombItems(try await pullTombs(ch, first: o["tombs"], next: o["tombs_next"])) }
        if p.useNotes { summary.deletesHeld += applyNoteTombs() }
        if p.useMem { summary.memoryChanged = mergeFactsV2(o, tombs: memTombs) }
        let base = store.base(peer.id)
        let remote = p.useNotes ? reconcileRemote(NotesSync.cleanManifestV2(o["manifest"]), peer: peer) : [:]
        var local = p.useNotes ? NotesSync.buildManifestV2(config.notes, versions: versions, selfID: store.selfID, base: base) : [:]
        if p.useNotes { NotesSync.mergeEqualVV(local: &local, remote: remote, versions: versions) }
        var reply = v2Body(p, snap: snap, settings: mySettings)
        reply["t"] = .string("reply")
        reply["manifest"] = manifestJSON(local)
        reply["want"] = stringsJSON(p.useNotes ? NotesSync.planWantsV2(local: local, remote: remote) : [])
        try await ch.send(.object(reply))
        var served = 0
        var w: JSONValue
        while true {
            w = try await ch.recv(timeout: 30)
            if w["t"]?.string == "tombs-req" { try await serveTombPage(ch, w, snap, served: &served); continue }
            break
        }
        guard w["t"]?.string == "want", w["paths"]?.array != nil else { throw SyncError.badMessage("bad want") }
        let outgoing = snapshotFiles(w["paths"])
        try await receiveFiles(ch, remote: remote, local: local, base: base, peerName: peer.name, summary: &summary, v2: true)
        try await sendSnapshot(ch, outgoing)
        finishBase(peer.id, p)
    }

    // MARK: unpair and remote wipe (spec additions: Config.extensions, always on in a v2 session)

    /// The person's answer to a wipe, or "no" when they have not answered by the time the hub stops waiting (10 s before it does).
    private func askPerson() async -> Bool {
        let confirm = config.confirmWipe
        let limit = max(0.05, config.wipeAckSeconds - 10)
        return (try? await raceTimeout(limit) { await confirm() }) ?? false
    }

    /// 'wipe' is obeyed only by a satellite, only from the peer WE recorded as hub (never a role the peer claims), and only after
    /// the person says yes on this device. 'unpair' just drops the pairing. Anything else is refused.
    private func applyControl(_ ch: SecureChannel, peer: PeerRecord, kind: String) async throws -> Bool {
        guard extFor(peer) else { throw SyncError.badMessage("unexpected message") }
        let recordedHub = store.peer(peer.id)?.role == .hub
        if kind == "wipe" {
            guard role == .satellite, recordedHub, await askPerson() else {
                try await ch.send(.object(["t": .string("refused")]))
                return false
            }
            wipeLocal()
        }
        store.removePeer(peer.id)
        try await ch.send(.object(["t": .string("ok")]))
        return true
    }

    /// A satellite's cache is only a copy, but it is the person's data: it goes to the Trash (or, where there is no system Trash,
    /// to <sync>/trash/wipe/), never a permanent delete. A file that cannot be moved stays where it is.
    private func wipeLocal() {
        let fm = FileManager.default
        func away(_ u: URL) {
            guard fm.fileExists(atPath: u.path) else { return }
            if (try? config.trasher.trash(u)) != nil { return }
            let dest = store.wipeParkingFolder().appendingPathComponent(String(UUID().uuidString.prefix(8)) + "-" + u.lastPathComponent)
            try? fm.moveItem(at: u, to: dest)
        }
        away(config.memory.url)
        away(config.memory.url.appendingPathExtension("bak"))
        for n in config.notes.list() { if let u = config.notes.url(for: n.path) { away(u) } }
        store.resetStateKeepingTrash()
        facts.clear(); versions.clear()   // v2 sidecars: the files are in the Trash, the ids and vectors go with them
        config.onWipe()
    }

    /// Forget every pairing and all sync bookkeeping (the v2 sidecars too). Trash copies stay.
    public func forgetAll() {
        pairing = nil
        facts.clear(); versions.clear()
        store.forgetAll()
    }

    public struct UnpairResult: Sendable { public var removed: Bool; public var wipe: String? }

    /// Unpairing a satellite from its hub moves the satellite's cache to the Trash. With extensions (or protocol v2), unpairing a
    /// satellite from the hub also queues a wipe notice, delivered now if the satellite is reachable, otherwise on its next contact.
    /// A queued wipe stays pending until it is delivered or the person cancels it (`pendingNotices`, `cancelPending`); nothing expires
    /// it, and it needs no known address. An `unpair` notice with no address is dropped. Without extensions and v2 (spec 1) unpairing
    /// only deletes this device's pair key: the other side fails to authenticate and shows "unpaired".
    public func unpair(_ id: String) async -> UnpairResult {
        guard let peer = store.peer(id) else { return UnpairResult(removed: false, wipe: nil) }
        let me = role
        var localWipe = false
        if me == .satellite && peer.role == .hub { wipeLocal(); localWipe = true }
        var notice: String?
        if extFor(peer) { notice = (me == .hub && peer.role == .satellite) ? "wipe" : "unpair" }
        if let kind = notice, kind == "wipe" || (peer.host != nil && peer.port != nil) {
            store.setPending(id, kind)
            if enabled { await flushPendingWipes() }
        } else {
            store.removePeer(id)
        }
        return UnpairResult(removed: true, wipe: notice == "wipe" ? "queued" : (localWipe ? "local" : nil))
    }

    /// Queued wipe/unpair notices, for the Settings list ("waiting to be wiped"). The person can cancel each one.
    public func pendingNotices() -> [PendingNotice] { store.pendingList() }

    /// The person cancels a queued notice in Settings. Returns false when there is none for that device.
    @discardableResult
    public func cancelPending(_ id: String) -> Bool {
        guard let p = store.peer(id), p.pending != nil else { return false }
        store.removePeer(id)
        return true
    }

    /// Try to deliver queued notices (it also happens whenever that device next connects). One run at a time.
    public func flushPendingWipes() async {
        guard config.extensions || config.protocolVersion >= 2, !flushing else { return }
        flushing = true
        defer { flushing = false }
        for peer in store.pendingPeers() {
            guard enabled, let host = peer.host, let port = peer.port, let kind = peer.pending else { continue }
            guard let pn = port16(port), let session = try? await openSession(peer, host: host, port: pn) else { continue }
            defer { session.conn.close() }
            do {
                try await session.ch.send(.object(["t": .string(kind)]))
                let ack = try await session.ch.recv(timeout: kind == "wipe" ? config.wipeAckSeconds : 5)
                if ack["t"]?.string == "ok" || ack["t"]?.string == "refused" { store.removePeer(peer.id) }   // a refusal counts as delivered
            } catch { /* offline: stays queued */ }
        }
    }

    // MARK: authenticated session (paired devices)

    private func transcript(_ idI: String, _ ephI: Data, _ nI: Data, _ ephR: Data, _ nR: Data) -> Data {
        (SyncCrypto.fromHex(idI) ?? Data()) + ephI + nI + ephR + nR
    }

    struct Session { let conn: FramedConnection; let ch: SecureChannel }

    private func openSession(_ peer: PeerRecord, host: String, port: UInt16) async throws -> Session {
        let conn = try await connect(host, port)
        do {
            guard let pairKey = store.pairKey(peer.id), pairKey.count == 32 else { throw SyncError.unknownPeer }
            let eph = SyncCrypto.Ephemeral()
            let nI = SyncCrypto.randomBytes(16)
            try await conn.sendJSON(.object(["t": .string("hello"), "id": .string(store.selfID), "eph": b64(eph.pub), "n": b64(nI)]))
            let r = try await conn.recvJSON(timeout: 10)
            guard r["t"]?.string == "hello-r" else { throw SyncError.badMessage("bad hello") }
            let ephR = try unb64(r["eph"], len: 32), nR = try unb64(r["n"], len: 16)
            let t = transcript(store.selfID, eph.pub, nI, ephR, nR)
            guard SyncCrypto.safeEqual(try unb64(r["mac"], len: 32), SyncCrypto.hmac(pairKey, Data("R".utf8), t)) else { throw SyncError.authFailed }
            try await conn.sendJSON(.object(["t": .string("auth"), "mac": b64(SyncCrypto.hmac(pairKey, Data("I".utf8), t))]))
            let keys = SyncCrypto.sessionKeys(secret: try SyncCrypto.dh(eph.privateKey, ephR), salt: pairKey, info: Data("sync".utf8) + t)
            return Session(conn: conn, ch: SecureChannel(conn: conn, sendKey: keys.i2r, recvKey: keys.r2i))
        } catch { conn.close(); throw error }
    }

    /// Sync memory, notes and settings with a paired device.
    public func sync(with peerID: String, host: String? = nil, port: UInt16? = nil) async throws -> Summary {
        try requireEnabled()
        guard let peer = store.peer(peerID), peer.pending == nil else { throw SyncError.unknownPeer }
        guard let h = host ?? peer.host, let p = port ?? port16(peer.port) else { throw SyncError.noAddress }
        // Unknown peer version: ask once (caps). A peer that cannot answer is treated as v1.
        if config.protocolVersion >= 2 && peer.proto == nil { _ = try? await queryCapsAt(peer, host: h, port: p) }
        let cur = store.peer(peerID) ?? peer
        let session = try await openSession(cur, host: h, port: p)
        defer { session.conn.close() }
        let summary: Summary
        if peerV2(cur) {
            do { summary = try await runInitiatorV2(session.ch, peer: cur) }
            catch { store.updatePeer(peerID) { $0.proto = nil }; throw error }   // stale: forget it and ask again next time
        } else {
            summary = try await runInitiator(session.ch, peer: cur)
        }
        if store.peer(peerID) != nil { store.updatePeer(peerID) { $0.host = h; $0.port = Int(p) } }
        return summary
    }

    /// A fresh authenticated session to a paired PC for the stats feed (`stats-sub` goes on its own session).
    public func statsSession(peerID: String) async throws -> StatsSession {
        try requireEnabled()
        guard let peer = store.peer(peerID), peer.pending == nil else { throw SyncError.unknownPeer }
        guard let host = peer.host, let port = port16(peer.port) else { throw SyncError.noAddress }
        let s = try await openSession(peer, host: host, port: port)
        return SecureChannelStatsSession(channel: s.ch, conn: s.conn)
    }

    // MARK: capabilities (spec: device-roles.md)

    /// `withVersion` is true only when the request announced a protocolVersion itself, so a v1 device sees exactly the v1 message.
    private func capsReply(withVersion: Bool) -> JSONValue {
        let game = config.gameMode()
        let serving = config.provider != nil && !game
        var features = ["memory", "notes", "settings"]
        if config.provider != nil { features.append("brain") }
        for f in config.advertisedCaps() where ["voice", "pc_manager"].contains(f) && !features.contains(f) { features.append(f) }
        var o: [String: JSONValue] = ["t": .string("caps-r"), "spec": .number(1), "role": .string(role.rawValue),
                                      "app_version": .string(String(config.appVersion.prefix(40))),
                                      "brain": .object(["serving": .bool(serving), "models": .array([]), "busy": .bool(!brainPeers.isEmpty)]),
                                      "game_mode": .bool(game), "features": stringsJSON(features)]
        if withVersion { o["protocolVersion"] = .number(Double(config.protocolVersion)) }
        return .object(o)
    }

    /// Ask a paired device what it can do. A satellite uses this before it relies on the hub's model. The answer also tells us the
    /// peer's protocol version.
    public func queryCaps(peerID: String) async throws -> DeviceCaps {
        try requireEnabled()
        guard let peer = store.peer(peerID), peer.pending == nil else { throw SyncError.unknownPeer }
        guard let host = peer.host, let port = port16(peer.port) else { throw SyncError.noAddress }
        return try await queryCapsAt(peer, host: host, port: port)
    }

    private func queryCapsAt(_ peer: PeerRecord, host: String, port: UInt16) async throws -> DeviceCaps {
        let session = try await openSession(peer, host: host, port: port)
        defer { session.conn.close() }
        var req: [String: JSONValue] = ["t": .string("caps")]
        if config.protocolVersion >= 2 { req["protocolVersion"] = .number(Double(config.protocolVersion)) }
        try await session.ch.send(.object(req))
        let caps = try Self.parseCaps(try await session.ch.recv(timeout: 10))
        store.updatePeer(peer.id) { $0.proto = caps.protocolVersion; $0.caps = caps.features }
        return caps
    }

    /// Validate a peer's `caps-r`. Every number in it is untrusted.
    static func parseCaps(_ r: JSONValue) throws -> DeviceCaps {
        guard r["t"]?.string == "caps-r", let specNum = r["spec"]?.number, let brain = r["brain"], let serving = brain["serving"]?.bool else {
            throw SyncError.badMessage("bad caps-r")
        }
        // A peer-supplied number: never trap on NaN, infinity or a huge value.
        guard let spec = Int(exactly: specNum), (0...1_000_000).contains(spec) else { throw SyncError.badMessage("bad caps-r spec") }
        let strings: (JSONValue?) -> [String] = { ($0?.array ?? []).compactMap { $0.string } }
        // The peer's version: an integer 1...9, else 1 (a v1 device sends none).
        var version = 1
        if let pv = r["protocolVersion"]?.number, pv == pv.rounded(), (1...9).contains(pv) { version = Int(pv) }
        return DeviceCaps(spec: spec, role: r["role"]?.string ?? "", appVersion: String((r["app_version"]?.string ?? "").prefix(40)),
                          brainServing: serving, models: Array(strings(brain["models"]).prefix(50)), brainBusy: brain["busy"]?.bool ?? false,
                          gameMode: r["game_mode"]?.bool ?? false, features: Array(strings(r["features"]).prefix(20)), protocolVersion: version)
    }

    // MARK: home brain (spec: home-brain.md, sync-session transport)

    /// Ask a paired device's model. Streams text; throws BrainError.refused(code) when the hub answers with an error event.
    public nonisolated func askHomeBrain(peerID: String, system: String? = nil, messages: [ChatMessage],
                                         maxTokens: Int = 1024) -> AsyncThrowingStream<String, Error> {
        let me = self
        return makeStream { continuation in try await me.runHomeBrain(peerID, system, messages, maxTokens, continuation) }
    }

    private final class CancelFlag: @unchecked Sendable {
        private let lock = NSLock()
        private var v = false
        func set() { lock.lock(); v = true; lock.unlock() }
        var isSet: Bool { lock.lock(); defer { lock.unlock() }; return v }
    }

    private func runHomeBrain(_ peerID: String, _ system: String?, _ messages: [ChatMessage], _ maxTokens: Int,
                              _ out: AsyncThrowingStream<String, Error>.Continuation) async throws {
        try requireEnabled()
        guard let peer = store.peer(peerID), peer.pending == nil else { throw SyncError.unknownPeer }
        guard let host = peer.host, let port = peer.port, let p16 = port16(port) else { throw SyncError.noAddress }
        // Fit the spec limits before sending: at most 200 messages and 1 MiB. The newest turns are kept.
        var turns = messages.filter { $0.role != .system }.suffix(Self.maxBrainMessages).map { $0 }
        let sys = system.map { String($0.prefix(100_000)) }
        var bytes = (sys?.utf8.count ?? 0) + turns.reduce(0) { $0 + $1.content.utf8.count }
        while bytes > Self.maxBrainBytes - 4096, turns.count > 1 { bytes -= turns.removeFirst().content.utf8.count }
        guard !turns.isEmpty else { throw BrainError.refused("bad_request") }
        let session = try await openSession(peer, host: host, port: p16)
        defer { session.conn.close() }
        let reqID = SyncCrypto.hex(SyncCrypto.randomBytes(6))
        var req: [String: JSONValue] = ["t": .string("brain-req"), "id": .string(reqID),
                                        "messages": .array(turns.map { .object(["role": .string($0.role.rawValue), "content": .string($0.content)]) }),
                                        "max_tokens": .number(Double(min(max(maxTokens, 1), Self.maxBrainTokens))), "stream": .bool(true)]
        if let sys, !sys.isEmpty { req["system"] = .string(sys) }
        try await session.ch.send(.object(req))
        let ch = session.ch
        try await withTaskCancellationHandler {
            try await Self.pumpBrainEvents(ch, reqID: reqID, out: out)
        } onCancel: {
            Task { try? await ch.send(.object(["t": .string("brain-cancel"), "id": .string(reqID)])) }
        }
    }

    /// Read `brain-evt` messages for one request until its stop or error.
    static func pumpBrainEvents(_ ch: SecureChannel, reqID: String, out: AsyncThrowingStream<String, Error>.Continuation) async throws {
        while true {
            let m = try await ch.recv(timeout: 60)
            // Protocol v2: an error with a null id (the hub could not read our id) fails the oldest request still pending.
            // This session has one request, so it is this one. It is never "unexpected message".
            if m["t"]?.string == "brain-evt", case .some(.null) = m["id"], m["ev"]?.string == "error" {
                throw BrainError.refused(m["code"]?.string ?? "bad_request")
            }
            guard m["t"]?.string == "brain-evt", m["id"]?.string == reqID else { throw SyncError.badMessage("unexpected message") }
            switch m["ev"]?.string ?? "" {
            case "start": continue
            case "delta": if let t = m["text"]?.string { out.yield(t) }
            case "stop": return
            case "error": throw BrainError.refused(m["code"]?.string ?? "internal")
            default: throw SyncError.badMessage("unexpected event")
            }
        }
    }

    // Test hooks for the protocol v2 sidecars.
    func factIDs() -> [String] { facts.facts.keys.sorted() }
    func factTombCount() -> Int { facts.tombs.count }
    func seedFactTombs(_ n: Int) {
        let stamp = HLC.format(l: Int64(store.nowMs()), c: 0, node: "aaaaaaaa")
        for _ in 0..<n { facts.tombs[FactStore.newID()] = stamp }
        facts.save()
    }

    struct BrainCode: Error { let code: String; init(_ c: String) { code = c } }
    struct BrainReq { var system: String?; var messages: [ChatMessage]; var maxTokens: Int; var stream: Bool }

    /// Validate a `brain-req` against the schema and the limits. Returns an error code from home-brain.md on failure.
    func parseBrainReq(_ msg: JSONValue) -> Result<BrainReq, BrainCode> {
        guard let arr = msg["messages"]?.array, !arr.isEmpty else { return .failure(BrainCode("bad_request")) }
        if arr.count > Self.maxBrainMessages { return .failure(BrainCode("too_large")) }
        var turns: [ChatMessage] = []
        var bytes = 0
        for x in arr {
            guard let r = x["role"]?.string.flatMap(ChatMessage.Role.init(rawValue:)), r != .system else { return .failure(BrainCode("bad_request")) }
            var text = ""
            if let s = x["content"]?.string { text = s }
            else if let blocks = x["content"]?.array {
                for b in blocks { guard b["type"]?.string == "text", let t = b["text"]?.string else { return .failure(BrainCode("bad_request")) }; text += t }
            } else { return .failure(BrainCode("bad_request")) }
            bytes += text.utf8.count
            turns.append(ChatMessage(role: r, content: text))
        }
        var system: String?
        if let s = msg["system"] {
            guard let str = s.string, str.utf16.count <= 100_000 else { return .failure(BrainCode("bad_request")) }
            system = str; bytes += str.utf8.count
        }
        if bytes > Self.maxBrainBytes { return .failure(BrainCode("too_large")) }
        guard let mt = msg["max_tokens"]?.number, mt >= 1, mt <= Double(Self.maxBrainTokens), mt == mt.rounded() else { return .failure(BrainCode("bad_request")) }
        return .success(BrainReq(system: system, messages: turns, maxTokens: Int(mt), stream: msg["stream"]?.bool ?? true))
    }

    /// Serve the home brain to a paired device: an error event while busy, in Game Mode or without a model. Text only: the hub never
    /// runs a tool for a satellite, and `use_persona` is ignored (this hub keeps no persona profile).
    func serveBrain(_ ch: SecureChannel, peerID: String, _ msg: JSONValue, v2: Bool = false) async throws {
        let rawID = msg["id"]?.string ?? ""
        let validID = !rawID.isEmpty && rawID.utf8.count <= 40 && rawID.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
        // Protocol v2: a request with a bad or missing id is answered with an error whose id is null (there is no id to echo).
        // Protocol v1 echoes the placeholder id "invalid".
        let id: JSONValue = validID ? .string(rawID) : (v2 ? .null : .string("invalid"))
        func evt(_ ev: String, _ extra: [String: JSONValue] = [:]) -> JSONValue {
            var o: [String: JSONValue] = ["t": .string("brain-evt"), "id": id, "ev": .string(ev)]
            for (k, v) in extra { o[k] = v }
            return .object(o)
        }
        func fail(_ code: String, _ message: String) async throws {
            try await ch.send(evt("error", ["code": .string(code), "message": .string(String(message.prefix(300)))]))
        }
        if !validID { try await fail("bad_request", "The request id is not valid."); return }
        if config.gameMode() { try await fail("game_mode", "The computer is in Game Mode. Try again when the game is closed."); return }
        guard let provider = config.provider else { try await fail("no_model", "No model is available on this device."); return }
        if brainPeers.contains(peerID) { try await fail("busy", "Another request from this device is still running."); return }
        let req: BrainReq
        switch parseBrainReq(msg) {
        case .failure(let e): try await fail(e.code, "The request was refused (\(e.code))."); return
        case .success(let r): req = r
        }
        brainPeers.insert(peerID)
        defer { brainPeers.remove(peerID) }

        try await ch.send(evt("start"))
        // The provider is consumed in a Task of its own that a `brain-cancel` or a dropped connection CANCELS, and the request
        // does not wait for a provider that ignores the cancel: a stalled model must not leave this peer in `brainPeers` ("busy").
        // The task only sends deltas; the single terminal event is sent below, after the race is decided.
        let cancelled = CancelFlag()
        let streaming = req.stream
        let work = Task { () -> JSONValue in
            var whole = ""
            var out = 0
            let cancelEvent = evt("stop", ["stop_reason": .string("cancelled")])
            do {
                for try await text in provider.stream(BrainRequest(system: req.system, messages: req.messages, maxTokens: req.maxTokens)) {
                    if cancelled.isSet || Task.isCancelled { return cancelEvent }
                    if config.gameMode() { return evt("error", ["code": .string("game_mode"), "message": .string("The computer went into Game Mode.")]) }
                    out += 1
                    if streaming { try await ch.send(evt("delta", ["text": .string(text)])) } else { whole += text }
                }
                if cancelled.isSet || Task.isCancelled { return cancelEvent }
                if !streaming && !whole.isEmpty { try await ch.send(evt("delta", ["text": .string(whole)])) }
                return evt("stop", ["stop_reason": .string("end_turn"),
                                    "usage": .object(["input_tokens": .number(0), "output_tokens": .number(Double(out))])])
            } catch {
                return evt("error", ["code": .string("internal"), "message": .string("The model could not answer.")])
            }
        }
        let outcome: JSONValue? = await withCheckedContinuation { (cont: CheckedContinuation<JSONValue?, Never>) in
            let once = Once()
            Task { let e = await work.value; once.run { cont.resume(returning: e) } }
            Task {
                while !Task.isCancelled {
                    guard let m = try? await ch.recv(timeout: 3600) else { break }
                    if m["t"]?.string == "brain-cancel", validID, m["id"]?.string == rawID { break }
                }
                cancelled.set(); work.cancel()
                once.run { cont.resume(returning: nil) }
            }
        }
        work.cancel()
        try? await ch.send(outcome ?? evt("stop", ["stop_reason": .string("cancelled")]))
    }

    // MARK: responder (incoming connections)

    private func handleSync(_ conn: FramedConnection, hello: JSONValue) async throws {
        guard isID(hello["id"]?.string), let peerID = hello["id"]?.string, let peer = store.peer(peerID),
              let pairKey = store.pairKey(peerID), pairKey.count == 32 else { throw SyncError.unknownPeer }
        let ephI = try unb64(hello["eph"], len: 32), nI = try unb64(hello["n"], len: 16)
        let eph = SyncCrypto.Ephemeral()
        let nR = SyncCrypto.randomBytes(16)
        let t = transcript(peerID, ephI, nI, eph.pub, nR)
        try await conn.sendJSON(.object(["t": .string("hello-r"), "eph": b64(eph.pub), "n": b64(nR),
                                         "mac": b64(SyncCrypto.hmac(pairKey, Data("R".utf8), t))]))
        let a = try await conn.recvJSON(timeout: 10)
        guard a["t"]?.string == "auth", SyncCrypto.safeEqual(try unb64(a["mac"], len: 32), SyncCrypto.hmac(pairKey, Data("I".utf8), t)) else {
            throw SyncError.authFailed
        }
        let keys = SyncCrypto.sessionKeys(secret: try SyncCrypto.dh(eph.privateKey, ephI), salt: pairKey, info: Data("sync".utf8) + t)
        let ch = SecureChannel(conn: conn, sendKey: keys.r2i, recvKey: keys.i2r)
        let first = try await ch.recv(timeout: 30)
        if let kind = peer.pending { // we unpaired this device: deliver the queued notice instead of syncing
            guard extFor(peer) else { return }
            try await ch.send(.object(["t": .string(kind)]))
            let ack = try await ch.recv(timeout: kind == "wipe" ? config.wipeAckSeconds : 5)
            if ack["t"]?.string == "ok" || ack["t"]?.string == "refused" { store.removePeer(peerID) }
            return
        }
        // The first encrypted message picks the conversation (sync-protocol.md section 6). Anything else: close.
        switch first["t"]?.string ?? "" {
        case "offer":
            // A v2 offer carries v:2. A responder that does not speak v2 refuses it (the v1 path closes on it).
            if first["v"]?.number == 2 && config.protocolVersion >= 2 {
                store.updatePeer(peerID) { $0.proto = 2 }
                try await runResponderV2(ch, peer: store.peer(peerID) ?? peer, offer: first)
            } else {
                try await runResponder(ch, peer: peer, offer: first)
            }
        case "caps":
            // Only a peer that announced a version gets one back, so a v1 device sees the exact v1 message.
            var announced = 0
            if let pv = first["protocolVersion"]?.number, pv == pv.rounded(), (1...9).contains(pv) { announced = Int(pv) }
            if announced > 0 { store.updatePeer(peerID) { $0.proto = announced } }
            try await ch.send(capsReply(withVersion: announced > 0))
        case "brain-req": try await serveBrain(ch, peerID: peerID, first, v2: peerV2(store.peer(peerID)))
        case "wipe", "unpair": _ = try await applyControl(ch, peer: store.peer(peerID) ?? peer, kind: first["t"]?.string ?? "")
        default: break
        }
    }

    /// Entry point for every accepted connection (also used directly by tests).
    public func handleIncoming(_ conn: FramedConnection) async {
        if active >= 8 { conn.close(); return }
        active += 1
        defer { active -= 1; conn.close() }
        do {
            let first = try await conn.recvJSON(timeout: 10)
            switch first["t"]?.string ?? "" {
            case "pair-commit": try await handlePair(conn, first: first)
            case "hello": try await handleSync(conn, hello: first)
            default: break
            }
        } catch { /* bad or unauthenticated peer: drop silently */ }
    }

    // MARK: pairing (6-digit code, bound to the whole key exchange, commit then reveal)

    /// Show the code through `onCode` on the device that is being joined, and make the person type it back (3 tries, then the window is spent).
    /// The role we record for a new peer is chosen by the person at pairing. With no choice it is `.satellite`: that never opens a
    /// satellite-to-satellite exchange and never lets the peer wipe us. The old "opposite of my role" default made two satellites
    /// record each other as hub.
    static let maxCodeTries = 3
    static func recordedPeerRole(me: DeviceRole, chosen: DeviceRole?) -> DeviceRole { chosen ?? .satellite }

    /// One attempt per window. `peerRole` is what the person says the joining device is (default: satellite).
    public func openPairing(timeout: TimeInterval = 120, peerRole: DeviceRole? = nil, onCode: @escaping @Sendable (String) -> Void,
                            enterCode: @escaping @Sendable (_ peerName: String) async -> String?) throws {
        try requireEnabled()
        let w = PairingWindow(onCode: onCode, enterCode: enterCode, timeout: timeout, peerRole: peerRole)
        pairing = w
        let id = w.id
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            await self?.expirePairing(id)
        }
    }

    private func expirePairing(_ id: UUID) { if pairing?.id == id { pairing = nil } }
    public func closePairing() { pairing = nil }

    /// v2 commitment: sha256(label || eph || n). Neither side reveals its share before it holds the other's commitment.
    private func pairCommit(_ label: String, _ eph: Data, _ n: Data) -> Data { SyncCrypto.sha256(Data(label.utf8), eph, n) }

    private func handlePair(_ conn: FramedConnection, first: JSONValue) async throws {
        guard let pw = pairing else { throw SyncError.pairingNotOpen }
        pairing = nil // one attempt per window
        if first["v"]?.number == 2 && config.protocolVersion >= 2 { try await handlePairV2(conn, first: first, pw: pw); return }
        let commit = try unb64(first["c"], len: 32)
        let eph = SyncCrypto.Ephemeral()
        let nR = SyncCrypto.randomBytes(16)
        // `max: 2` tells a v2 initiator that this responder speaks v2 (it was not told the initiator does): the initiator refuses the downgrade.
        var reveal: [String: JSONValue] = ["t": .string("pair-r"), "eph": b64(eph.pub), "n": b64(nR)]
        if config.protocolVersion >= 2 { reveal["max"] = .number(2) }
        try await conn.sendJSON(.object(reveal))
        let m = try await conn.recvJSON(timeout: 10)
        let ephI = try unb64(m["eph"], len: 32), nI = try unb64(m["n"], len: 16)
        guard m["t"]?.string == "pair-i", SyncCrypto.safeEqual(SyncCrypto.sha256(ephI, nI), commit) else { throw SyncError.badMessage("commitment mismatch") }
        let t = ephI + nI + eph.pub + nR
        let secret = try SyncCrypto.dh(eph.privateKey, ephI)
        let keys = SyncCrypto.sessionKeys(secret: secret, salt: Data(), info: Data("pair".utf8) + t)
        let ch = SecureChannel(conn: conn, sendKey: keys.r2i, recvKey: keys.i2r)
        try await finishPairResponder(ch, pw: pw, sas: SyncCrypto.sas(transcript: t),
                                      pairKey: SyncCrypto.hkdf(secret, salt: t, info: Data("hariai-pairkey".utf8)), proto: nil)
    }

    /// Pairing negotiation: the version is announced in the first frame (`v: 2`) and the initiator's commitment is the v1 hash
    /// sha256(eph || n), so a v1 responder verifies it and no restart is needed. A v2 responder that was not told `v: 2` answers
    /// v1-style but marks its reveal `max: 2`; a v2 initiator refuses that reply (downgrade refused).
    /// Pairing v2, responder side: I -> R pair-commit; R -> I pair-commit-r; I -> R pair-i (reveal); R verifies it against the
    /// commitment, then R -> I pair-r (reveal). A reveal that does not match its commitment, or that is already waiting before we
    /// sent our own commitment, aborts the pairing.
    private func handlePairV2(_ conn: FramedConnection, first: JSONValue, pw: PairingWindow) async throws {
        let cI = try unb64(first["c"], len: 32)
        if conn.hasPendingFrames { throw SyncError.badMessage("reveal arrived before the commitment") }
        let eph = SyncCrypto.Ephemeral()
        let nR = SyncCrypto.randomBytes(16)
        try await conn.sendJSON(.object(["t": .string("pair-commit-r"), "v": .number(2), "c": b64(pairCommit("hariai-pair2-R", eph.pub, nR))]))
        let m = try await conn.recvJSON(timeout: 10)
        guard m["t"]?.string == "pair-i" else { throw SyncError.badMessage("bad pair message") }
        let ephI = try unb64(m["eph"], len: 32), nI = try unb64(m["n"], len: 16)
        guard SyncCrypto.safeEqual(SyncCrypto.sha256(ephI, nI), cI) else { throw SyncError.badMessage("commitment mismatch") }
        try await conn.sendJSON(.object(["t": .string("pair-r"), "eph": b64(eph.pub), "n": b64(nR)]))
        let t = ephI + nI + eph.pub + nR
        let secret = try SyncCrypto.dh(eph.privateKey, ephI)
        let keys = SyncCrypto.sessionKeys(secret: secret, salt: Data(), info: Data("pair2".utf8) + t)
        let ch = SecureChannel(conn: conn, sendKey: keys.r2i, recvKey: keys.i2r)
        try await finishPairResponder(ch, pw: pw, sas: SyncCrypto.sas(transcript: t, version: 2),
                                      pairKey: SyncCrypto.hkdf(secret, salt: t, info: Data("hariai-pairkey/2".utf8)), proto: 2)
    }

    /// The part both versions share: show the digits, wait for the joining device's `pair-ok`, make the person type the digits shown
    /// on the other device, record the peer and answer.
    private func finishPairResponder(_ ch: SecureChannel, pw: PairingWindow, sas: String, pairKey: Data, proto: Int?) async throws {
        pw.onCode(sas)
        let msg = try await ch.recv(timeout: pw.timeout)
        guard msg["t"]?.string == "pair-ok", isID(msg["id"]?.string), let pid = msg["id"]?.string, pid != store.selfID else { throw SyncError.badMessage("bad pair-ok") }
        let name = cleanName(msg["name"]?.string)
        // The person must type the code. The window's time limit also ends the question (no answer counts as "no"),
        // a wrong entry is refused, and there are at most Self.maxCodeTries entries.
        var approved = false
        for _ in 0..<Self.maxCodeTries {
            let typed: String? = await withCheckedContinuation { cont in
                let once = Once()
                let ask = pw.enterCode
                Task { let r = await ask(name); once.run { cont.resume(returning: r) } }
                Task { try? await Task.sleep(nanoseconds: UInt64(pw.timeout * 1_000_000_000)); once.run { cont.resume(returning: nil) } }
            }
            guard let typed else { throw SyncError.pairingDeclined }
            if SyncCrypto.safeEqual(Data(typed.trimmingCharacters(in: .whitespaces).utf8), Data(sas.utf8)) { approved = true; break }
        }
        guard approved else { throw SyncError.codeMismatch }
        // The joining device's role is OUR record, set by the person here. The peer's message carries no role.
        let peerRole = Self.recordedPeerRole(me: role, chosen: pw.peerRole)
        try store.addPeer(PeerRecord(id: pid, name: name, host: nil, port: nil, pairedAt: TimeStamp.now(), lastSync: nil,
                                     role: peerRole, caps: [], pending: nil, proto: proto), pairKey: pairKey)
        try await ch.send(.object(["t": .string("pair-ok"), "id": .string(store.selfID), "name": .string(store.selfName)]))
    }

    /// Join a device that is showing a code. `promptCode` asks the person for the 6 digits. `peerRole` is what the person says
    /// the device being joined is (default: satellite; the UI makes the person choose). With protocol v2 both sides commit before either
    /// reveals; `onCode` (optional) shows this device's digits too, so the other person can type them.
    public func pair(host: String, port: UInt16 = SyncService.defaultPort, timeout: TimeInterval = 120, peerRole: DeviceRole? = nil,
                     onCode: (@Sendable (String) -> Void)? = nil, promptCode: @Sendable () async -> String) async throws -> PeerRecord {
        try requireEnabled()
        let conn = try await connect(host, port)
        defer { conn.close() }
        let eph = SyncCrypto.Ephemeral()
        let nI = SyncCrypto.randomBytes(16)
        let v2 = config.protocolVersion >= 2
        try await conn.sendJSON(v2
            ? .object(["t": .string("pair-commit"), "v": .number(2), "c": b64(SyncCrypto.sha256(eph.pub, nI))])
            : .object(["t": .string("pair-commit"), "c": b64(SyncCrypto.sha256(eph.pub, nI))]))
        let r = try await conn.recvJSON(timeout: 10)
        let ephR: Data, nR: Data
        var proto = 1
        if v2, r["t"]?.string == "pair-commit-r", r["v"]?.number == 2 {
            // v2: the peer committed too. Nothing may be waiting before we reveal.
            let cR = try unb64(r["c"], len: 32)
            if conn.hasPendingFrames { throw SyncError.badMessage("reveal arrived before ours") }
            try await conn.sendJSON(.object(["t": .string("pair-i"), "eph": b64(eph.pub), "n": b64(nI)]))
            let rv = try await conn.recvJSON(timeout: 10)
            guard rv["t"]?.string == "pair-r" else { throw SyncError.badMessage("bad pair message") }
            ephR = try unb64(rv["eph"], len: 32); nR = try unb64(rv["n"], len: 16)
            guard SyncCrypto.safeEqual(pairCommit("hariai-pair2-R", ephR, nR), cR) else { throw SyncError.badMessage("commitment mismatch") }
            proto = 2
        } else {
            // A v1 peer answers with its reveal at once (it does not commit). Allowed unless this device requires v2.
            guard r["t"]?.string == "pair-r", !config.requireV2Pairing else { throw SyncError.badMessage("bad pair reply") }
            if v2, r["max"]?.number == 2 { throw SyncError.badMessage("downgrade refused: both devices speak v2") }
            ephR = try unb64(r["eph"], len: 32); nR = try unb64(r["n"], len: 16)
            try await conn.sendJSON(.object(["t": .string("pair-i"), "eph": b64(eph.pub), "n": b64(nI)]))
        }
        let t = eph.pub + nI + ephR + nR
        let secret = try SyncCrypto.dh(eph.privateKey, ephR)
        let keys = SyncCrypto.sessionKeys(secret: secret, salt: Data(), info: Data((proto == 2 ? "pair2" : "pair").utf8) + t)
        let ch = SecureChannel(conn: conn, sendKey: keys.i2r, recvKey: keys.r2i)
        let sas = SyncCrypto.sas(transcript: t, version: proto)
        onCode?(sas)
        let typed = await promptCode()
        guard SyncCrypto.safeEqual(Data(typed.utf8), Data(sas.utf8)) else { throw SyncError.codeMismatch }
        // Joining a device that was already set up: with the role on auto, this one becomes a satellite.
        let byName = Roles.effective(setting: .auto, auto: .satellite, deviceName: store.selfName, hubNames: config.hubNames) == .hub
        if store.roleSetting == .auto && store.listPeers().isEmpty && !byName { store.setAutoRole(.satellite) }
        try await ch.send(.object(["t": .string("pair-ok"), "id": .string(store.selfID), "name": .string(store.selfName)]))
        let done = try await ch.recv(timeout: timeout)
        guard done["t"]?.string == "pair-ok", isID(done["id"]?.string), let did = done["id"]?.string else { throw SyncError.badMessage("bad pair-ok") }
        let pairKey = SyncCrypto.hkdf(secret, salt: t, info: Data((proto == 2 ? "hariai-pairkey/2" : "hariai-pairkey").utf8))
        let recorded = Self.recordedPeerRole(me: role, chosen: peerRole)   // our record, not the peer's claim
        let rec = PeerRecord(id: did, name: cleanName(done["name"]?.string), host: host, port: Int(port), pairedAt: TimeStamp.now(),
                             lastSync: nil, role: recorded, caps: [], pending: nil, proto: proto == 2 ? 2 : nil)
        try store.addPeer(rec, pairKey: pairKey)
        return rec
    }

    // MARK: listener

    /// Start listening for paired devices. Tailscale mode binds ONLY to this device's Tailscale address and LAN mode ONLY to its
    /// private (RFC 1918) LAN address; never 0.0.0.0. Remotes outside the matching range are dropped. Returns the port.
    @discardableResult
    public func startListening(mode: TransportMode = .tailscale, port: UInt16 = SyncService.defaultPort) async throws -> UInt16 {
        try requireEnabled()
        await stopListening()
        #if canImport(Network)
        lastListen = (mode, port)
        restartAttempts = 0
        return try await bindListener(mode: mode, port: port, generation: generation)
        #else
        _ = (mode, port)
        throw SyncError.refused("no TCP listener on this platform")
        #endif
    }

    #if canImport(Network)
    /// Counts connections that were accepted but have not finished their TCP handshake yet.
    private final class AcceptGate: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        let limit: Int
        init(limit: Int) { self.limit = limit }
        func enter() -> Bool { lock.lock(); defer { lock.unlock() }; if n >= limit { return false }; n += 1; return true }
        func leave() { lock.lock(); n = max(0, n - 1); lock.unlock() }
    }

    private func bindListener(mode: TransportMode, port: UInt16, generation id: Int) async throws -> UInt16 {
        let bindHost: String
        var remoteOK: (@Sendable (String) -> Bool)?
        switch mode {
        case .explicit(let h): bindHost = h
        case .lan:
            #if canImport(Darwin)
            guard let ip = Tailscale.privateLANAddress() else { throw SyncError.noAddress }
            bindHost = ip
            remoteOK = { Tailscale.isPrivateLAN($0) }
            #else
            throw SyncError.noAddress
            #endif
        case .tailscale:
            #if os(macOS)
            let st = try await Tailscale.status()
            guard st.running, let ip = st.selfDevice?.ip else { throw SyncError.tailscaleNotRunning }
            bindHost = ip
            remoteOK = { Tailscale.isTailscaleIP($0) }
            #else
            throw SyncError.tailscaleNotRunning
            #endif
        }
        guard let p = NWEndpoint.Port(rawValue: port) else { throw SyncError.noAddress }
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true     // a quick restart must not fail with EADDRINUSE
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(bindHost), port: p)
        let l = try NWListener(using: params)
        let gate = AcceptGate(limit: 16)
        let check = remoteOK
        l.newConnectionHandler = { [weak self] nw in
            if let check {
                guard case .hostPort(let host, _) = nw.endpoint, check("\(host)") else { nw.cancel(); return }
            }
            guard gate.enter() else { nw.cancel(); return }
            Task {
                let conn = try? await NWFramedConnection.accepted(nw)
                gate.leave()
                guard let conn else { nw.cancel(); return }
                await self?.handleIncoming(conn)
            }
        }
        let onListener = config.onListener
        let startup = Once()
        let queue = DispatchQueue(label: "hariai.sync.listener")
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            l.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready:
                    startup.run { cont.resume() }
                case .waiting(let e):
                    // Waiting at startup (the address is not there yet) ends with the timeout below; later it means we lost the address.
                    if startup.isDone { Task { await self?.listenerLost(id, "\(e)") } } else { onListener(.waiting("\(e)")) }
                case .failed(let e):
                    if startup.isDone { Task { await self?.listenerLost(id, "\(e)") } } else { startup.run { cont.resume(throwing: e) } }
                case .cancelled:
                    startup.run { cont.resume(throwing: SyncError.closed) }
                default: break
                }
            }
            l.start(queue: queue)
            queue.asyncAfter(deadline: .now() + 10) { startup.run { l.cancel(); cont.resume(throwing: SyncError.timeout) } }
        }
        guard id == generation else { l.cancel(); throw SyncError.closed }   // stopListening ran while we were starting
        listener = l
        listeningPort = l.port?.rawValue ?? port
        restartAttempts = 0
        config.onListener(.ready(listeningPort ?? port))
        return listeningPort ?? port
    }

    /// The listener died or lost its address after it was running: tell the app, then try again a few times with a pause.
    private func listenerLost(_ id: Int, _ why: String) {
        guard id == generation else { return }
        listener?.cancel(); listener = nil
        listeningPort = nil
        config.onListener(.failed(why))
        scheduleRestart(id)
    }

    private func scheduleRestart(_ id: Int) {
        guard enabled, restartAttempts < 5 else { return }
        restartAttempts += 1
        let delay = Double(restartAttempts) * 5
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            await self?.restartListener(id)
        }
    }

    private func restartListener(_ id: Int) async {
        guard id == generation, enabled, listener == nil, let last = lastListen else { return }
        do { _ = try await bindListener(mode: last.mode, port: last.port, generation: id) }
        catch { if id == generation { config.onListener(.failed("\(error)")); scheduleRestart(id) } }
    }
    #endif

    public func stopListening() async {
        generation += 1
        #if canImport(Network)
        listener?.cancel(); listener = nil
        #endif
        listeningPort = nil
    }
}

/// Lets the router use a paired hub as the "home brain".
public struct SyncHomeBrainClient: HomeBrainClient {
    private let service: SyncService
    private let peerID: @Sendable () async -> String?

    /// `peerID` returns the id of the paired hub to ask, or nil when there is none.
    public init(service: SyncService, peerID: @escaping @Sendable () async -> String?) {
        self.service = service; self.peerID = peerID
    }

    public func ask(system: String?, messages: [ChatMessage], maxTokens: Int) -> AsyncThrowingStream<String, Error> {
        let svc = service, pid = peerID
        return makeStream { continuation in
            guard let id = await pid() else { throw BrainError.unavailable("No paired hub") }
            for try await t in svc.askHomeBrain(peerID: id, system: system, messages: messages, maxTokens: maxTokens) { continuation.yield(t) }
        }
    }

    /// Reachable AND serving: a quick TCP check, then the `caps` question. A hub in Game Mode, without a model or with HariAI closed is "down",
    /// so the router skips it until a probe says otherwise.
    public func isReachable() async -> Bool {
        guard await service.isEnabled, let id = await peerID() else { return false }
        #if canImport(Network)
        guard let peer = await service.peers().first(where: { $0.id == id }), let host = peer.host, let port = peer.port,
              let conn = try? await NWFramedConnection.connect(host: host, port: UInt16(exactly: port) ?? 0, timeout: 2) else { return false }
        conn.close()
        #endif
        let svc = service
        let caps = try? await raceTimeout(4) { try await svc.queryCaps(peerID: id) }
        return caps?.brainServing == true
    }
}
