// Built by Hari - MIT License
import XCTest
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
@testable import HariAICore

private func hex(_ s: String) -> Data { SyncCrypto.fromHex(s)! }

/// The Swift crypto must produce exactly what services/sync/crypto.js produces.
final class SyncCryptoTests: XCTestCase {
    func testKeyAgreementMatchesNode() throws {
        let a = try SyncCrypto.Ephemeral(rawPrivate: hex(SyncVectors.privA))
        let b = try SyncCrypto.Ephemeral(rawPrivate: hex(SyncVectors.privB))
        XCTAssertEqual(SyncCrypto.hex(a.pub), SyncVectors.pubA)
        XCTAssertEqual(SyncCrypto.hex(b.pub), SyncVectors.pubB)
        XCTAssertEqual(SyncCrypto.hex(try SyncCrypto.dh(a.privateKey, b.pub)), SyncVectors.secret)
        XCTAssertEqual(SyncCrypto.hex(try SyncCrypto.dh(b.privateKey, a.pub)), SyncVectors.secret)
    }

    func testPairingDerivationsMatchNode() throws {
        let secret = hex(SyncVectors.secret), t = hex(SyncVectors.pairT)
        let keys = SyncCrypto.sessionKeys(secret: secret, salt: Data(), info: Data("pair".utf8) + t)
        XCTAssertEqual(SyncCrypto.hex(keys.i2r), SyncVectors.pairI2R)
        XCTAssertEqual(SyncCrypto.hex(keys.r2i), SyncVectors.pairR2I)
        XCTAssertEqual(SyncCrypto.sas(transcript: t), SyncVectors.sas)
        let pairKey = SyncCrypto.hkdf(secret, salt: t, info: Data("hariai-pairkey".utf8))
        XCTAssertEqual(SyncCrypto.hex(pairKey), SyncVectors.pairKey)
        XCTAssertEqual(SyncCrypto.hex(SyncCrypto.hmac(pairKey, Data("R".utf8), t)), SyncVectors.macR)
        XCTAssertEqual(SyncCrypto.hex(SyncCrypto.hmac(pairKey, Data("I".utf8), t)), SyncVectors.macI)
        XCTAssertEqual(SyncCrypto.hex(SyncCrypto.sha256(Data("abc".utf8))), SyncVectors.sha)
    }

    func testSessionKeysAndFramesMatchNode() throws {
        let secret = hex(SyncVectors.secret), pairKey = hex(SyncVectors.pairKey), t = hex(SyncVectors.syncT)
        let keys = SyncCrypto.sessionKeys(secret: secret, salt: pairKey, info: Data("sync".utf8) + t)
        XCTAssertEqual(SyncCrypto.hex(keys.i2r), SyncVectors.syncI2R)
        XCTAssertEqual(SyncCrypto.hex(keys.r2i), SyncVectors.syncR2I)

        let sender = SecureChannel(conn: MemoryConnection(), sendKey: keys.i2r, recvKey: keys.r2i)
        XCTAssertEqual(SyncCrypto.hex(try sender.seal(data: Data(SyncVectors.frame0json.utf8))), SyncVectors.frame0)
        XCTAssertEqual(SyncCrypto.hex(try sender.seal(data: Data(SyncVectors.frame1json.utf8))), SyncVectors.frame1)

        // The other side (keys swapped) opens Node's frames, in order.
        let receiver = SecureChannel(conn: MemoryConnection(), sendKey: keys.r2i, recvKey: keys.i2r)
        XCTAssertEqual(String(decoding: try receiver.open(frame: hex(SyncVectors.frame0)), as: UTF8.self), SyncVectors.frame0json)
        XCTAssertEqual(String(decoding: try receiver.open(frame: hex(SyncVectors.frame1)), as: UTF8.self), SyncVectors.frame1json)
    }

    func testReorderedOrTamperedFramesFail() throws {
        let keys = SyncCrypto.sessionKeys(secret: hex(SyncVectors.secret), salt: hex(SyncVectors.pairKey), info: Data("sync".utf8) + hex(SyncVectors.syncT))
        let late = SecureChannel(conn: MemoryConnection(), sendKey: keys.r2i, recvKey: keys.i2r)
        XCTAssertThrowsError(try late.open(frame: hex(SyncVectors.frame1)), "frame 1 before frame 0 must fail")
        var bad = hex(SyncVectors.frame0)
        bad[0] ^= 1
        let tampered = SecureChannel(conn: MemoryConnection(), sendKey: keys.r2i, recvKey: keys.i2r)
        XCTAssertThrowsError(try tampered.open(frame: bad))
        XCTAssertThrowsError(try tampered.open(frame: Data([1, 2, 3])))
    }

    func testDegenerateKeyIsRefused() throws {
        let a = SyncCrypto.Ephemeral()
        XCTAssertThrowsError(try SyncCrypto.dh(a.privateKey, Data(count: 32)))
        XCTAssertThrowsError(try SyncCrypto.dh(a.privateKey, Data(count: 5)))
    }

    func testHexRoundTrip() {
        XCTAssertEqual(SyncCrypto.fromHex("00ff10"), Data([0, 255, 16]))
        XCTAssertNil(SyncCrypto.fromHex("0g"))
        XCTAssertEqual(SyncCrypto.hex(Data([0, 255, 16])), "00ff10")
    }
}

final class TailscaleTests: XCTestCase {
    func testIPRange() {
        XCTAssertTrue(Tailscale.isTailscaleIP("100.64.0.1"))
        XCTAssertTrue(Tailscale.isTailscaleIP("100.127.255.254"))
        XCTAssertFalse(Tailscale.isTailscaleIP("100.128.0.1"))
        XCTAssertFalse(Tailscale.isTailscaleIP("100.63.0.1"))
        XCTAssertFalse(Tailscale.isTailscaleIP("192.168.1.5"))
        XCTAssertFalse(Tailscale.isTailscaleIP("0.0.0.0"))
        XCTAssertFalse(Tailscale.isTailscaleIP("fe80::1"))
    }

    func testParseStatusKeepsOnlyOwnOnlineDevices() throws {
        let json = #"""
        {"BackendState":"Running",
         "Self":{"HostName":"mac-mini","DNSName":"mac-mini.tail1.ts.net.","TailscaleIPs":["100.100.1.1","fd7a::1"],"UserID":7},
         "Peer":{
           "a":{"HostName":"phone","DNSName":"phone.tail1.ts.net.","TailscaleIPs":["100.100.1.2"],"UserID":7,"Online":true,"OS":"iOS"},
           "b":{"HostName":"friend","TailscaleIPs":["100.100.1.3"],"UserID":8,"Online":true},
           "c":{"HostName":"asleep","TailscaleIPs":["100.100.1.4"],"UserID":7,"Online":false}
         }}
        """#
        let st = Tailscale.parse(try JSONValue.parse(Data(json.utf8)))
        XCTAssertTrue(st.running)
        XCTAssertEqual(st.selfDevice?.ip, "100.100.1.1")
        XCTAssertEqual(st.selfDevice?.dnsName, "mac-mini.tail1.ts.net")
        XCTAssertEqual(st.peers.map(\.name), ["phone"])
        XCTAssertFalse(Tailscale.parse(try JSONValue.parse(Data(#"{"BackendState":"Stopped"}"#.utf8))).running)
    }
}

final class NotesSyncTests: XCTestCase {
    func testPathRules() {
        XCTAssertEqual(NoteRules.safeRelPath("a/b.md"), "a/b.md")
        for bad in ["", "../x.md", "/abs.md", "a\\b.md", ".hidden.md", "a/./b.md", "x.exe", "C:/x.md", "a//b.md", "noext"] {
            XCTAssertNil(NoteRules.safeRelPath(bad), bad)
        }
    }

    func testPlanWants() {
        func e(_ h: String, _ m: Double = 1) -> ManifestEntry { ManifestEntry(h: h, m: m, s: 1) }
        let local = ["same.md": e("a"), "mine.md": e("m2"), "theirs.md": e("t1"), "both.md": e("b1")]
        let remote = ["same.md": e("a"), "mine.md": e("m1"), "theirs.md": e("t2"), "both.md": e("b2"), "new.md": e("n")]
        let base = ["same.md": "a", "mine.md": "m1", "theirs.md": "t1", "both.md": "b0"]
        XCTAssertEqual(NotesSync.planWants(local: local, remote: remote, base: base), ["both.md", "new.md", "theirs.md"])
    }

    func testConflictNameMatchesNodeFormat() {
        XCTAssertEqual(NotesSync.conflictName("dir/plan.md", device: "Test Mac!", ms: 1_793_577_600_000),
                       "dir/plan (conflict Test_Mac_ 20261102-000000).md")
    }

    func testApplyFileConflictKeepsBothVersions() throws {
        let store = NotesStore(dir: tempDir())
        try "local text".write(to: store.url(for: "n.md")!, atomically: true, encoding: .utf8)
        let local = NotesSync.buildManifest(store)
        let remoteData = Data("remote text".utf8)
        let meta = ManifestEntry(h: NotesSync.sha(remoteData), m: 9_999_999_999_999, s: remoteData.count)
        let r = NotesSync.applyFile(store: store, rel: "n.md", content: remoteData, remote: meta, local: local, base: ["n.md": "oldhash"],
                                    localName: "A", remoteName: "B")
        XCTAssertEqual(r, .conflict)
        XCTAssertEqual(store.read("n.md"), "remote text")   // remote is newer, so it wins the real name
        XCTAssertEqual(store.list().count, 2)               // and the loser is kept as a conflict copy
    }

    func testApplyFileRejectsBadHash() {
        let store = NotesStore(dir: tempDir())
        let meta = ManifestEntry(h: String(repeating: "0", count: 64), m: 1, s: 3)
        XCTAssertEqual(NotesSync.applyFile(store: store, rel: "x.md", content: Data("abc".utf8), remote: meta, local: [:], base: [:], localName: "A", remoteName: "B"), .rejected)
    }

    func testCleanManifestDropsBadEntries() throws {
        let good = String(repeating: "a", count: 64)
        let v = try JSONValue.parse(Data(#"{"ok.md":{"h":"\#(good)","m":5,"s":3},"../evil.md":{"h":"\#(good)","m":5,"s":3},"bad.md":{"h":"zz","m":5,"s":3}}"#.utf8))
        XCTAssertEqual(Array(NotesSync.cleanManifest(v).keys), ["ok.md"])
    }
}

// MARK: - end to end over an in-memory network

private final class Net: @unchecked Sendable {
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

private final class Box<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: T?
    func set(_ v: T) { lock.lock(); value = v; lock.unlock() }
    func get() -> T? { lock.lock(); defer { lock.unlock() }; return value }
    func wait(seconds: Double = 5) async -> T? {
        var waited = 0.0
        while get() == nil && waited < seconds { try? await Task.sleep(nanoseconds: 20_000_000); waited += 0.02 }
        return get()
    }
}

private struct Device {
    let name: String
    let service: SyncService
    let memory: MemoryStore
    let notes: NotesStore
    let store: SyncStore
    let settings: SettingsStore
    let root: URL
}

final class SyncEndToEndTests: XCTestCase {
    private var net: Net!
    private let gameMode = Box<Bool>()

    override func setUp() { net = Net(); gameMode.set(false) }

    private func device(_ name: String, hubNames: [String] = [], provider: Brain? = nil) -> Device {
        let root = tempDir("dev-\(name)")
        let memory = MemoryStore(url: root.appendingPathComponent("memory.md"))
        let notes = NotesStore(dir: root.appendingPathComponent("notes"))
        let settings = SettingsStore(url: nil)
        let store = SyncStore(dir: root.appendingPathComponent("sync"), deviceName: name, secrets: InMemorySecretStore())
        let flag = gameMode
        let config = SyncService.Config(memory: memory, notes: notes, settings: SettingsStoreSyncAdapter(store: settings), hubNames: hubNames,
                                        provider: provider, gameMode: { flag.get() ?? false })
        let svc = SyncService(store: store, config: config, enabled: true, connector: net.connector())
        net.services[name] = svc
        return Device(name: name, service: svc, memory: memory, notes: notes, store: store, settings: settings, root: root)
    }

    /// Pair `joiner` into `host` (the device that shows the code).
    @discardableResult
    private func pair(_ joiner: Device, into host: Device) async throws -> PeerRecord {
        let code = Box<String>()
        try await host.service.openPairing(onCode: { code.set($0) }, approve: { _, _ in true })
        return try await joiner.service.pair(host: host.name, promptCode: { await code.wait() ?? "" })
    }

    func testPairingGivesBothSidesTheKeyAndRoles() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        let rec = try await pair(phone, into: hub)
        XCTAssertEqual(rec.id, hub.store.selfID)
        XCTAssertEqual(rec.role, .hub)
        let phoneRole = await phone.service.deviceRole
        let hubRole = await hub.service.deviceRole
        XCTAssertEqual(phoneRole, .satellite)
        XCTAssertEqual(hubRole, .hub)
        XCTAssertEqual(hub.store.listPeers().first?.role, .satellite)
        XCTAssertEqual(hub.store.pairKey(phone.store.selfID), phone.store.pairKey(hub.store.selfID))
        XCTAssertEqual(phone.store.pairKey(hub.store.selfID)?.count, 32)
    }

    func testWrongCodeAbortsPairing() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        try await hub.service.openPairing(onCode: { _ in }, approve: { _, _ in true })
        do { _ = try await phone.service.pair(host: hub.name, promptCode: { "not-the-code" }); XCTFail("expected mismatch") }
        catch { XCTAssertEqual(error as? SyncError, .codeMismatch) }
        XCTAssertTrue(phone.store.listPeers().isEmpty)
        XCTAssertTrue(hub.store.listPeers().isEmpty)
    }

    func testDeclinedPairingAndOneAttemptPerWindow() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        let code = Box<String>()
        try await hub.service.openPairing(onCode: { code.set($0) }, approve: { _, _ in false })
        do { _ = try await phone.service.pair(host: hub.name, promptCode: { await code.wait() ?? "" }); XCTFail("expected failure") } catch {}
        XCTAssertTrue(hub.store.listPeers().isEmpty)
        // The window is used up: a second attempt gets nothing.
        do { _ = try await phone.service.pair(host: hub.name, promptCode: { "123456" }); XCTFail("expected failure") } catch {}
        XCTAssertTrue(hub.store.listPeers().isEmpty)
    }

    func testDisabledServiceRefusesEverything() async throws {
        let net = Net()
        let store = SyncStore(dir: tempDir(), deviceName: "off", secrets: InMemorySecretStore())
        let config = SyncService.Config(memory: MemoryStore(url: tempDir().appendingPathComponent("m.md")), notes: NotesStore(dir: tempDir()),
                                        settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil)))
        let svc = SyncService(store: store, config: config, enabled: false, connector: net.connector())
        do { _ = try await svc.pair(host: "x", promptCode: { "" }); XCTFail("expected disabled") }
        catch { XCTAssertEqual(error as? SyncError, .disabled) }
        do { try await svc.openPairing(onCode: { _ in }, approve: { _, _ in true }); XCTFail("expected disabled") }
        catch { XCTAssertEqual(error as? SyncError, .disabled) }
    }

    func testMemoryAndNotesSyncBothWays() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        try await pair(phone, into: hub)
        try hub.memory.remember("Hub fact", source: .owner, date: "2026-11-30")
        try phone.memory.remember("Phone fact", source: .local, date: "2026-11-29")
        try hub.notes.add(text: "from the hub", title: "n", date: "2026-11-30")
        try phone.notes.add(text: "from the phone", title: "p", date: "2026-11-30")

        let summary = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertTrue(summary.memoryChanged)
        XCTAssertEqual(summary.notesUpdated, 1)
        for d in [hub, phone] {
            XCTAssertEqual(Set(d.memory.entries().map(\.fact)), ["Hub fact", "Phone fact"], d.name)
            XCTAssertEqual(d.notes.read("n.md"), "from the hub\n", d.name)
            XCTAssertEqual(d.notes.read("p.md"), "from the phone\n", d.name)
        }
        XCTAssertEqual(hub.memory.read(), phone.memory.read(), "both devices converge on identical bytes")
        XCTAssertEqual(hub.store.listPeers().first?.caps, [])
        XCTAssertNotNil(phone.store.listPeers().first?.lastSync)
        // A second sync changes nothing.
        let again = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertFalse(again.memoryChanged)
        XCTAssertEqual(again.notesUpdated, 0)
    }

    func testSettingsSyncOnlyAllowlistedKeys() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        try await pair(phone, into: hub)
        hub.settings.setSynced("theme", .string("dark"), at: 1000)
        hub.settings.setSynced("apiKey", .string("never"), at: 1000)
        _ = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertEqual(phone.settings.values.synced["theme"]?.value, .string("dark"))
        XCTAssertNil(phone.settings.values.synced["apiKey"])
    }

    func testDeletesTravelAsTombstonesAndGoToTrash() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        try await pair(phone, into: hub)
        try hub.notes.add(text: "temporary", title: "x", date: "2026-11-30")
        _ = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertEqual(phone.notes.read("x.md"), "temporary\n")
        try FileManager.default.removeItem(at: phone.notes.url(for: "x.md")!)
        _ = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertNil(hub.notes.read("x.md"), "the delete reached the hub")
        let trash = hub.root.appendingPathComponent("sync/trash/notes")
        XCTAssertTrue(FileManager.default.fileExists(atPath: trash.path), "and the note is in Trash, not destroyed")
    }

    func testHomeBrainStreamsFromTheHub() async throws {
        let model = FakeBrain(id: "ollama", outcomes: [.tokens(["Hel", "lo ", "phone"])])
        let hub = device("hub-mac", hubNames: ["mac"], provider: model)
        let phone = device("phone")
        try await pair(phone, into: hub)
        let out = try await collect(phone.service.askHomeBrain(peerID: hub.store.selfID, messages: [.user("hi")]))
        XCTAssertEqual(out.joined(), "Hello phone")
        XCTAssertEqual(model.requests.first?.messages, [.user("hi")])
    }

    func testHomeBrainRefusals() async throws {
        let model = FakeBrain(id: "ollama", outcomes: [.tokens(["x"])])
        let hub = device("hub-mac", hubNames: ["mac"], provider: model)
        let phone = device("phone")
        try await pair(phone, into: hub)
        gameMode.set(true)
        do { _ = try await collect(phone.service.askHomeBrain(peerID: hub.store.selfID, messages: [.user("hi")])); XCTFail("expected refusal") }
        catch { XCTAssertEqual(error as? BrainError, .refused("game_mode")) }
        XCTAssertTrue(model.requests.isEmpty)
        gameMode.set(false)

        let bare = device("bare-mac", hubNames: ["mac"])       // a hub with no model
        let other = device("other")
        try await pair(other, into: bare)
        do { _ = try await collect(other.service.askHomeBrain(peerID: bare.store.selfID, messages: [.user("hi")])); XCTFail("expected refusal") }
        catch { XCTAssertEqual(error as? BrainError, .refused("no_model")) }
    }

    func testUnpairedOrUnknownDevicesGetNothing() async throws {
        let hub = device("hub-mac", hubNames: ["mac"], provider: FakeBrain(id: "m", outcomes: [.tokens(["secret"])]))
        let (a, b) = MemoryConnection.pair()
        Task { await hub.service.handleIncoming(b) }
        let forgedID = SyncCrypto.hex(SyncCrypto.randomBytes(16))
        try await a.sendJSON(.object(["t": .string("hello"), "id": .string(forgedID),
                                      "eph": .string(SyncCrypto.randomBytes(32).base64EncodedString()),
                                      "n": .string(SyncCrypto.randomBytes(16).base64EncodedString())]))
        do { _ = try await a.recvJSON(timeout: 3); XCTFail("an unknown device must get no answer") } catch {}
    }

    func testHubUnpairWipesTheSatelliteCache() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        try await pair(phone, into: hub)
        try hub.memory.remember("Secret-ish", source: .owner, date: "2026-11-30")
        try hub.notes.add(text: "private", title: "diary", date: "2026-11-30")
        _ = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertEqual(phone.memory.entries().count, 1)
        // The hub knows where the phone is, so the wipe is delivered at once.
        hub.store.updatePeer(phone.store.selfID) { $0.host = "phone"; $0.port = 47821 }
        let res = await hub.service.unpair(phone.store.selfID)
        XCTAssertTrue(res.removed)
        XCTAssertEqual(res.wipe, "queued")
        XCTAssertTrue(phone.memory.read().isEmpty, "satellite cache wiped")
        XCTAssertTrue(phone.notes.list().isEmpty)
        XCTAssertTrue(phone.store.listPeers().isEmpty)
        XCTAssertTrue(hub.store.listPeers().isEmpty)
        XCTAssertTrue(hub.store.pendingPeers().isEmpty)
        XCTAssertEqual(hub.memory.entries().count, 1, "the hub keeps its data")
    }

    func testSatelliteUnpairWipesItselfAtOnce() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        try await pair(phone, into: hub)
        try hub.memory.remember("A fact", source: .owner, date: "2026-11-30")
        _ = try await phone.service.sync(with: hub.store.selfID)
        let res = await phone.service.unpair(hub.store.selfID)
        XCTAssertEqual(res.wipe, "local")
        XCTAssertTrue(phone.memory.read().isEmpty)
        XCTAssertEqual(hub.memory.entries().count, 1)
    }

    func testSatelliteToSatelliteExchangesNoSensitiveData() async throws {
        let a = device("a-phone")
        let b = device("b-pad")
        a.store.setRoleSetting(.satellite); b.store.setRoleSetting(.satellite)
        try await pair(b, into: a)
        try a.memory.remember("Private", source: .owner, date: "2026-11-30")
        _ = try await b.service.sync(with: a.store.selfID)
        XCTAssertTrue(b.memory.read().isEmpty)
    }
}
