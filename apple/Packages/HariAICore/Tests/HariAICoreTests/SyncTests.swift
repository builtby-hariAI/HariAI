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
    let trasher: FakeTrasher
}

final class SyncEndToEndTests: XCTestCase {
    private var net: Net!
    private let gameMode = Box<Bool>()

    override func setUp() { net = Net(); gameMode.set(false) }

    private func device(_ name: String, hubNames: [String] = [], provider: Brain? = nil, extensions: Bool = false, protocolVersion: Int = 1,
                        confirmWipe: Bool = true) -> Device {
        let root = tempDir("dev-\(name)")
        let memory = MemoryStore(url: root.appendingPathComponent("memory.md"))
        let notes = NotesStore(dir: root.appendingPathComponent("notes"))
        let settings = SettingsStore(url: nil)
        let store = SyncStore(dir: root.appendingPathComponent("sync"), deviceName: name, secrets: InMemorySecretStore())
        let flag = gameMode
        let trasher = FakeTrasher()
        let config = SyncService.Config(memory: memory, notes: notes, settings: SettingsStoreSyncAdapter(store: settings), hubNames: hubNames,
                                        provider: provider, gameMode: { flag.get() ?? false },
                                        extensions: extensions, trasher: trasher, confirmWipe: { confirmWipe }, protocolVersion: protocolVersion)
        let svc = SyncService(store: store, config: config, enabled: true, connector: net.connector())
        net.services[name] = svc
        return Device(name: name, service: svc, memory: memory, notes: notes, store: store, settings: settings, root: root, trasher: trasher)
    }

    /// Pair `joiner` into `host` (the device that shows the code).
    @discardableResult
    private func pair(_ joiner: Device, into host: Device, hostRecordsJoinerAs: DeviceRole? = .satellite,
                      joinerRecordsHostAs: DeviceRole? = .hub) async throws -> PeerRecord {
        let code = Box<String>()
        try await host.service.openPairing(peerRole: hostRecordsJoinerAs, onCode: { code.set($0) }, enterCode: { _ in await code.wait() })
        return try await joiner.service.pair(host: host.name, peerRole: joinerRecordsHostAs, promptCode: { await code.wait() ?? "" })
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

    // MARK: review fixes (mac-review-4bugs)

    func testTwoSatellitesNeverRecordEachOtherAsHub() async throws {
        let a = device("tablet-a"), b = device("phone-b")
        let rec = try await pair(b, into: a, hostRecordsJoinerAs: nil, joinerRecordsHostAs: nil)   // nobody chose a role
        XCTAssertEqual(rec.role, .satellite)
        XCTAssertEqual(a.store.listPeers().first?.role, .satellite)
        XCTAssertEqual(SyncService.recordedPeerRole(me: .satellite, chosen: nil), .satellite)
        XCTAssertEqual(SyncService.recordedPeerRole(me: .hub, chosen: nil), .satellite)
        XCTAssertEqual(SyncService.recordedPeerRole(me: .satellite, chosen: .hub), .hub, "an explicit choice by the person is kept")
    }

    func testTypedCodeMustMatchAndTriesAreLimited() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        let code = Box<String>()
        let asked = Box<Int>(); asked.set(0)
        try await hub.service.openPairing(onCode: { code.set($0) }, enterCode: { _ in asked.set((asked.get() ?? 0) + 1); return "000000" })
        do { _ = try await phone.service.pair(host: hub.name, peerRole: .hub, promptCode: { await code.wait() ?? "" }); XCTFail("expected failure") } catch {}
        XCTAssertEqual(asked.get(), 3, "three tries, then the exchange is dropped")
        XCTAssertTrue(hub.store.listPeers().isEmpty)
        XCTAssertTrue(phone.store.listPeers().isEmpty)
    }

    func testTypedCodeCanBeCorrectedOnTheSecondTry() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        let code = Box<String>()
        let asked = Box<Int>(); asked.set(0)
        try await hub.service.openPairing(onCode: { code.set($0) }, enterCode: { _ in
            let n = (asked.get() ?? 0) + 1; asked.set(n)
            return n == 1 ? "000000" : await code.wait()
        })
        _ = try await phone.service.pair(host: hub.name, peerRole: .hub, promptCode: { await code.wait() ?? "" })
        XCTAssertEqual(asked.get(), 2)
        XCTAssertEqual(hub.store.listPeers().count, 1)
    }

    func testCapsWithAbsurdSpecNumberIsRefusedNotATrap() throws {
        func caps(_ spec: Double) -> JSONValue {
            .object(["t": .string("caps-r"), "spec": .number(spec), "role": .string("hub"),
                     "brain": .object(["serving": .bool(false)])])
        }
        for bad in [1e100, Double.nan, Double.infinity, -1, 1.5, 1e7] {
            XCTAssertThrowsError(try SyncService.parseCaps(caps(bad)), "\(bad)")
        }
        XCTAssertEqual(try SyncService.parseCaps(caps(1)).spec, 1)
    }

    private func waitNotBusy(_ phone: Device, _ hub: Device) async throws -> Bool {
        var isBusy = true
        for _ in 0..<100 where isBusy {
            let s = try await rawSession(from: phone, to: hub)
            try await s.send(.object(["t": .string("caps")]))
            isBusy = try await s.recv(timeout: 5)["brain"]?["busy"]?.bool ?? true
            if isBusy { try await Task.sleep(nanoseconds: 50_000_000) }
        }
        return !isBusy
    }

    func testStalledProviderIsNotBusyForeverAfterCancel() async throws {
        let (hub, phone) = try await hubAndPhone(provider: StallBrain())
        let ch = try await rawSession(from: phone, to: hub)
        try await ch.send(.object(brainReq("s1")))
        let start = try await ch.recv(timeout: 5)
        XCTAssertEqual(start["ev"]?.string, "start")
        try await ch.send(.object(["t": .string("brain-cancel"), "id": .string("s1")]))
        let released = try await waitNotBusy(phone, hub)
        XCTAssertTrue(released, "a provider that never yields must not keep the peer busy after a cancel")
    }

    func testStalledProviderIsReleasedWhenTheConnectionDrops() async throws {
        let (hub, phone) = try await hubAndPhone(provider: StallBrain())
        let ch = try await rawSession(from: phone, to: hub)
        try await ch.send(.object(brainReq("s2")))
        _ = try await ch.recv(timeout: 5)
        ch.conn.close()
        let released = try await waitNotBusy(phone, hub)
        XCTAssertTrue(released)
    }

    func testWrongCodeAbortsPairing() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        try await hub.service.openPairing(onCode: { _ in }, enterCode: { _ in "000000" })
        do { _ = try await phone.service.pair(host: hub.name, peerRole: .hub, promptCode: { "not-the-code" }); XCTFail("expected mismatch") }
        catch { XCTAssertEqual(error as? SyncError, .codeMismatch) }
        XCTAssertTrue(phone.store.listPeers().isEmpty)
        XCTAssertTrue(hub.store.listPeers().isEmpty)
    }

    func testDeclinedPairingAndOneAttemptPerWindow() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        let code = Box<String>()
        try await hub.service.openPairing(onCode: { code.set($0) }, enterCode: { _ in nil })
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
        do { try await svc.openPairing(onCode: { _ in }, enterCode: { _ in "000000" }); XCTFail("expected disabled") }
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
        let hub = device("hub-mac", hubNames: ["mac"], extensions: true)
        let phone = device("phone", extensions: true)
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
        let hub = device("hub-mac", hubNames: ["mac"], extensions: true)
        let phone = device("phone", extensions: true)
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

    // MARK: spec conformance (hari-app-kit spec/ at main): caps, brain-req/brain-evt, roles, wipe

    /// Open an authenticated session as `client` to `host` by hand, so a test can send any first message.
    private func rawSession(from client: Device, to host: Device) async throws -> SecureChannel {
        let (a, b) = MemoryConnection.pair()
        Task { await host.service.handleIncoming(b) }
        let pairKey = try XCTUnwrap(client.store.pairKey(host.store.selfID))
        let eph = SyncCrypto.Ephemeral()
        let nI = SyncCrypto.randomBytes(16)
        try await a.sendJSON(.object(["t": .string("hello"), "id": .string(client.store.selfID),
                                      "eph": .string(eph.pub.base64EncodedString()), "n": .string(nI.base64EncodedString())]))
        let r = try await a.recvJSON(timeout: 5)
        let ephR = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(r["eph"]?.string)))
        let nR = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(r["n"]?.string)))
        let t = try XCTUnwrap(SyncCrypto.fromHex(client.store.selfID)) + eph.pub + nI + ephR + nR
        try await a.sendJSON(.object(["t": .string("auth"), "mac": .string(SyncCrypto.hmac(pairKey, Data("I".utf8), t).base64EncodedString())]))
        let keys = SyncCrypto.sessionKeys(secret: try SyncCrypto.dh(eph.privateKey, ephR), salt: pairKey, info: Data("sync".utf8) + t)
        return SecureChannel(conn: a, sendKey: keys.i2r, recvKey: keys.r2i)
    }

    private func hubAndPhone(provider: Brain? = nil, extensions: Bool = false, confirmWipe: Bool = true) async throws -> (hub: Device, phone: Device) {
        let hub = device("hub-mac", hubNames: ["mac"], provider: provider, extensions: extensions)
        let phone = device("phone", extensions: extensions, confirmWipe: confirmWipe)
        try await pair(phone, into: hub)
        return (hub, phone)
    }

    private func brainReq(_ id: String, _ text: String = "hi", maxTokens: Double = 256) -> [String: JSONValue] {
        ["t": .string("brain-req"), "id": .string(id),
         "messages": .array([.object(["role": .string("user"), "content": .string(text)])]),
         "max_tokens": .number(maxTokens), "stream": .bool(true)]
    }

    func testCapsAnswersWithTheSchemaShape() async throws {
        let (hub, phone) = try await hubAndPhone(provider: FakeBrain(id: "m", outcomes: [.tokens(["x"])]))
        let ch = try await rawSession(from: phone, to: hub)
        try await ch.send(.object(["t": .string("caps")]))
        let r = try await ch.recv(timeout: 5)
        XCTAssertEqual(Set(try XCTUnwrap(r.object).keys), ["t", "spec", "role", "app_version", "brain", "game_mode", "features"])
        XCTAssertEqual(r["t"]?.string, "caps-r")
        XCTAssertEqual(r["spec"]?.number, 1)
        XCTAssertEqual(r["role"]?.string, "hub")
        XCTAssertEqual(r["brain"]?["serving"]?.bool, true)
        XCTAssertEqual(r["game_mode"]?.bool, false)
        let feats = (r["features"]?.array ?? []).compactMap(\.string)
        XCTAssertTrue(Set(feats).isSubset(of: ["memory", "notes", "settings", "brain", "voice", "pc_manager"]), "\(feats)")
        XCTAssertTrue(feats.contains("brain"))
    }

    func testQueryCapsReportsNotServingInGameModeOrWithoutAModel() async throws {
        let (hub, phone) = try await hubAndPhone(provider: FakeBrain(id: "m", outcomes: [.tokens(["x"])]))
        var caps = try await phone.service.queryCaps(peerID: hub.store.selfID)
        XCTAssertTrue(caps.brainServing)
        XCTAssertEqual(caps.role, "hub")
        gameMode.set(true)
        caps = try await phone.service.queryCaps(peerID: hub.store.selfID)
        XCTAssertFalse(caps.brainServing, "Game Mode means the hub is not serving")
        XCTAssertTrue(caps.gameMode)
        gameMode.set(false)
        let bare = device("bare-mac", hubNames: ["mac"])
        let other = device("other")
        try await pair(other, into: bare)
        let c2 = try await other.service.queryCaps(peerID: bare.store.selfID)
        XCTAssertFalse(c2.brainServing, "no model, not serving")
    }

    func testBrainRequestFollowsTheFixtureExchange() async throws {
        let model = FakeBrain(id: "m", outcomes: [.tokens(["Paris", " is the capital."])])
        let (hub, phone) = try await hubAndPhone(provider: model)
        let ch = try await rawSession(from: phone, to: hub)
        try await ch.send(.object(brainReq("r1", "What is the capital of France?")))
        var evs: [JSONValue] = []
        while true {
            let m = try await ch.recv(timeout: 5)
            evs.append(m)
            if m["ev"]?.string == "stop" || m["ev"]?.string == "error" { break }
        }
        XCTAssertEqual(evs.first?["ev"]?.string, "start")
        XCTAssertTrue(evs.allSatisfy { $0["t"]?.string == "brain-evt" && $0["id"]?.string == "r1" })
        XCTAssertEqual(evs.compactMap { $0["ev"]?.string == "delta" ? $0["text"]?.string : nil }.joined(), "Paris is the capital.")
        XCTAssertEqual(evs.last?["ev"]?.string, "stop")
        XCTAssertEqual(evs.last?["stop_reason"]?.string, "end_turn")
        XCTAssertEqual(model.requests.first?.maxTokens, 256)
    }

    func testBrainRequestRefusedInGameModeWithAnErrorEventAndNoStart() async throws {
        let model = FakeBrain(id: "m", outcomes: [.tokens(["x"])])
        let (hub, phone) = try await hubAndPhone(provider: model)
        gameMode.set(true)
        let ch = try await rawSession(from: phone, to: hub)
        try await ch.send(.object(brainReq("r2")))
        let m = try await ch.recv(timeout: 5)
        XCTAssertEqual(m["t"]?.string, "brain-evt")
        XCTAssertEqual(m["id"]?.string, "r2")
        XCTAssertEqual(m["ev"]?.string, "error")
        XCTAssertEqual(m["code"]?.string, "game_mode")
        XCTAssertLessThanOrEqual(m["message"]?.string?.count ?? 999, 300)
        XCTAssertTrue(model.requests.isEmpty)
    }

    func testBrainCancelStopsTheStreamWithCancelled() async throws {
        let (hub, phone) = try await hubAndPhone(provider: SlowBrain())
        let ch = try await rawSession(from: phone, to: hub)
        try await ch.send(.object(brainReq("r3", "Write a long story", maxTokens: 4096)))
        var deltas = 0
        while true {
            let m = try await ch.recv(timeout: 5)
            if m["ev"]?.string == "delta" { deltas += 1; break }
        }
        try await ch.send(.object(["t": .string("brain-cancel"), "id": .string("r3")]))
        var last: JSONValue?
        while true {
            let m = try await ch.recv(timeout: 5)
            if m["ev"]?.string == "delta" { deltas += 1; continue }
            last = m; break
        }
        XCTAssertEqual(last?["ev"]?.string, "stop")
        XCTAssertEqual(last?["stop_reason"]?.string, "cancelled")
        XCTAssertLessThan(deltas, 150, "the stream stopped early")
    }

    func testOldStyleBrainMessageGetsNothing() async throws {
        let model = FakeBrain(id: "m", outcomes: [.tokens(["secret"])])
        let (hub, phone) = try await hubAndPhone(provider: model)
        let ch = try await rawSession(from: phone, to: hub)
        try await ch.send(.object(["t": .string("brain"), "messages": .array([.object(["role": .string("user"), "content": .string("hi")])])]))
        do { _ = try await ch.recv(timeout: 3); XCTFail("the pre-spec `brain` message must not be answered") } catch {}
        XCTAssertTrue(model.requests.isEmpty)
    }

    func testBrainRequestLimitsAndShape() async throws {
        let model = FakeBrain(id: "m", outcomes: [.tokens(["x"])])
        let (hub, phone) = try await hubAndPhone(provider: model)
        func firstReply(_ body: [String: JSONValue]) async throws -> JSONValue {
            let ch = try await rawSession(from: phone, to: hub)
            try await ch.send(.object(body))
            return try await ch.recv(timeout: 5)
        }
        var many = brainReq("big")
        many["messages"] = .array((0..<201).map { _ in .object(["role": .string("user"), "content": .string("x")]) })
        let tooMany = try await firstReply(many)
        XCTAssertEqual(tooMany["code"]?.string, "too_large")
        var sys = brainReq("sys")
        sys["messages"] = .array([.object(["role": .string("system"), "content": .string("nope")])])
        let sysRole = try await firstReply(sys)
        XCTAssertEqual(sysRole["code"]?.string, "bad_request", "system is a separate field, not a message role")
        var noTokens = brainReq("nt"); noTokens["max_tokens"] = nil
        let noMax = try await firstReply(noTokens)
        XCTAssertEqual(noMax["code"]?.string, "bad_request")
        let huge = try await firstReply(brainReq("huge", maxTokens: 32769))
        XCTAssertEqual(huge["code"]?.string, "bad_request")
        let badID = try await firstReply(brainReq("bad id!"))
        XCTAssertEqual(badID["code"]?.string, "bad_request")
        XCTAssertTrue(model.requests.isEmpty)
    }

    func testSystemPromptTravelsAsItsOwnField() async throws {
        let model = FakeBrain(id: "m", outcomes: [.tokens(["ok"])])
        let (hub, phone) = try await hubAndPhone(provider: model)
        let out = try await collect(phone.service.askHomeBrain(peerID: hub.store.selfID, system: "Be brief.", messages: [.user("hi")], maxTokens: 99))
        XCTAssertEqual(out.joined(), "ok")
        XCTAssertEqual(model.requests.first?.system, "Be brief.")
        XCTAssertEqual(model.requests.first?.messages, [.user("hi")])
        XCTAssertEqual(model.requests.first?.maxTokens, 99)
    }

    func testPeerCannotMakeItselfHubOrWipeASatellite() async throws {
        let hub = device("hub-mac", hubNames: ["mac"], extensions: true)
        let phone = device("phone", extensions: true)
        try await pair(phone, into: hub)
        try phone.memory.remember("keep me", source: .owner, date: "2026-11-30")
        // Another paired device that the user recorded as a satellite claims to be the hub and sends a wipe.
        let x = device("x-pad", extensions: true)
        try await pair(x, into: phone, hostRecordsJoinerAs: .satellite, joinerRecordsHostAs: .satellite)
        let ch = try await rawSession(from: x, to: phone)
        try await ch.send(.object(["t": .string("wipe"), "role": .string("hub")]))
        let r = try await ch.recv(timeout: 5)
        XCTAssertEqual(r["t"]?.string, "refused")
        XCTAssertEqual(phone.memory.entries().count, 1)
        XCTAssertEqual(phone.store.peer(x.store.selfID)?.role, .satellite, "the recorded role did not move")
        // A sync offer that claims a role changes nothing either.
        let ch2 = try await rawSession(from: x, to: phone)
        try await ch2.send(.object(["t": .string("offer"), "role": .string("hub"), "memory": .string(""), "manifest": .object([:]), "settings": .object([:])]))
        _ = try? await ch2.recv(timeout: 5)
        XCTAssertEqual(phone.store.peer(x.store.selfID)?.role, .satellite)
        XCTAssertEqual(phone.memory.entries().count, 1)
    }

    func testWipeFromTheRecordedHubAsksFirstAndGoesToTheTrash() async throws {
        let hub = device("hub-mac", hubNames: ["mac"], extensions: true)
        let phone = device("phone", extensions: true, confirmWipe: false)
        try await pair(phone, into: hub)
        try hub.memory.remember("A fact", source: .owner, date: "2026-11-30")
        try hub.notes.add(text: "private", title: "diary", date: "2026-11-30")
        _ = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertEqual(phone.memory.entries().count, 1)
        hub.store.updatePeer(phone.store.selfID) { $0.host = "phone"; $0.port = 47821 }
        _ = await hub.service.unpair(phone.store.selfID)
        XCTAssertEqual(phone.memory.entries().count, 1, "the person said no, so nothing was removed")
        XCTAssertEqual(phone.notes.list().count, 1)

        let hub2 = device("hub2-mac", hubNames: ["mac"], extensions: true)
        let phone2 = device("phone2", extensions: true, confirmWipe: true)
        try await pair(phone2, into: hub2)
        try hub2.memory.remember("B fact", source: .owner, date: "2026-11-30")
        _ = try await phone2.service.sync(with: hub2.store.selfID)
        hub2.store.updatePeer(phone2.store.selfID) { $0.host = "phone2"; $0.port = 47821 }
        _ = await hub2.service.unpair(phone2.store.selfID)
        XCTAssertTrue(phone2.memory.read().isEmpty)
        let parked = (try? FileManager.default.contentsOfDirectory(atPath: phone2.trasher.trashDir.path)) ?? []
        XCTAssertFalse(parked.isEmpty, "moved to the Trash, not deleted")
    }

    func testWipeAndUnpairNoticesAreIgnoredWithoutExtensions() async throws {
        let (hub, phone) = try await hubAndPhone()
        try phone.memory.remember("mine", source: .owner, date: "2026-11-30")
        let ch = try await rawSession(from: hub, to: phone)
        try await ch.send(.object(["t": .string("wipe")]))
        do { _ = try await ch.recv(timeout: 3); XCTFail("no answer expected: wipe is not in the spec") } catch {}
        XCTAssertEqual(phone.memory.entries().count, 1)
        XCTAssertNotNil(phone.store.peer(hub.store.selfID))
    }

    func testMissingNotesFolderNeverMakesTombstones() async throws {
        let hub = device("hub-mac", hubNames: ["mac"], extensions: true)
        let phone = device("phone", extensions: true)
        try await pair(phone, into: hub)
        for i in 1...3 { try hub.notes.add(text: "n\(i)", title: "note\(i)", date: "2026-11-30") }
        _ = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertEqual(phone.notes.list().count, 3)
        try FileManager.default.removeItem(at: phone.notes.dir)      // an unmounted volume, an eviction
        _ = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertTrue(phone.store.state.notes.isEmpty, "no tombstones")
        XCTAssertEqual(hub.notes.list().count, 3)
        XCTAssertTrue(hub.store.state.notes.isEmpty)
    }

    func testMostNotesVanishingAtOnceIsHeldNotAnnounced() async throws {
        let hub = device("hub-mac", hubNames: ["mac"], extensions: true)
        let phone = device("phone", extensions: true)
        try await pair(phone, into: hub)
        for i in 1...6 { try hub.notes.add(text: "n\(i)", title: "note\(i)", date: "2026-11-30") }
        _ = try await phone.service.sync(with: hub.store.selfID)
        for i in 1...5 { try FileManager.default.removeItem(at: phone.notes.url(for: "note\(i).md")!) }
        let s = try await phone.service.sync(with: hub.store.selfID)
        XCTAssertEqual(s.deletesHeld, 5)
        XCTAssertTrue(phone.store.state.notes.isEmpty)
        XCTAssertEqual(hub.notes.list().count, 6, "nothing was trashed on the hub")
    }

    func testPeerRecordsComeFromPairingNotFromTheWire() async throws {
        let hub = device("hub-mac", hubNames: ["mac"])
        let phone = device("phone")
        let rec = try await pair(phone, into: hub, hostRecordsJoinerAs: .satellite, joinerRecordsHostAs: .hub)
        XCTAssertEqual(rec.role, .hub)
        XCTAssertEqual(hub.store.peer(phone.store.selfID)?.role, .satellite)
        // The user can change it locally.
        await hub.service.setPeerRole(phone.store.selfID, .hub)
        XCTAssertEqual(hub.store.peer(phone.store.selfID)?.role, .hub)
    }

    func testSatelliteToSatelliteExchangesNoSensitiveData() async throws {
        let a = device("a-phone")
        let b = device("b-pad")
        a.store.setRoleSetting(.satellite); b.store.setRoleSetting(.satellite)
        try await pair(b, into: a, hostRecordsJoinerAs: .satellite, joinerRecordsHostAs: .satellite)
        try a.memory.remember("Private", source: .owner, date: "2026-11-30")
        _ = try await b.service.sync(with: a.store.selfID)
        XCTAssertTrue(b.memory.read().isEmpty)
    }
}

/// A model that answers slowly, so a test can cancel it half way.
final class SlowBrain: Brain, @unchecked Sendable {
    let id = "slow"
    let kind: BrainKind = .local
    func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { c in
            let task = Task {
                for i in 0..<200 {
                    if Task.isCancelled { break }
                    c.yield("t\(i) ")
                    try? await Task.sleep(nanoseconds: 20_000_000)
                }
                c.finish()
            }
            c.onTermination = { _ in task.cancel() }
        }
    }
    func probe() async -> Bool { true }
}

/// A model that accepts the request and then never yields or finishes.
final class StallBrain: Brain, @unchecked Sendable {
    let id = "stall"
    let kind: BrainKind = .local
    func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> { AsyncThrowingStream { _ in } }
    func probe() async -> Bool { true }
}
