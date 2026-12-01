// Built by Hari - MIT License
import XCTest
@testable import HariAICore

// Sync protocol v2 (docs/proposals/sync-protocol-v2.md): negotiation, two-sided commit pairing, stable-id memory, per-note version
// vectors, paged tombstones, a wipe that stays queued, null-id brain errors, and the recorded wire shapes checked against
// the Node vectors (wire.json for v1, wire-v2.json for v2). Everything runs over an in-memory network.

private final class V2Net: @unchecked Sendable {
    var services: [String: SyncService] = [:]
    func connector() -> SyncService.Connector {
        { host, _ in
            guard let svc = self.services[host] else { throw SyncError.noAddress }
            let (a, b) = MemoryConnection.pair()
            Task { await svc.handleIncoming(b) }
            return a
        }
    }
}

private final class V2Box<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: T?
    func set(_ v: T) { lock.withLock { value = v } }
    func get() -> T? { lock.withLock { value } }
    func wait(seconds: Double = 5) async -> T? {
        var waited = 0.0
        while get() == nil && waited < seconds { try? await Task.sleep(nanoseconds: 20_000_000); waited += 0.02 }
        return get()
    }
}

/// Collects every JSON message the devices send (plain pairing messages and encrypted-channel messages, before encryption).
private final class Recorder: @unchecked Sendable {
    private let lock = NSLock()
    private var frames: [JSONValue] = []
    var all: [JSONValue] { lock.withLock { frames } }
    func start() { lock.withLock { frames = [] }; WireTap.shared.observer = { [self] v in lock.withLock { frames.append(v) } } }
    func stop() -> [JSONValue] { WireTap.shared.observer = nil; return all }
}

/// A connection that plays back scripted frames and records what it is sent, so a test can play a hostile peer deterministically.
/// Each scripted frame arrives once the device under test has sent `after` frames (frame 1 = its commitment, frame 2 = its reveal).
private final class ScriptedConnection: FramedConnection, @unchecked Sendable {
    private let lock = NSLock()
    private var script: [(frame: Data, after: Int)]
    private var sentCount = 0
    init(_ frames: [(JSONValue, Int)]) { script = frames.map { ((try? $0.0.serialized()) ?? Data(), $0.1) } }
    func send(_ frame: Data) async throws { lock.withLock { sentCount += 1 } }
    func recv(timeout: TimeInterval) async throws -> Data {
        let frame: Data? = lock.withLock {
            guard let next = script.first, next.after <= sentCount else { return nil }
            script.removeFirst()
            return next.frame
        }
        guard let frame else { throw SyncError.closed }
        return frame
    }
    func close() {}
    var hasPendingFrames: Bool { lock.withLock { script.first.map { $0.after <= sentCount } } ?? false }
}

private struct V2Device {
    let name: String
    let service: SyncService
    let memory: MemoryStore
    let notes: NotesStore
    let store: SyncStore
    let root: URL
    let trasher: FakeTrasher
}

private func memLine(_ t: String, _ d: String) -> String { "- \(t) (source: owner, date: \(d))\n" }
private func keysOf(_ v: JSONValue) -> String { (v.object ?? [:]).keys.sorted().joined(separator: ",") }
private func b64(_ d: Data) -> JSONValue { .string(d.base64EncodedString()) }

final class SyncV2Tests: XCTestCase {
    private var net: V2Net!
    private let gameMode = V2Box<Bool>()

    override func setUp() { net = V2Net(); gameMode.set(false) }
    override func tearDown() { WireTap.shared.observer = nil }

    private func device(_ name: String, protocolVersion: Int = 2, requireV2Pairing: Bool = false, extensions: Bool = false,
                        provider: Brain? = nil, advertised: [String] = [], confirmWipe: @escaping @Sendable () async -> Bool = { true },
                        wipeAckSeconds: TimeInterval = SyncService.wipeAckSeconds) -> V2Device {
        let root = tempDir("v2-\(name)")
        let memory = MemoryStore(url: root.appendingPathComponent("memory.md"))
        let notes = NotesStore(dir: root.appendingPathComponent("notes"))
        let store = SyncStore(dir: root.appendingPathComponent("sync"), deviceName: name, secrets: InMemorySecretStore())
        let flag = gameMode
        let trasher = FakeTrasher()
        let config = SyncService.Config(memory: memory, notes: notes, settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil)),
                                        provider: provider, gameMode: { flag.get() ?? false }, advertisedCaps: { advertised },
                                        extensions: extensions, trasher: trasher, confirmWipe: confirmWipe,
                                        protocolVersion: protocolVersion, requireV2Pairing: requireV2Pairing, wipeAckSeconds: wipeAckSeconds)
        let svc = SyncService(store: store, config: config, enabled: true, connector: net.connector())
        net.services[name] = svc
        return V2Device(name: name, service: svc, memory: memory, notes: notes, store: store, root: root, trasher: trasher)
    }

    /// `joiner` pairs into `host`; both people type the digits shown on the OTHER device.
    @discardableResult
    private func pair(_ joiner: V2Device, into host: V2Device) async throws -> PeerRecord {
        let hostCode = V2Box<String>(), joinerCode = V2Box<String>()
        try await host.service.openPairing(peerRole: .satellite, onCode: { hostCode.set($0) }, enterCode: { _ in await joinerCode.wait() })
        return try await joiner.service.pair(host: host.name, peerRole: .hub, onCode: { joinerCode.set($0) }, promptCode: { await hostCode.wait() ?? "" })
    }

    private func write(_ d: V2Device, _ rel: String, _ text: String, mtime: Double? = nil) throws {
        let u = try XCTUnwrap(d.notes.url(for: rel))
        try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try text.write(to: u, atomically: true, encoding: .utf8)
        if let mtime { try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: mtime / 1000)], ofItemAtPath: u.path) }
    }

    private func noteNames(_ d: V2Device) -> [String] { d.notes.list().map { $0.path }.sorted() }

    // MARK: negotiation

    func testNegotiationV2OnlyWhenBothSayTwoAndV1StillWorks() async throws {
        let a = device("A"), b = device("B"), o2 = device("O2", protocolVersion: 1)
        try await pair(b, into: a)
        XCTAssertEqual(a.store.peer(b.store.selfID)?.proto, 2)
        XCTAssertEqual(b.store.peer(a.store.selfID)?.proto, 2)
        try a.memory.write(memLine("likes tea", "2026-11-01"))
        let rec = Recorder(); rec.start()
        _ = try await b.service.sync(with: a.store.selfID)
        let frames = rec.stop()
        XCTAssertEqual(frames.first { $0["t"]?.string == "offer" }?["v"]?.number, 2)
        let bp = await b.service.peerProtocol(a.store.selfID)
        XCTAssertEqual(bp, 2)
        XCTAssertTrue(b.memory.read().contains("likes tea"))

        // a v1 device pairs into the v2 device: the pairing falls back to v1 and the sync is v1
        try await pair(o2, into: a)
        XCTAssertNil(a.store.peer(o2.store.selfID)?.proto)
        try o2.memory.write(memLine("likes tea", "2026-11-01") + memLine("has a dog", "2026-11-02"))
        rec.start()
        _ = try await o2.service.sync(with: a.store.selfID)
        let r2 = rec.stop()
        let offer = try XCTUnwrap(r2.first { $0["t"]?.string == "offer" })
        XCTAssertNil(offer["v"], "a v1 offer")
        XCTAssertEqual(keysOf(offer), "manifest,memory,settings,t")
        let ap = await a.service.peerProtocol(o2.store.selfID)
        XCTAssertEqual(ap, 1)
        XCTAssertTrue(a.memory.read().contains("has a dog"))

        // caps: the version is answered only to a peer that announced one
        rec.start()
        let caps = try await b.service.queryCaps(peerID: a.store.selfID)
        let capsFrames = rec.stop()
        XCTAssertEqual(caps.protocolVersion, 2)
        XCTAssertEqual(capsFrames.first { $0["t"]?.string == "caps-r" }?["protocolVersion"]?.number, 2)
        rec.start()
        let capsV1 = try await o2.service.queryCaps(peerID: a.store.selfID)
        let v1Frames = rec.stop()
        XCTAssertEqual(capsV1.protocolVersion, 1)
        XCTAssertNil(v1Frames.first { $0["t"]?.string == "caps-r" }?["protocolVersion"])
        XCTAssertNil(v1Frames.first { $0["t"]?.string == "caps" }?["protocolVersion"])
    }

    func testV2DeviceAsksOnceWhenItDoesNotKnowThePeersVersion() async throws {
        // two v1 devices paired long ago; the joiner is then upgraded to v2 (a new service over the same files)
        let v1host = device("V1HOST", protocolVersion: 1), v1joiner = device("V1JOINER", protocolVersion: 1)
        try await pair(v1joiner, into: v1host)
        let upCfg = SyncService.Config(memory: v1joiner.memory, notes: v1joiner.notes, settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil)),
                                       trasher: v1joiner.trasher, confirmWipe: { true }, protocolVersion: 2)
        let upgradedSvc = SyncService(store: v1joiner.store, config: upCfg, enabled: true, connector: net.connector())
        let v2joiner = V2Device(name: "V1JOINER", service: upgradedSvc, memory: v1joiner.memory, notes: v1joiner.notes, store: v1joiner.store,
                                root: v1joiner.root, trasher: v1joiner.trasher)
        XCTAssertNil(v2joiner.store.peer(v1host.store.selfID)?.proto)
        try v1host.memory.write(memLine("from the v1 device", "2026-11-03"))
        let rec = Recorder(); rec.start()
        _ = try await v2joiner.service.sync(with: v1host.store.selfID)
        let frames = rec.stop()
        XCTAssertNotNil(frames.first { $0["t"]?.string == "caps" }, "asked once with caps")
        XCTAssertNil(frames.first { $0["t"]?.string == "offer" }?["v"], "and then ran v1")
        XCTAssertEqual(v2joiner.store.peer(v1host.store.selfID)?.proto, 1)
        XCTAssertTrue(v2joiner.memory.read().contains("from the v1 device"))
    }

    // MARK: pairing v2

    func testPairingV2BothSidesCommitBeforeEitherReveals() async throws {
        let a = device("A"), b = device("B")
        let codes = V2Box<[String]>(); codes.set([])
        let hostCode = V2Box<String>(), joinerCode = V2Box<String>()
        try await a.service.openPairing(onCode: { hostCode.set($0); codes.set((codes.get() ?? []) + [$0]) }, enterCode: { _ in await joinerCode.wait() })
        let rec = Recorder(); rec.start()
        _ = try await b.service.pair(host: a.name, peerRole: .hub, onCode: { joinerCode.set($0); codes.set((codes.get() ?? []) + [$0]) },
                                      promptCode: { await hostCode.wait() ?? "" })
        let frames = rec.stop().filter { ($0["t"]?.string ?? "").hasPrefix("pair") }
        XCTAssertEqual(frames.map { $0["t"]?.string }, ["pair-commit", "pair-commit-r", "pair-i", "pair-r", "pair-ok", "pair-ok"])
        XCTAssertNil(frames[0]["eph"]); XCTAssertNil(frames[1]["eph"], "commitments carry no key share")
        XCTAssertEqual(frames[0]["v"]?.number, 2); XCTAssertEqual(frames[1]["v"]?.number, 2)
        let c = try XCTUnwrap(codes.get())
        XCTAssertEqual(c.count, 2)
        XCTAssertEqual(c[0], c[1])
        XCTAssertEqual(c[0].count, 6)
        XCTAssertEqual(a.store.peer(b.store.selfID)?.proto, 2)
        XCTAssertEqual(b.store.peer(a.store.selfID)?.proto, 2)
        XCTAssertEqual(a.store.pairKey(b.store.selfID), b.store.pairKey(a.store.selfID))
        // v2 labels: the digits and the key differ from what v1 would derive from the same transcript
        let t = Data(repeating: 1, count: 80)
        XCTAssertNotEqual(SyncCrypto.sas(transcript: t, version: 2), SyncCrypto.sas(transcript: t, version: 1))
        _ = try await b.service.sync(with: a.store.selfID)   // both keys agree: a session works
    }

    private func commitI(_ e: SyncCrypto.Ephemeral, _ n: Data) -> JSONValue {
        .object(["t": .string("pair-commit"), "v": .number(2), "c": b64(SyncCrypto.sha256(e.pub, n))])
    }

    func testResponderRejectsMismatchedEarlyAndMisplacedReveals() async throws {
        let r = device("R")
        // (1) a reveal that is not the committed share
        try await r.service.openPairing(onCode: { _ in }, enterCode: { _ in "000000" })
        var (a, b) = MemoryConnection.pair()
        let incoming = b
        Task { await r.service.handleIncoming(incoming) }
        try await a.sendJSON(.object(["t": .string("pair-commit"), "v": .number(2), "c": b64(Data(repeating: 7, count: 32))]))
        let cr = try await a.recvJSON(timeout: 5)
        XCTAssertEqual(cr["t"]?.string, "pair-commit-r")
        try await a.sendJSON(.object(["t": .string("pair-i"), "eph": b64(SyncCrypto.Ephemeral().pub), "n": b64(Data(repeating: 1, count: 16))]))
        do { _ = try await a.recvJSON(timeout: 2); XCTFail("the pairing must be dropped") } catch {}
        XCTAssertTrue(r.store.listPeers().isEmpty)

        // (2) the reveal is already waiting before the responder committed (pipelined)
        try await r.service.openPairing(onCode: { _ in }, enterCode: { _ in "000000" })
        (a, b) = MemoryConnection.pair()
        let e = SyncCrypto.Ephemeral(), n = Data(repeating: 2, count: 16)
        try await a.sendJSON(commitI(e, n))
        try await a.sendJSON(.object(["t": .string("pair-i"), "eph": b64(e.pub), "n": b64(n)]))
        await r.service.handleIncoming(b)
        do { _ = try await a.recvJSON(timeout: 2); XCTFail("an early reveal must be refused") } catch {}
        XCTAssertTrue(r.store.listPeers().isEmpty)

        // (3) a reveal as the very first message is not a pairing at all
        try await r.service.openPairing(onCode: { _ in }, enterCode: { _ in "000000" })
        (a, b) = MemoryConnection.pair()
        try await a.sendJSON(.object(["t": .string("pair-i"), "eph": b64(e.pub), "n": b64(n)]))
        await r.service.handleIncoming(b)
        do { _ = try await a.recvJSON(timeout: 2); XCTFail("no answer expected") } catch {}
    }

    func testInitiatorRejectsMismatchedAndEarlyReveals() async throws {
        let fe = SyncCrypto.Ephemeral(), fn = Data(repeating: 9, count: 16)
        let commitR: JSONValue = .object(["t": .string("pair-commit-r"), "v": .number(2),
                                          "c": b64(SyncCrypto.sha256(Data("hariai-pair2-R".utf8), fe.pub, fn))])
        func attempt(_ frames: [(JSONValue, Int)]) async -> Error? {
            let conn = ScriptedConnection(frames)
            let svc = SyncService(store: SyncStore(dir: tempDir("v2-init"), deviceName: "I", secrets: InMemorySecretStore()),
                                  config: SyncService.Config(memory: MemoryStore(url: tempDir("v2m").appendingPathComponent("m.md")),
                                                              notes: NotesStore(dir: tempDir("v2n")),
                                                              settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil))),
                                  enabled: true, connector: { _, _ in conn })
            do { _ = try await svc.pair(host: "x", promptCode: { "000000" }); return nil } catch { return error }
        }
        // a responder that commits, then reveals a share that is not the committed one
        let wrong: JSONValue = .object(["t": .string("pair-r"), "eph": b64(SyncCrypto.Ephemeral().pub), "n": b64(fn)])
        let mismatch = await attempt([(commitR, 1), (wrong, 2)])
        XCTAssertEqual(mismatch as? SyncError, .badMessage("commitment mismatch"))
        // the responder's reveal is already waiting when its commitment is read (it arrived before we revealed)
        let right: JSONValue = .object(["t": .string("pair-r"), "eph": b64(fe.pub), "n": b64(fn)])
        let early = await attempt([(commitR, 1), (right, 1)])
        XCTAssertEqual(early as? SyncError, .badMessage("reveal arrived before ours"))
        // a commitment, then a matching reveal after ours, then nothing wrong: it fails only at the digits (no pairing without the right code)
        let fine = await attempt([(commitR, 1), (right, 2)])
        XCTAssertEqual(fine as? SyncError, .codeMismatch)
    }

    func testV2InitiatorPairsWithAV1ResponderWithoutRestart() async throws {
        let v1 = device("OLD", protocolVersion: 1), v2 = device("NEW")
        let rec = Recorder(); rec.start()
        try await pair(v2, into: v1)
        let frames = rec.stop().filter { ($0["t"]?.string ?? "").hasPrefix("pair-") && $0["t"]?.string != "pair-ok" }
        XCTAssertEqual(frames.map { $0["t"]?.string }, ["pair-commit", "pair-r", "pair-i"])
        XCTAssertEqual(frames[0]["v"]?.number, 2, "the initiator still announces v2")
        XCTAssertNil(frames[1]["max"], "a v1 responder never marks its reveal")
        XCTAssertNil(v2.store.peer(v1.store.selfID)?.proto)
        try v1.memory.write(memLine("likes tea", "2026-11-01"))
        _ = try await v2.service.sync(with: v1.store.selfID)
        XCTAssertTrue(v2.memory.read().contains("likes tea"))
    }

    func testV2ResponderMarksV1StyleRevealAndV2InitiatorRefusesIt() async throws {
        // a v2 responder that is not told v2 (a v1 initiator, or an announcement removed on the way) marks its reveal max:2
        let r = device("R")
        try await r.service.openPairing(onCode: { _ in }, enterCode: { _ in "000000" })
        let (a, b) = MemoryConnection.pair()
        let e = SyncCrypto.Ephemeral()
        try await a.sendJSON(.object(["t": .string("pair-commit"), "c": b64(SyncCrypto.sha256(e.pub, Data(repeating: 3, count: 16)))]))
        await r.service.handleIncoming(b)
        let reply = try await a.recvJSON(timeout: 2)
        XCTAssertEqual(reply["t"]?.string, "pair-r"); XCTAssertEqual(reply["max"]?.number, 2)
        // a v2 initiator that gets such a reply aborts before it reveals
        let fake: JSONValue = .object(["t": .string("pair-r"), "eph": b64(SyncCrypto.Ephemeral().pub), "n": b64(Data(repeating: 9, count: 16)), "max": .number(2)])
        let conn = ScriptedConnection([(fake, 1)])
        let istore = SyncStore(dir: tempDir("v2-dg"), deviceName: "I", secrets: InMemorySecretStore())
        let svc = SyncService(store: istore,
                              config: SyncService.Config(memory: MemoryStore(url: tempDir("v2dm").appendingPathComponent("m.md")),
                                                          notes: NotesStore(dir: tempDir("v2dn")),
                                                          settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil))),
                              enabled: true, connector: { _, _ in conn })
        do { _ = try await svc.pair(host: "x", promptCode: { "000000" }); XCTFail("expected a refusal") }
        catch { XCTAssertEqual(error as? SyncError, .badMessage("downgrade refused: both devices speak v2")) }
        XCTAssertTrue(istore.listPeers().isEmpty)
    }

    func testPairingNegotiationVectors() throws {
        let v = try VectorFiles.load("wire-v2.json")
        let n = v["pairingNegotiation"]?.array ?? []
        XCTAssertEqual(n.count, 5)
        XCTAssertEqual(n.map { ($0["plain"]?.array ?? []).compactMap { $0["t"]?.string }.joined(separator: ",") },
                       ["pair-commit,pair-commit-r,pair-i,pair-r", "pair-commit,pair-r,pair-i", "pair-commit,pair-r,pair-i", "pair-commit,pair-r,pair-i", "pair-r"])
        XCTAssertEqual(n[4]["plain"]?.array?.first?["max"]?.number, 2)
    }

    func testRequireV2PairingRefusesAV1Responder() async throws {
        let v1 = device("OLD", protocolVersion: 1), strict = device("STRICT", requireV2Pairing: true)
        do { try await pair(strict, into: v1); XCTFail("expected a refusal") }
        catch { XCTAssertEqual(error as? SyncError, .badMessage("bad pair reply")) }
        XCTAssertTrue(strict.store.listPeers().isEmpty)
    }

    // MARK: memory v2

    func testMemoryEditsKeepTheIDConcurrentEditsKeepBothDeletesAreTombstones() async throws {
        let h = device("H"), s = device("S")
        try await pair(s, into: h)
        try h.memory.write(memLine("likes tea", "2026-11-01") + memLine("walks daily", "2026-11-05"))
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(s.memory.read(), h.memory.read())
        let hIDs = await h.service.factIDs(), sIDs = await s.service.factIDs()
        XCTAssertEqual(hIDs, sIDs)
        for id in hIDs { XCTAssertTrue(FactStore.isID(id), id) }
        // an edit travels as the same id
        try h.memory.write(memLine("likes green tea", "2026-11-01") + memLine("walks daily", "2026-11-05"))
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertTrue(s.memory.read().contains("likes green tea"))
        XCTAssertFalse(s.memory.read().contains("- likes tea"))
        let hIDs2 = await h.service.factIDs(), sIDs2 = await s.service.factIDs()
        XCTAssertEqual(hIDs2, sIDs2, "same ids after the edit")
        XCTAssertEqual(hIDs2, hIDs)
        // concurrent edits of one fact: both kept, byte-identical files
        try h.memory.write(memLine("likes strong green tea", "2026-11-01") + memLine("walks daily", "2026-11-05"))
        try s.memory.write(memLine("likes weak green tea", "2026-11-01") + memLine("walks daily", "2026-11-05"))
        _ = try await s.service.sync(with: h.store.selfID)
        for d in [h, s] { XCTAssertTrue(d.memory.read().contains("likes strong green tea")); XCTAssertTrue(d.memory.read().contains("likes weak green tea")) }
        XCTAssertEqual(h.memory.read(), s.memory.read(), "byte-identical")
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(h.memory.read().split(separator: "\n").count, 3, "no duplicates after another round")
        // a delete is a tombstone {id, hlc}; the fact goes to Trash on the other device
        try h.memory.write(memLine("walks daily", "2026-11-05") + memLine("likes weak green tea", "2026-11-01"))
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertFalse(s.memory.read().contains("strong"))
        XCTAssertTrue(s.store.state.trashFacts.contains { $0.fact.contains("strong") })
        let tombs = await h.service.factTombCount()
        XCTAssertEqual(tombs, 1)
    }

    func testFactStoreNewestStampWinsEditAfterDeleteWinsTombstonesExpireHostileInputIgnored() throws {
        var now = 1_800_000_000_000.0
        let store = FactStore(dir: tempDir("v2-fs"), node: "aaaaaaaa", now: { now })
        let id = FactStore.newID()
        func mk(_ stamp: String, _ text: String, _ anc: [String] = []) -> JSONValue {
            Fact(id: id, fact: text, source: "owner", date: "2026-11-01", hlc: stamp, anc: anc).json
        }
        func st(_ ms: Double) -> String { HLC.format(l: Int64(now - ms), c: 0, node: "bbbbbbbb") }
        let t1 = st(5000), t2 = st(4000)
        _ = store.merge(localText: "", remoteFacts: .array([mk(t1, "one")]), remoteOther: nil, remoteTombs: [])
        var r = store.merge(localText: "", remoteFacts: .array([mk(t2, "two", [t1])]), remoteOther: nil, remoteTombs: [])
        XCTAssertTrue(r.text.contains("- two ")); XCTAssertFalse(r.text.contains("- one "))
        r = store.merge(localText: "", remoteFacts: .array([mk(t1, "one")]), remoteOther: nil, remoteTombs: [])   // an older version late: an ancestor, not concurrent
        XCTAssertTrue(r.text.contains("- two "))
        r = store.merge(localText: "", remoteFacts: nil, remoteOther: nil, remoteTombs: [.object(["id": .string(id), "hlc": .string(st(3000))])])
        XCTAssertEqual(r.text, ""); XCTAssertEqual(r.removed.count, 1)
        r = store.merge(localText: "", remoteFacts: .array([mk(st(2000), "three", [t2])]), remoteOther: nil, remoteTombs: [])
        XCTAssertTrue(r.text.contains("- three "))
        let id2 = FactStore.newID()
        _ = store.merge(localText: "", remoteFacts: nil, remoteOther: nil, remoteTombs: [.object(["id": .string(id2), "hlc": .string(st(1000))])])
        XCTAssertEqual(store.exportTombs().count, 1)
        now += 91 * 24 * 3600 * 1000
        XCTAssertEqual(store.exportTombs().count, 0, "a tombstone expires 90 days after its stamp")
        let bad: [JSONValue] = [
            Fact(id: "nope", fact: "x", source: "owner", date: "2026-11-01", hlc: t1).json,
            mk(HLC.format(l: Int64(now + 3 * 86_400_000), c: 0, node: "bbbbbbbb"), "future"),
            mk(t1, "a\nb"),
            .object(["id": .string(id), "fact": .string("y"), "source": .string("root"), "date": .string("2026-11-01"), "hlc": .string(t1)]),
        ]
        XCTAssertFalse(store.merge(localText: "", remoteFacts: .array(bad), remoteOther: nil, remoteTombs: []).text.contains("future"))
        XCTAssertEqual(store.facts.count, 1, "only the valid earlier fact remains")
    }

    func testReconcileKeepsIDsAcrossEditsAndHoldsMassDeletes() {
        let store = FactStore(dir: tempDir("v2-rec"), node: "aaaaaaaa", now: { 1_800_000_000_000 })
        store.reconcile(memLine("likes green tea", "2026-11-01") + memLine("walks daily", "2026-11-05") + memLine("has a dog called Biscuit", "2026-11-06"))
        let ids = store.facts.keys.sorted()
        XCTAssertEqual(ids.count, 3)
        // same line, different date: an edit (same id, old stamp in anc)
        store.reconcile(memLine("likes green tea", "2026-11-09") + memLine("walks daily", "2026-11-05") + memLine("has a dog called Biscuit", "2026-11-06"))
        XCTAssertEqual(store.facts.keys.sorted(), ids)
        XCTAssertEqual(store.facts.values.first { $0.fact == "likes green tea" }?.anc.count, 1)
        // a reworded line that resembles the old one is an edit too
        store.reconcile(memLine("likes strong green tea", "2026-11-09") + memLine("walks daily", "2026-11-05") + memLine("has a dog called Biscuit", "2026-11-06"))
        XCTAssertEqual(store.facts.keys.sorted(), ids)
        // a line that vanished is a delete
        store.reconcile(memLine("walks daily", "2026-11-05") + memLine("has a dog called Biscuit", "2026-11-06"))
        XCTAssertEqual(store.facts.count, 2); XCTAssertEqual(store.tombs.count, 1)
        // everything vanishing at once is held, not announced
        let held = store.reconcile("", mass: { SyncService.looksLikeMassDelete(gone: $0, of: $1, nothingLeft: $2) })
        XCTAssertEqual(held, 2); XCTAssertEqual(store.facts.count, 2)
        // it survives a restart
        let again = FactStore(dir: store.file.deletingLastPathComponent(), node: "aaaaaaaa", now: { 1_800_000_000_000 })
        XCTAssertEqual(again.facts, store.facts); XCTAssertEqual(again.tombs, store.tombs); XCTAssertEqual(again.clock, store.clock)
    }

    // MARK: notes v2

    func testNotesVersionVectorsOrderEditsAndConflictsMakeTheSameCopyOnBothDevices() async throws {
        let h = device("H"), s = device("S")
        try await pair(s, into: h)
        try write(h, "a.md", "one", mtime: 1_800_000_000_000)
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(s.notes.read("a.md"), "one")
        // a plain edit on S travels, no conflict
        try write(s, "a.md", "two", mtime: 1_800_000_010_000)
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(h.notes.read("a.md"), "two")
        XCTAssertEqual(noteNames(h), ["a.md"])
        // both edit: a conflict, kept on both with the same names
        try write(h, "a.md", "from H", mtime: 1_800_000_020_000)
        try write(s, "a.md", "from S", mtime: 1_800_000_030_000)
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(noteNames(h), noteNames(s))
        let names = noteNames(s)
        XCTAssertEqual(names.count, 2)
        XCTAssertTrue(names.contains { $0.hasPrefix("a (conflict H ") && $0.hasSuffix(").md") }, names.joined(separator: ","))
        for d in [h, s] { XCTAssertEqual(d.notes.read("a.md"), "from S") }
        // the vectors merged, so more rounds change nothing
        let before = noteNames(s)
        _ = try await s.service.sync(with: h.store.selfID); _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(noteNames(s), before); XCTAssertEqual(noteNames(h), before)
    }

    func testFirstV2SyncAfterAnUpgradeDoesNotTurnEveryNoteIntoAConflict() async throws {
        // a v1 sync happens first (so the v1 base says "unchanged"); then both devices are upgraded to v2 over the same files
        let hv1 = device("H1", protocolVersion: 1), sv1 = device("S1", protocolVersion: 1)
        try await pair(sv1, into: hv1)
        try write(hv1, "n.md", "shared text", mtime: 1_800_000_000_000)
        _ = try await sv1.service.sync(with: hv1.store.selfID)
        XCTAssertEqual(sv1.notes.read("n.md"), "shared text")
        func upgraded(_ d: V2Device) -> V2Device {
            let config = SyncService.Config(memory: d.memory, notes: d.notes, settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil)),
                                            trasher: d.trasher, confirmWipe: { true }, protocolVersion: 2)
            let svc = SyncService(store: d.store, config: config, enabled: true, connector: net.connector())
            net.services[d.name] = svc
            return V2Device(name: d.name, service: svc, memory: d.memory, notes: d.notes, store: d.store, root: d.root, trasher: d.trasher)
        }
        let h = upgraded(hv1), s = upgraded(sv1)
        XCTAssertNil(s.store.peer(h.store.selfID)?.proto, "nobody has said anything about versions yet")
        let sum = try await s.service.sync(with: h.store.selfID)          // asks once with caps, then runs v2
        XCTAssertEqual(s.store.peer(h.store.selfID)?.proto, 2)
        XCTAssertEqual(sum.conflicts, 0)
        XCTAssertEqual(noteNames(h), ["n.md"]); XCTAssertEqual(noteNames(s), ["n.md"])
        try write(s, "n.md", "changed on S", mtime: 1_800_000_050_000)
        _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(h.notes.read("n.md"), "changed on S")
        XCTAssertEqual(noteNames(h), ["n.md"], "an edit after the upgrade is a plain update, not a conflict")
    }

    // MARK: tombstone paging

    func testTombstonesOverFiveHundredArePagedNotDropped() async throws {
        let h = device("H"), s = device("S")
        try await pair(s, into: h)
        await h.service.seedFactTombs(1234)
        let stamp = Double(Date().timeIntervalSince1970 * 1000)
        h.store.mutateState { st in for i in 0..<700 { st.notes["n" + String(format: "%04d", i) + ".md"] = Tombstone(d: stamp - 1000, r: 0, h: "") } }
        let rec = Recorder(); rec.start()
        _ = try await s.service.sync(with: h.store.selfID)
        let frames = rec.stop()
        XCTAssertGreaterThanOrEqual(frames.filter { $0["t"]?.string == "tombs-req" }.count, 3, "1934 items need 4 pages")
        for f in frames where f["t"]?.string == "tombs" { XCTAssertLessThanOrEqual(f["tombs"]?.array?.count ?? 0, 500) }
        let got = await s.service.factTombCount()
        XCTAssertEqual(got, 1234)
        XCTAssertEqual(s.store.state.notes.count, 700)
    }

    // MARK: wipe stays queued

    func testAQueuedWipeWithNoKnownAddressStaysPendingUntilDeliveredOrCancelled() async throws {
        XCTAssertEqual(SyncService.wipeAckSeconds, 120)
        XCTAssertEqual(SyncService.confirmSeconds, 110)
        let v = try VectorFiles.load("wire-v2.json")
        XCTAssertEqual(v["wipeAckMs"]?.number, SyncService.wipeAckSeconds * 1000)
        XCTAssertEqual(v["confirmMs"]?.number, SyncService.confirmSeconds * 1000)
        let h = device("H"), s = device("S")
        try await pair(s, into: h)           // H is the hub; S joined as satellite; H has no address for S (S dialled H)
        XCTAssertNil(h.store.peer(s.store.selfID)?.host)
        let r = await h.service.unpair(s.store.selfID)
        XCTAssertEqual(r.wipe, "queued")
        XCTAssertTrue(h.store.listPeers().isEmpty, "hidden from the paired list")
        var pending = await h.service.pendingNotices()
        XCTAssertEqual(pending.map { [$0.id, $0.kind] }, [[s.store.selfID, "wipe"]])
        XCTAssertEqual(pending.first?.hasAddress, false)
        XCTAssertNotNil(pending.first?.since)
        await h.service.flushPendingWipes()
        pending = await h.service.pendingNotices()
        XCTAssertEqual(pending.count, 1, "still pending after another try")
        let cancelled = await h.service.cancelPending(s.store.selfID)
        XCTAssertTrue(cancelled)
        pending = await h.service.pendingNotices()
        XCTAssertTrue(pending.isEmpty)
        let again = await h.service.cancelPending(s.store.selfID)
        XCTAssertFalse(again)
    }

    func testAQueuedWipeIsDeliveredWhenTheSatelliteNextConnects() async throws {
        let h = device("H"), s = device("S")
        try await pair(s, into: h)
        try s.memory.write(memLine("secret-ish thing", "2026-11-01"))
        _ = await h.service.unpair(s.store.selfID)
        var pending = await h.service.pendingNotices()
        XCTAssertEqual(pending.count, 1)
        _ = try? await s.service.sync(with: h.store.selfID)   // the satellite dials the hub; the hub answers with the notice
        for _ in 0..<60 where !(await h.service.pendingNotices()).isEmpty { try await Task.sleep(nanoseconds: 50_000_000) }
        pending = await h.service.pendingNotices()
        XCTAssertTrue(pending.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: s.memory.url.path), "parked in the Trash, not deleted")
        XCTAssertTrue(s.store.listPeers().isEmpty)
    }

    func testAnUnansweredConfirmationCountsAsNoAndARefusalCountsAsDelivered() async throws {
        let h = device("H")
        // the satellite's person does not answer in time: the answer window is ack - 10 s, here 0.3 s
        let s = device("S", confirmWipe: { try? await Task.sleep(nanoseconds: 3_000_000_000); return true }, wipeAckSeconds: 10.3)
        try await pair(s, into: h)
        try s.memory.write(memLine("keep me", "2026-11-01"))
        _ = await h.service.unpair(s.store.selfID)
        _ = try? await s.service.sync(with: h.store.selfID)
        for _ in 0..<80 where !(await h.service.pendingNotices()).isEmpty { try await Task.sleep(nanoseconds: 50_000_000) }
        let pending = await h.service.pendingNotices()
        XCTAssertTrue(pending.isEmpty, "a refusal counts as delivered")
        XCTAssertTrue(FileManager.default.fileExists(atPath: s.memory.url.path), "no answer means no wipe")
    }

    // MARK: brain: bad id

    private func channelPair() -> (server: SecureChannel, client: SecureChannel) {
        let (a, b) = MemoryConnection.pair()
        let k1 = SyncCrypto.randomBytes(32), k2 = SyncCrypto.randomBytes(32)
        return (SecureChannel(conn: a, sendKey: k1, recvKey: k2), SecureChannel(conn: b, sendKey: k2, recvKey: k1))
    }

    func testBadBrainRequestIDGetsANullIDErrorInV2AndThePlaceholderInV1() async throws {
        let v = try VectorFiles.load("wire-v2.json")
        let hub = device("HUBBRAIN", provider: FakeBrain(id: "m", outcomes: [.tokens(["x"])]))
        let cases = v["brainNullId"]?.array ?? []
        XCTAssertEqual(cases.count, 3)
        for c in cases {
            let req = try XCTUnwrap(c["req"])
            for v2 in [true, false] {
                let (server, client) = channelPair()
                try await hub.service.serveBrain(server, peerID: "p", req, v2: v2)
                let got = try await client.recv(timeout: 2)
                XCTAssertEqual(got, c[v2 ? "v2Reply" : "v1Reply"], "\(c["name"]?.string ?? "") v2=\(v2)")
            }
        }
        XCTAssertEqual(cases.first?["v2Reply"]?["id"], JSONValue.null)
    }

    func testBrainClientTreatsANullIDErrorAsTheFailureOfItsRequest() async throws {
        let (server, client) = channelPair()
        try await server.send(.object(["t": .string("brain-evt"), "id": .null, "ev": .string("error"), "code": .string("bad_request"), "message": .string("x")]))
        let stream = AsyncThrowingStream<String, Error> { c in
            Task { do { try await SyncService.pumpBrainEvents(client, reqID: "r1", out: c); c.finish() } catch { c.finish(throwing: error) } }
        }
        do { _ = try await collect(stream); XCTFail("expected a refusal") }
        catch { XCTAssertEqual(error as? BrainError, .refused("bad_request")) }
        // an event for another id is still "unexpected message"
        let (server2, client2) = channelPair()
        try await server2.send(.object(["t": .string("brain-evt"), "id": .string("other"), "ev": .string("delta"), "text": .string("x")]))
        let stream2 = AsyncThrowingStream<String, Error> { c in
            Task { do { try await SyncService.pumpBrainEvents(client2, reqID: "r1", out: c); c.finish() } catch { c.finish(throwing: error) } }
        }
        do { _ = try await collect(stream2); XCTFail("expected an error") }
        catch { XCTAssertEqual(error as? SyncError, .badMessage("unexpected message")) }
    }

    func testHomeBrainStillStreamsOverAV2Session() async throws {
        let hub = device("HUBMAC", provider: FakeBrain(id: "m", outcomes: [.tokens(["one ", "two"])])), phone = device("PHONE")
        try await pair(phone, into: hub)
        _ = try await phone.service.queryCaps(peerID: hub.store.selfID)
        let text = try await collect(phone.service.askHomeBrain(peerID: hub.store.selfID, messages: [.user("hi")])).joined()
        XCTAssertEqual(text, "one two")
    }
}

// MARK: - the recorded wire against the Node vectors

final class WireVectorTests: XCTestCase {
    private var net: V2Net!
    private let gameMode = V2Box<Bool>()

    override func setUp() { net = V2Net(); gameMode.set(false) }
    override func tearDown() { WireTap.shared.observer = nil }

    private func device(_ name: String, protocolVersion: Int, extensions: Bool = false, provider: Brain? = nil, advertised: [String] = [],
                        game: Bool = false) -> V2Device {
        let root = tempDir("wv-\(name)")
        let memory = MemoryStore(url: root.appendingPathComponent("memory.md"))
        let notes = NotesStore(dir: root.appendingPathComponent("notes"))
        let store = SyncStore(dir: root.appendingPathComponent("sync"), deviceName: name, secrets: InMemorySecretStore())
        let trasher = FakeTrasher()
        let config = SyncService.Config(memory: memory, notes: notes, settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil)),
                                        provider: provider, gameMode: { game }, advertisedCaps: { advertised }, extensions: extensions,
                                        trasher: trasher, confirmWipe: { true }, protocolVersion: protocolVersion)
        let svc = SyncService(store: store, config: config, enabled: true, connector: net.connector())
        net.services[name] = svc
        return V2Device(name: name, service: svc, memory: memory, notes: notes, store: store, root: root, trasher: trasher)
    }

    private func pair(_ joiner: V2Device, into host: V2Device) async throws {
        let hostCode = V2Box<String>(), joinerCode = V2Box<String>()
        try await host.service.openPairing(peerRole: .satellite, onCode: { hostCode.set($0) }, enterCode: { _ in await joinerCode.wait() })
        _ = try await joiner.service.pair(host: host.name, peerRole: .hub, onCode: { joinerCode.set($0) }, promptCode: { await hostCode.wait() ?? "" })
    }

    private func seed(_ d: V2Device) throws {
        try d.memory.write("- likes tea (source: owner, date: 2026-11-01)\n")
        let u = try XCTUnwrap(d.notes.url(for: "a.md"))
        try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "hello".write(to: u, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1_800_000_000)], ofItemAtPath: u.path)
    }

    private func shapes(_ frames: [JSONValue], dropPlain: Bool = false) -> [String] {
        frames.filter { !dropPlain || !["hello", "hello-r", "auth"].contains($0["t"]?.string ?? "") }.map { "\($0["t"]?.string ?? "?"):\(keysOf($0))" }
    }
    private func vectorShapes(_ j: JSONValue?, dropPlain: Bool = false) -> [String] {
        (j?.array ?? []).filter { !dropPlain || !["hello", "hello-r", "auth"].contains($0["t"]?.string ?? "") }.map { "\($0["t"]?.string ?? "?"):\($0["keys"]?.string ?? keysOf($0))" }
    }

    func testV2ScenariosHaveTheSameMessagesAndKeysAsNode() async throws {
        let w = try VectorFiles.load("wire-v2.json")
        let sc = w["scenarios"]
        let h = device("H", protocolVersion: 2, provider: FakeBrain(id: "m", outcomes: [.tokens(["one two"])])), s = device("S", protocolVersion: 2)
        let rec = Recorder(); rec.start()
        try await pair(s, into: h)
        XCTAssertEqual(shapes(rec.stop()), vectorShapes(sc?["pairing_v2"]), "pairing_v2")
        try seed(h)
        rec.start(); _ = try await s.service.sync(with: h.store.selfID)
        XCTAssertEqual(shapes(rec.stop()), vectorShapes(sc?["sync_v2"]), "sync_v2")
        rec.start(); _ = try await s.service.queryCaps(peerID: h.store.selfID)
        let caps = rec.stop()
        XCTAssertEqual(shapes(caps), vectorShapes(sc?["caps_v2"]), "caps_v2")
        XCTAssertEqual(caps.last?["protocolVersion"]?.number, 2)
        try FileManager.default.removeItem(at: try XCTUnwrap(h.notes.url(for: "a.md")))
        rec.start(); _ = try await s.service.sync(with: h.store.selfID); _ = try await s.service.sync(with: h.store.selfID)
        let withTombs = rec.stop().filter { !($0["tombs"]?.array ?? []).isEmpty }
        XCTAssertEqual(shapes(withTombs), vectorShapes(sc?["sync_v2_tombstone"]), "sync_v2_tombstone")
        for f in withTombs {
            let kinds = Set((f["tombs"]?.array ?? []).map { "\($0["k"]?.string ?? ""):\(keysOf($0).replacingOccurrences(of: ",", with: ""))" })
            XCTAssertEqual(kinds, ["n:dhkpr"])
        }
    }

    func testV1ScenariosAreExactlySpec1() async throws {
        let w = try VectorFiles.load("wire.json")
        let sc = w["scenarios"]
        for (ext, name) in [(false, "sync_spec1"), (true, "sync_extensions")] {
            let h = device("H\(name)", protocolVersion: 1, extensions: ext), s = device("S\(name)", protocolVersion: 1, extensions: ext)
            try await pair(s, into: h)
            try seed(h)
            let rec = Recorder(); rec.start()
            _ = try await s.service.sync(with: h.store.selfID)
            let frames = rec.stop()
            XCTAssertEqual(shapes(frames, dropPlain: true), vectorShapes(sc?[name], dropPlain: true), name)
            for f in frames { for k in w["forbiddenKeys"]?[f["t"]?.string ?? ""]?.array ?? [] { XCTAssertNil(f[k.string ?? ""], "\(f["t"]?.string ?? "") must not carry \(k)") } }
            if !ext { XCTAssertTrue(frames.allSatisfy { $0["tombs"] == nil }, "spec 1 carries no tombstones at all") }
        }
        // the tombstone exchange with extensions on
        let h = device("Ht", protocolVersion: 1, extensions: true), s = device("St", protocolVersion: 1, extensions: true)
        try await pair(s, into: h)
        try seed(h)
        _ = try await s.service.sync(with: h.store.selfID)
        try FileManager.default.removeItem(at: try XCTUnwrap(h.notes.url(for: "a.md")))
        let rec = Recorder(); rec.start()
        _ = try await s.service.sync(with: h.store.selfID); _ = try await s.service.sync(with: h.store.selfID)
        let frames = rec.stop()
        XCTAssertEqual(shapes(frames, dropPlain: true), vectorShapes(sc?["sync_extensions_tombstone"], dropPlain: true), "sync_extensions_tombstone")
        let tomb = frames.compactMap { $0["tombs"]?["notes"]?["a.md"] }.first
        XCTAssertEqual(tomb?["h"]?.string, NotesSync.sha(Data("hello".utf8)))
        XCTAssertEqual(keysOf(try XCTUnwrap(tomb)), "d,h,r")
    }

    func testCapsBrainAndWipeFramesMatchTheVectors() async throws {
        let w = try VectorFiles.load("wire.json")
        let sc = w["scenarios"]
        let model = FakeBrain(id: "m", outcomes: [.tokens(["one ", "two"])])
        let h = device("Hc", protocolVersion: 1, provider: model, advertised: ["voice"]), s = device("Sc", protocolVersion: 1)
        try await pair(s, into: h)
        var rec = Recorder(); rec.start()
        _ = try await s.service.queryCaps(peerID: h.store.selfID)
        XCTAssertEqual(rec.stop().filter { ["caps", "caps-r"].contains($0["t"]?.string ?? "") }, sc?["caps"]?.array ?? [], "caps")

        rec = Recorder(); rec.start()
        let text = try await collect(s.service.askHomeBrain(peerID: h.store.selfID, system: "be brief", messages: [.user("hi")], maxTokens: 256)).joined()
        let frames = rec.stop().filter { ($0["t"]?.string ?? "").hasPrefix("brain") }
        XCTAssertEqual(text, "one two")
        let want = sc?["brain"]?.array ?? []
        XCTAssertEqual(frames.count, want.count)
        for (got, exp) in zip(frames, want) {
            XCTAssertEqual(keysOf(got), keysOf(exp), exp["ev"]?.string ?? exp["t"]?.string ?? "")
            XCTAssertEqual(got["t"], exp["t"]); XCTAssertEqual(got["ev"], exp["ev"]); XCTAssertEqual(got["text"], exp["text"])
            XCTAssertEqual(got["stop_reason"], exp["stop_reason"]); XCTAssertEqual(got["usage"], exp["usage"])
            XCTAssertEqual(got["max_tokens"], exp["max_tokens"]); XCTAssertEqual(got["system"], exp["system"]); XCTAssertEqual(got["messages"], exp["messages"])
        }

        let g = device("Hg", protocolVersion: 1, provider: model, game: true), s2 = device("Sg", protocolVersion: 1)
        try await pair(s2, into: g)
        rec = Recorder(); rec.start()
        _ = try? await s2.service.queryCaps(peerID: g.store.selfID)
        XCTAssertEqual(rec.stop().filter { ["caps", "caps-r"].contains($0["t"]?.string ?? "") }, sc?["caps_game_mode"]?.array ?? [], "caps_game_mode")
        rec = Recorder(); rec.start()
        _ = try? await collect(s2.service.askHomeBrain(peerID: g.store.selfID, messages: [.user("hi")]))
        let gm = rec.stop().filter { ($0["t"]?.string ?? "").hasPrefix("brain") }
        let wantGM = sc?["brain_game_mode"]?.array ?? []
        XCTAssertEqual(keysOf(gm[1]), keysOf(wantGM[1]))
        XCTAssertEqual(gm[1]["code"], wantGM[1]["code"]); XCTAssertEqual(gm[1]["message"], wantGM[1]["message"])

        let wh = device("Hw", protocolVersion: 1, extensions: true), ws = device("Sw", protocolVersion: 1, extensions: true)
        try await pair(ws, into: wh)
        wh.store.updatePeer(ws.store.selfID) { $0.host = "Sw"; $0.port = 1 }
        rec = Recorder(); rec.start()
        _ = await wh.service.unpair(ws.store.selfID)
        let wipe = rec.stop().filter { ["wipe", "ok", "refused"].contains($0["t"]?.string ?? "") }
        XCTAssertEqual(wipe, sc?["wipe"]?.array ?? [], "wipe")
    }
}
