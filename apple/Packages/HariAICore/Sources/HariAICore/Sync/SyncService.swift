// Built by Hari - MIT License
import Foundation
#if canImport(Network)
import Network
#endif

/// Device sync client and server. Speaks the same protocol as services/sync (Node), version `hariai-sync/1`:
/// pairing with a 6-digit code, mutually authenticated sessions with fresh X25519 keys, ChaCha20-Poly1305 frames,
/// then memory.md / notes / settings sync, tombstoned deletes, remote wipe, and the home brain.
/// Off by default. Turning on "Devices" is the only thing that opens a listener beyond this device.
public actor SyncService {
    public struct Summary: Equatable, Sendable {
        public var memoryChanged = false
        public var notesUpdated = 0
        public var conflicts = 0
        public var settingsApplied = 0
        public var ended: String?
        public init() {}
    }

    public enum TransportMode: Sendable, Equatable {
        case tailscale            // bind only to this device's Tailscale address
        case lan                  // opt-in fallback for friends without Tailscale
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
        public var advertisedCaps: @Sendable () -> [String]
        public var onWipe: @Sendable () -> Void

        public init(memory: MemoryStore, notes: NotesStore, settings: SyncSettingsAdapter, hubNames: [String] = [],
                    provider: Brain? = nil, gameMode: @escaping @Sendable () -> Bool = { false },
                    advertisedCaps: @escaping @Sendable () -> [String] = { [] }, onWipe: @escaping @Sendable () -> Void = {}) {
            self.memory = memory; self.notes = notes; self.settings = settings; self.hubNames = hubNames
            self.provider = provider; self.gameMode = gameMode; self.advertisedCaps = advertisedCaps; self.onWipe = onWipe
        }
    }

    public typealias Connector = @Sendable (String, UInt16) async throws -> FramedConnection

    public static let defaultPort: UInt16 = 47821
    static let maxMemory = 1024 * 1024
    static let maxWants = 5000

    public let store: SyncStore
    private let config: Config
    private let connect: Connector
    private var enabled: Bool
    private var pairing: PairingWindow?
    private var brainBusy = false
    private var active = 0
    #if canImport(Network)
    private var listener: NWListener?
    #endif
    private var boundTailscale = false
    public private(set) var listeningPort: UInt16?

    struct PairingWindow {
        var id = UUID()
        var onCode: @Sendable (String) -> Void
        var approve: @Sendable (String, String) async -> Bool
        var timeout: TimeInterval
    }

    public init(store: SyncStore, config: Config, enabled: Bool = false,
                connector: @escaping Connector = SyncService.defaultConnector) {
        self.store = store; self.config = config; self.enabled = enabled; self.connect = connector
    }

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
    private func cleanName(_ s: String?) -> String {
        let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_ .-")
        let t = String((s ?? "device").filter { allowed.contains($0) }.prefix(40))
        return t.isEmpty ? "device" : t
    }
    private func cleanCaps(_ v: JSONValue?) -> [String] {
        var out: [String] = []
        for item in v?.array ?? [] {
            guard let s = item.string, !s.isEmpty, s.count <= 20 else { continue }
            if s.allSatisfy({ ch in ch.isLowercase || ch == "-" }) { out.append(s) }
            if out.count == 20 { break }
        }
        return out
    }
    private func peerRole(_ v: JSONValue?) -> DeviceRole? { v?.string.flatMap(DeviceRole.init(rawValue:)) }

    // MARK: plan (which sensitive categories flow in this session)

    private struct Plan { var sens: Bool; var useMem: Bool; var useNotes: Bool }

    private func plan(peerRole: DeviceRole?, peerSens: Bool?) -> Plan {
        let me = role
        let sens = !(me == .satellite && peerRole == .satellite) && peerSens != false
        return Plan(sens: sens, useMem: sens && (me == .hub || config.cacheMemory), useNotes: sens && (me == .hub || config.cacheNotes))
    }

    private func notePeerInfo(_ id: String, role r: DeviceRole?, caps: JSONValue?) {
        let c = cleanCaps(caps)
        store.updatePeer(id) { p in p.caps = c; if let r { p.role = r } }
    }

    // MARK: deletes, tombstones, memory helpers

    private func factKeys(_ text: String) -> [String] { MemoryFormat.parse(text).entries.map { MemoryFormat.factKey($0.fact) } }

    private func detectLocalDeletes() {
        let cur = NotesSync.buildManifest(config.notes)
        for (p, h) in store.state.seenNotes where cur[p] == nil && store.activeNoteTomb(p) == nil { store.markNoteDeleted(p, hash: h) }
        let keys = Set(factKeys(config.memory.read()))
        for k in store.state.seenFacts where !keys.contains(k) && store.activeFactTomb(k) == nil { store.markFactDeleted(k) }
        store.save()
    }

    /// Files with an active tombstone go to Trash; a file edited after the delete wins and revokes it.
    private func applyNoteTombs() {
        for (p, t) in store.state.notes where t.isActive {
            guard let u = config.notes.url(for: p), FileManager.default.fileExists(atPath: u.path),
                  let data = try? Data(contentsOf: u) else { continue }
            let mtime = ((try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date()).timeIntervalSince1970 * 1000
            if NotesSync.sha(data) == t.h || mtime.rounded(.down) <= t.d { store.trashNote(notesDir: config.notes.dir, rel: p) }
            else { store.revoke(notes: p) }
        }
        store.save()
    }

    /// Drop manifest entries the peer still has but we know were deleted; a newer remote edit revokes the delete.
    private func reconcileRemote(_ remote: [String: ManifestEntry]) -> [String: ManifestEntry] {
        var out = remote
        for (p, r) in remote {
            guard let t = store.activeNoteTomb(p) else { continue }
            if r.h == t.h || r.m <= t.d { out[p] = nil } else { store.revoke(notes: p) }
        }
        return out
    }

    private func mergeMem(_ local: String, _ remote: String) -> String {
        let r = MemoryFormat.merge(local: local, remote: remote, tombs: store.state.memory)
        let had = Set(factKeys(local))
        for e in r.removed where had.contains(MemoryFormat.factKey(e.fact)) { store.mutateState { $0.trashFacts.append(TrashedFact(fact: e.fact, source: e.source.rawValue, date: e.date, deletedAt: Date().timeIntervalSince1970 * 1000)) } }
        for k in r.revived { store.revoke(fact: k) }
        return r.text
    }

    private func localSettingsJSON() -> JSONValue {
        let f = SettingsSync.filterOut(config.settings.current(), allowlist: config.settings.allowlist)
        return (try? JSONValue.from(f)) ?? .object([:])
    }

    private func applySettings(from remote: JSONValue?) -> Int {
        guard let remote, let decoded: [String: SyncedSetting] = try? remote.decode() else { return 0 }
        let patch = SettingsSync.merge(local: config.settings.current(), remote: decoded, allowlist: config.settings.allowlist)
        if !patch.isEmpty { config.settings.apply(patch) }
        return patch.count
    }

    private func stringsJSON(_ items: [String]) -> JSONValue { .array(items.map { JSONValue.string($0) }) }
    private func capsJSON() -> JSONValue { stringsJSON(config.advertisedCaps()) }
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
                              base: [String: String], peerName: String, summary: inout Summary) async throws {
        while true {
            let m = try await ch.recv(timeout: 30)
            if m["t"]?.string == "end" { return }
            guard m["t"]?.string == "file", let path = m["path"]?.string, let meta = remote[path] else { throw SyncError.badMessage("unexpected message") }
            let content = try unb64(m["data"])
            switch NotesSync.applyFile(store: config.notes, rel: path, content: content, remote: meta, local: local, base: base,
                                       localName: store.selfName, remoteName: peerName) {
            case .updated: summary.notesUpdated += 1
            case .conflict: summary.conflicts += 1
            case .rejected: break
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
        store.save()
        store.updatePeer(peerID) { $0.lastSync = TimeStamp.now() }
    }

    // MARK: the sync conversation (inside an authenticated SecureChannel)

    private func runInitiator(_ ch: SecureChannel, peer: PeerRecord) async throws -> Summary {
        var summary = Summary()
        let mine = plan(peerRole: peer.role, peerSens: nil)
        if mine.sens { detectLocalDeletes() }
        let localMem = config.memory.read()
        let local = NotesSync.buildManifest(config.notes)
        var offer: [String: JSONValue] = [:]
        offer["t"] = .string("offer")
        offer["role"] = .string(role.rawValue)
        offer["caps"] = capsJSON()
        offer["sens"] = .bool(mine.sens)
        offer["settings"] = localSettingsJSON()
        offer["memory"] = .string(mine.sens ? localMem : "")
        offer["manifest"] = mine.sens ? manifestJSON(local) : JSONValue.object([:])
        offer["tombs"] = mine.sens ? store.exportTombs() : JSONValue.object([:])
        try await ch.send(.object(offer))
        let r = try await ch.recv(timeout: 30)
        let rt = r["t"]?.string
        if rt == "wipe" || rt == "unpair" {
            _ = try await applyControl(ch, peer: peer, kind: rt ?? "")
            summary.ended = rt
            return summary
        }
        guard rt == "reply", let remoteMem = r["memory"]?.string, remoteMem.utf8.count <= Self.maxMemory else { throw SyncError.badMessage("bad reply") }
        notePeerInfo(peer.id, role: peerRole(r["role"]), caps: r["caps"])
        let p = plan(peerRole: peerRole(r["role"]) ?? peer.role, peerSens: r["sens"]?.bool)
        summary.settingsApplied = applySettings(from: r["settings"])
        if p.sens { store.mergeInTombs(r["tombs"]) }
        if p.useNotes { applyNoteTombs() }
        if p.useMem { summary.memoryChanged = (try? config.memory.write(mergeMem(localMem, remoteMem))) ?? false }
        let localNow = p.useNotes ? NotesSync.buildManifest(config.notes) : [:]
        let remote = p.useNotes ? reconcileRemote(NotesSync.cleanManifest(r["manifest"])) : [:]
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
        notePeerInfo(peer.id, role: peerRole(o["role"]), caps: o["caps"])
        let p = plan(peerRole: peerRole(o["role"]) ?? peer.role, peerSens: o["sens"]?.bool)
        if p.sens { detectLocalDeletes() }
        let mySettings = localSettingsJSON()
        var summary = Summary()
        summary.settingsApplied = applySettings(from: o["settings"])
        if p.sens { store.mergeInTombs(o["tombs"]) }
        if p.useNotes { applyNoteTombs() }
        var merged = ""
        if p.useMem { merged = mergeMem(config.memory.read(), offMem); _ = try? config.memory.write(merged) }
        let remote = p.useNotes ? reconcileRemote(NotesSync.cleanManifest(o["manifest"])) : [:]
        let local = p.useNotes ? NotesSync.buildManifest(config.notes) : [:]
        let base = store.base(peer.id)
        let wants = p.useNotes ? NotesSync.planWants(local: local, remote: remote, base: base) : []
        var reply: [String: JSONValue] = [:]
        reply["t"] = .string("reply")
        reply["role"] = .string(role.rawValue)
        reply["caps"] = capsJSON()
        reply["sens"] = .bool(p.sens)
        reply["memory"] = .string(merged)
        reply["manifest"] = manifestJSON(local)
        reply["settings"] = mySettings
        reply["tombs"] = p.sens ? store.exportTombs() : JSONValue.object([:])
        reply["want"] = stringsJSON(wants)
        try await ch.send(.object(reply))
        let w = try await ch.recv(timeout: 30)
        guard w["t"]?.string == "want", w["paths"]?.array != nil else { throw SyncError.badMessage("bad want") }
        let outgoing = snapshotFiles(w["paths"])
        try await receiveFiles(ch, remote: remote, local: local, base: base, peerName: peer.name, summary: &summary)
        try await sendSnapshot(ch, outgoing)
        finishBase(peer.id, p)
    }

    // MARK: unpair and remote wipe

    /// 'wipe' comes from a hub and is obeyed only by a satellite; 'unpair' just drops the pairing.
    private func applyControl(_ ch: SecureChannel, peer: PeerRecord, kind: String) async throws -> Bool {
        let fromHub = peer.role == .hub
        if kind == "wipe" && !(role == .satellite && fromHub) {
            try await ch.send(.object(["t": .string("refused")]))
            return false
        }
        if kind == "wipe" || (kind == "unpair" && role == .satellite && fromHub) { wipeLocal() }
        store.removePeer(peer.id)
        try await ch.send(.object(["t": .string("ok")]))
        return true
    }

    /// A satellite's cache is only a copy: unpairing from the hub (or a remote wipe) deletes it. Moves nothing to Trash on purpose.
    private func wipeLocal() {
        let fm = FileManager.default
        try? fm.removeItem(at: config.memory.url)
        try? fm.removeItem(at: config.memory.url.appendingPathExtension("bak"))
        for n in config.notes.list() { if let u = config.notes.url(for: n.path) { try? fm.removeItem(at: u) } }
        store.wipeTrash()
        store.mutateState { $0 = SyncState() }
        config.onWipe()
    }

    public struct UnpairResult: Sendable { public var removed: Bool; public var wipe: String? }

    /// Unpairing a satellite from its hub wipes the satellite's cache; unpairing a satellite from the hub queues a
    /// remote wipe that is delivered now if the satellite is reachable, otherwise on its next contact.
    public func unpair(_ id: String) async -> UnpairResult {
        guard let peer = store.peer(id) else { return UnpairResult(removed: false, wipe: nil) }
        let me = role
        var localWipe = false
        if me == .satellite && peer.role == .hub { wipeLocal(); localWipe = true; store.setPending(id, "unpair") }
        else { store.setPending(id, (me == .hub && peer.role == .satellite) ? "wipe" : "unpair") }
        let pending = store.peer(id)?.pending
        if peer.host == nil || peer.port == nil { store.removePeer(id) }
        else if enabled { await flushPendingWipes() }
        return UnpairResult(removed: true, wipe: pending == "wipe" ? "queued" : (localWipe ? "local" : nil))
    }

    public func flushPendingWipes() async {
        for peer in store.pendingPeers() {
            guard enabled, let host = peer.host, let port = peer.port, let kind = peer.pending else { continue }
            guard let pn = port16(port), let session = try? await openSession(peer, host: host, port: pn) else { continue }
            defer { session.conn.close() }
            do {
                try await session.ch.send(.object(["t": .string(kind)]))
                let ack = try await session.ch.recv(timeout: 5)
                if ack["t"]?.string == "ok" || ack["t"]?.string == "refused" { store.removePeer(peer.id) }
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
        let session = try await openSession(peer, host: h, port: p)
        defer { session.conn.close() }
        let summary = try await runInitiator(session.ch, peer: peer)
        if store.peer(peerID) != nil { store.updatePeer(peerID) { $0.host = h; $0.port = Int(p) } }
        return summary
    }

    // MARK: home brain

    /// Ask a paired device's model. Streams tokens; throws BrainError.refused(reason) when the hub says no.
    public nonisolated func askHomeBrain(peerID: String, messages: [ChatMessage]) -> AsyncThrowingStream<String, Error> {
        let me = self
        return makeStream { continuation in try await me.runHomeBrain(peerID, messages, continuation) }
    }

    private func runHomeBrain(_ peerID: String, _ messages: [ChatMessage], _ out: AsyncThrowingStream<String, Error>.Continuation) async throws {
        try requireEnabled()
        guard let peer = store.peer(peerID), peer.pending == nil else { throw SyncError.unknownPeer }
        guard let host = peer.host, let port = peer.port else { throw SyncError.noAddress }
        guard let p16 = port16(port) else { throw SyncError.noAddress }
        let session = try await openSession(peer, host: host, port: p16)
        defer { session.conn.close() }
        let wire = messages.map { JSONValue.object(["role": .string($0.role.rawValue), "content": .string($0.content)]) }
        try await session.ch.send(.object(["t": .string("brain"), "messages": .array(wire)]))
        while true {
            let m = try await session.ch.recv(timeout: 60)
            switch m["t"]?.string ?? "" {
            case "brain-refused": throw BrainError.refused(m["reason"]?.string ?? "refused")
            case "brain-token": if let t = m["text"]?.string { out.yield(t) }
            case "brain-end": return
            default: throw SyncError.badMessage("unexpected message")
            }
        }
    }

    /// Serve the home brain to a paired device: refused while busy, in Game Mode or without a model.
    private func serveBrain(_ ch: SecureChannel, _ msg: JSONValue) async throws {
        var cleaned: [ChatMessage] = []
        var total = 0
        if let arr = msg["messages"]?.array, !arr.isEmpty, arr.count <= 50 {
            for x in arr {
                guard let r = x["role"]?.string.flatMap(ChatMessage.Role.init(rawValue:)), let c = x["content"]?.string else { cleaned = []; break }
                total += c.count
                cleaned.append(ChatMessage(role: r, content: c))
            }
        }
        let valid = !cleaned.isEmpty && total > 0 && total <= 32000
        var why: String?
        if config.gameMode() { why = "game_mode" }
        else if config.provider == nil { why = "no_model" }
        else if brainBusy { why = "busy" }
        else if !valid { why = "bad_request" }
        if let why { try await ch.send(.object(["t": .string("brain-refused"), "reason": .string(why)])); return }
        guard let provider = config.provider else { return }
        brainBusy = true
        defer { brainBusy = false }
        var tokens = 0
        do {
            for try await text in provider.stream(BrainRequest(system: nil, messages: cleaned)) {
                if config.gameMode() { try await ch.send(.object(["t": .string("brain-refused"), "reason": .string("game_mode")])); return }
                try await ch.send(.object(["t": .string("brain-token"), "text": .string(text)]))
                tokens += 1
            }
            try await ch.send(.object(["t": .string("brain-end"), "tokens": .number(Double(tokens))]))
        } catch { /* peer went away or the model failed */ }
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
            try await ch.send(.object(["t": .string(kind)]))
            let ack = try await ch.recv(timeout: 5)
            if ack["t"]?.string == "ok" || ack["t"]?.string == "refused" { store.removePeer(peerID) }
            return
        }
        switch first["t"]?.string ?? "" {
        case "offer": try await runResponder(ch, peer: peer, offer: first)
        case "wipe", "unpair": _ = try await applyControl(ch, peer: peer, kind: first["t"]?.string ?? "")
        case "brain": try await serveBrain(ch, first)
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

    /// Show the code through `onCode` on the device that is being joined, and ask the person to approve.
    /// One attempt per window.
    public func openPairing(timeout: TimeInterval = 120, onCode: @escaping @Sendable (String) -> Void,
                            approve: @escaping @Sendable (_ code: String, _ peerName: String) async -> Bool) throws {
        try requireEnabled()
        let w = PairingWindow(onCode: onCode, approve: approve, timeout: timeout)
        pairing = w
        let id = w.id
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            await self?.expirePairing(id)
        }
    }

    private func expirePairing(_ id: UUID) { if pairing?.id == id { pairing = nil } }
    public func closePairing() { pairing = nil }

    private func handlePair(_ conn: FramedConnection, first: JSONValue) async throws {
        guard let pw = pairing else { throw SyncError.pairingNotOpen }
        pairing = nil // one attempt per window
        let commit = try unb64(first["c"], len: 32)
        let eph = SyncCrypto.Ephemeral()
        let nR = SyncCrypto.randomBytes(16)
        try await conn.sendJSON(.object(["t": .string("pair-r"), "eph": b64(eph.pub), "n": b64(nR)]))
        let m = try await conn.recvJSON(timeout: 10)
        let ephI = try unb64(m["eph"], len: 32), nI = try unb64(m["n"], len: 16)
        guard m["t"]?.string == "pair-i", SyncCrypto.safeEqual(SyncCrypto.sha256(ephI, nI), commit) else { throw SyncError.badMessage("commitment mismatch") }
        let t = ephI + nI + eph.pub + nR
        let secret = try SyncCrypto.dh(eph.privateKey, ephI)
        let keys = SyncCrypto.sessionKeys(secret: secret, salt: Data(), info: Data("pair".utf8) + t)
        let ch = SecureChannel(conn: conn, sendKey: keys.r2i, recvKey: keys.i2r)
        let sas = SyncCrypto.sas(transcript: t)
        pw.onCode(sas)
        let msg = try await ch.recv(timeout: pw.timeout)
        guard msg["t"]?.string == "pair-ok", isID(msg["id"]?.string), let pid = msg["id"]?.string, pid != store.selfID else { throw SyncError.badMessage("bad pair-ok") }
        let name = cleanName(msg["name"]?.string)
        guard await pw.approve(sas, name) else { throw SyncError.pairingDeclined }
        let pairKey = SyncCrypto.hkdf(secret, salt: t, info: Data("hariai-pairkey".utf8))
        try store.addPeer(PeerRecord(id: pid, name: name, host: nil, port: nil, pairedAt: TimeStamp.now(), lastSync: nil,
                                     role: peerRole(msg["role"]), caps: [], pending: nil), pairKey: pairKey)
        try await ch.send(.object(["t": .string("pair-ok"), "id": .string(store.selfID), "name": .string(store.selfName), "role": .string(role.rawValue)]))
    }

    /// Join a device that is showing a code. `promptCode` asks the person for the 6 digits.
    public func pair(host: String, port: UInt16 = SyncService.defaultPort, timeout: TimeInterval = 120,
                     promptCode: @Sendable () async -> String) async throws -> PeerRecord {
        try requireEnabled()
        let conn = try await connect(host, port)
        defer { conn.close() }
        let eph = SyncCrypto.Ephemeral()
        let nI = SyncCrypto.randomBytes(16)
        try await conn.sendJSON(.object(["t": .string("pair-commit"), "c": b64(SyncCrypto.sha256(eph.pub, nI))]))
        let r = try await conn.recvJSON(timeout: 10)
        guard r["t"]?.string == "pair-r" else { throw SyncError.badMessage("bad pair reply") }
        let ephR = try unb64(r["eph"], len: 32), nR = try unb64(r["n"], len: 16)
        try await conn.sendJSON(.object(["t": .string("pair-i"), "eph": b64(eph.pub), "n": b64(nI)]))
        let t = eph.pub + nI + ephR + nR
        let secret = try SyncCrypto.dh(eph.privateKey, ephR)
        let keys = SyncCrypto.sessionKeys(secret: secret, salt: Data(), info: Data("pair".utf8) + t)
        let ch = SecureChannel(conn: conn, sendKey: keys.i2r, recvKey: keys.r2i)
        let sas = SyncCrypto.sas(transcript: t)
        let typed = await promptCode()
        guard SyncCrypto.safeEqual(Data(typed.utf8), Data(sas.utf8)) else { throw SyncError.codeMismatch }
        // Joining a device that was already set up: with the role on auto, this one becomes a satellite.
        let byName = Roles.effective(setting: .auto, auto: .satellite, deviceName: store.selfName, hubNames: config.hubNames) == .hub
        if store.roleSetting == .auto && store.listPeers().isEmpty && !byName { store.setAutoRole(.satellite) }
        try await ch.send(.object(["t": .string("pair-ok"), "id": .string(store.selfID), "name": .string(store.selfName), "role": .string(role.rawValue)]))
        let done = try await ch.recv(timeout: timeout)
        guard done["t"]?.string == "pair-ok", isID(done["id"]?.string), let did = done["id"]?.string else { throw SyncError.badMessage("bad pair-ok") }
        let pairKey = SyncCrypto.hkdf(secret, salt: t, info: Data("hariai-pairkey".utf8))
        let rec = PeerRecord(id: did, name: cleanName(done["name"]?.string), host: host, port: Int(port), pairedAt: TimeStamp.now(),
                             lastSync: nil, role: peerRole(done["role"]), caps: [], pending: nil)
        try store.addPeer(rec, pairKey: pairKey)
        return rec
    }

    // MARK: listener

    /// Start listening for paired devices. Tailscale mode binds ONLY to this device's Tailscale address, never 0.0.0.0,
    /// and refuses to start if Tailscale is not running. Returns the port.
    @discardableResult
    public func startListening(mode: TransportMode = .tailscale, port: UInt16 = SyncService.defaultPort) async throws -> UInt16 {
        try requireEnabled()
        await stopListening()
        var bindHost: String?
        switch mode {
        case .explicit(let h): bindHost = h
        case .lan: bindHost = nil
        case .tailscale:
            #if os(macOS)
            let st = try await Tailscale.status()
            guard st.running, let ip = st.selfDevice?.ip else { throw SyncError.tailscaleNotRunning }
            bindHost = ip
            boundTailscale = true
            #else
            throw SyncError.tailscaleNotRunning
            #endif
        }
        #if canImport(Network)
        let params = NWParameters.tcp
        guard let p = NWEndpoint.Port(rawValue: port) else { throw SyncError.noAddress }
        let l: NWListener
        if let h = bindHost {
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(h), port: p)
            l = try NWListener(using: params)
        } else {
            l = try NWListener(using: params, on: p)
        }
        let requireTailnet = boundTailscale
        l.newConnectionHandler = { [weak self] nw in
            Task {
                if requireTailnet, case .hostPort(let host, _) = nw.endpoint, !Tailscale.isTailscaleIP("\(host)") { nw.cancel(); return }
                guard let conn = try? await NWFramedConnection.accepted(nw) else { nw.cancel(); return }
                await self?.handleIncoming(conn)
            }
        }
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            let gate = NSLock(); var done = false
            l.stateUpdateHandler = { state in
                gate.lock(); defer { gate.unlock() }
                guard !done else { return }
                switch state {
                case .ready: done = true; cont.resume()
                case .failed(let e): done = true; cont.resume(throwing: e)
                default: break
                }
            }
            l.start(queue: DispatchQueue(label: "hariai.sync.listener"))
        }
        listener = l
        listeningPort = l.port?.rawValue ?? port
        return listeningPort ?? port
        #else
        throw SyncError.refused("no TCP listener on this platform")
        #endif
    }

    public func stopListening() async {
        #if canImport(Network)
        listener?.cancel(); listener = nil
        #endif
        listeningPort = nil; boundTailscale = false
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

    public func ask(messages: [ChatMessage]) -> AsyncThrowingStream<String, Error> {
        let svc = service, pid = peerID
        return makeStream { continuation in
            guard let id = await pid() else { throw BrainError.unavailable("No paired hub") }
            for try await t in svc.askHomeBrain(peerID: id, messages: messages) { continuation.yield(t) }
        }
    }

    public func isReachable() async -> Bool {
        guard await service.isEnabled, let id = await peerID(), let peer = await service.peers().first(where: { $0.id == id }),
              let host = peer.host, let port = peer.port else { return false }
        #if canImport(Network)
        guard let conn = try? await NWFramedConnection.connect(host: host, port: UInt16(exactly: port) ?? 0, timeout: 2) else { return false }
        conn.close()
        return true
        #else
        _ = (host, port)
        return false
        #endif
    }
}
