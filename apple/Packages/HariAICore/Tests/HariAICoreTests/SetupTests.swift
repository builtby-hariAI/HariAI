// Built by Hari - MIT License
import XCTest
import Foundation
@testable import HariAICore

/// Every vector under Vectors/setup/ was generated from the real kit package (see Vectors/setup/generator/), so the
/// Swift setup backend must answer exactly like the Windows/Node one.
final class SetupTests: XCTestCase {
    static func load(_ name: String) throws -> JSONValue {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Vectors/setup")
        return try JSONValue.parse(try Data(contentsOf: dir.appendingPathComponent(name)))
    }
    private func cases(_ file: String) throws -> [JSONValue] { try Self.load(file)["cases"]?.array ?? [] }
    private func name(_ c: JSONValue) -> String { c["name"]?.string ?? "?" }
    private func eq(_ a: JSONValue?, _ b: JSONValue?, _ n: String, file: StaticString = #filePath, line: UInt = #line) {
        if a != b {
            let sa = (try? a?.serialized()).flatMap { String(data: $0, encoding: .utf8) } ?? "nil"
            let sb = (try? b?.serialized()).flatMap { String(data: $0, encoding: .utf8) } ?? "nil"
            XCTFail("\(n)\n  swift:    \(sa)\n  expected: \(sb)", file: file, line: line)
        }
    }

    func testValidationVectors() throws {
        let cs = try cases("validation.json")
        XCTAssertGreaterThan(cs.count, 60)
        for c in cs { eq(SetupValidator.validate(c["profile"]!).json, c["expected"], name(c)) }
    }

    func testPresetVectors() throws {
        let root = try Self.load("presets.json")
        for c in root["cases"]!.array! {
            let kind = c["deviceKind"]?.string
            let p = kind.map { SetupPreset.make(c["name"]!.string!, deviceKind: $0) } ?? SetupPreset.make(c["name"]!.string!)
            eq(p?.json, c["expected"], "preset \(c["name"]!.string!) \(kind ?? "default")")
            eq(p?.validate().json, c["validation"], "preset validation \(c["name"]!.string!)")
        }
        XCTAssertNil(SetupPreset.make("nope"))
        eq(SetupProfile.defaults().json, root["defaults"], "defaults")
        // The two named presets behave as documented.
        XCTAssertEqual(SetupPreset.hari(deviceKind: "mac").role, .hub)
        XCTAssertEqual(SetupPreset.hari().brain.primary, .claudeCLI)
        XCTAssertEqual(SetupPreset.hari().brain.fallback, .home)
        XCTAssertEqual(SetupPreset.hari(deviceKind: "mac").brain.primary, .claudeCLI)
        XCTAssertEqual(SetupPreset.hari().brain.keyRef, nil)
        XCTAssertEqual(SetupPreset.friend().brain.primary, .local)
        XCTAssertEqual(SetupPreset.friend().role, .hub)
        XCTAssertTrue(SetupPreset.friend().brain.localModelEnabled)
    }

    func testProfileJSONRoundTrip() throws {
        for kind in ["pc", "mac", "phone"] {
            let p = SetupPreset.hari(deviceKind: kind)
            XCTAssertEqual(try SetupProfile(json: p.json), p)
        }
        XCTAssertEqual(try SetupProfile(json: SetupPreset.friend().json), SetupPreset.friend())
    }

    func testMigrationVectors() throws {
        for c in try cases("migration.json") {
            let e = c["expected"]!
            do {
                let m = try SetupMigrate.migrate(c["input"]!)
                XCTAssertEqual(e["ok"]?.bool, true, name(c))
                eq(m.profile, e["profile"], name(c))
                XCTAssertEqual(m.from, Int(e["from"]!.number!), name(c))
                XCTAssertEqual(m.to, Int(e["to"]!.number!), name(c))
                XCTAssertEqual(m.steps, Int(e["steps"]!.number!), name(c))
                eq(SetupValidator.validate(m.profile).json, e["validation"], name(c))
            } catch let err as SetupMigrateError {
                XCTAssertEqual(e["ok"]?.bool, false, name(c))
                let kind: String
                switch err { case .notObject: kind = "not_object"; case .noVersion: kind = "no_version"; case .tooNew: kind = "too_new" }
                XCTAssertEqual(e["kind"]?.string, kind, name(c))
            }
        }
    }

    private func netCtx(_ j: JSONValue?) -> SetupNetContext {
        guard case .object(let o)? = j else { return SetupNetContext() }
        return SetupNetContext(tailscaleUp: o["tailscaleUp"]?.bool, lanAvailable: o["lanAvailable"]?.bool)
    }
    private func peers(_ j: JSONValue?) -> [SetupPeer] { (j?.array ?? []).compactMap { SetupPeer(json: $0) } }

    func testConflictVectors() throws {
        for c in try cases("conflicts.json") {
            let p = try SetupProfile(json: c["profile"]!)
            let out = SetupConflicts.detect(p, peers: peers(c["peers"]), ctx: netCtx(c["ctx"]))
            eq(.array(out.map(\.json)), c["expected"], name(c))
        }
    }

    func testDecideVectors() throws {
        let root = try Self.load("decide.json")
        let profiles = root["profiles"]!.object!, caps = root["caps"]!.object!, peerSets = root["peers"]!.object!
        let cs = root["cases"]!.array!
        XCTAssertGreaterThan(cs.count, 700)
        for c in cs {
            let p = try SetupProfile(json: profiles[c["profile"]!.string!]!)
            let capsV = c["caps"]?.string.flatMap { caps[$0] }
            let peersV = c["peers"]?.string.flatMap { peerSets[$0] }
            eq(SetupDecider.decide(p, caps: SetupCaps(json: capsV), peers: peers(peersV)).json, c["expected"], name(c))
        }
        for c in root["localModelCapable"]!.array! {
            XCTAssertEqual(SetupDecider.localModelCapable(SetupCaps(json: c["caps"])), c["expected"]?.bool, "\(c)")
        }
    }

    /// The lead's decision: Game Mode pause/light hold only the local AI; hub chat stays allowed.
    func testGameModeHoldsOnlyLocalAI() throws {
        var p = SetupPreset.hari()
        p.device = .init(id: "pc-1", name: nil, kind: .pc)
        p.hub = .init(id: "mac-1", tailscaleName: "mac", lanAddress: nil)
        p.brain = .init(primary: .local, fallback: .home, localModelEnabled: true, localModel: "llama3")
        let hubOnline = [SetupPeer(id: "mac-1", role: "hub", online: true)]
        for mode in [SetupGameMode.pause, .light] {
            p.gameMode = mode
            let d = SetupDecider.decide(p, caps: SetupCaps(os: "win32", ramGb: 32, tailscaleUp: true, gameModeActive: true), peers: hubOnline)
            XCTAssertTrue(d.localAiHeld)
            XCTAssertFalse(d.service("localModel"))
            XCTAssertEqual(d.brain.use, "home")
            XCTAssertEqual(d.brain.via, "hub")
            XCTAssertTrue(d.service("homeBrainClient"))
            XCTAssertTrue(d.cards.contains("paused_game_mode"))
        }
        p.gameMode = .ignore
        let d = SetupDecider.decide(p, caps: SetupCaps(os: "win32", ramGb: 32, tailscaleUp: true, gameModeActive: true), peers: hubOnline)
        XCTAssertFalse(d.localAiHeld)
        XCTAssertEqual(d.brain.use, "local")
    }

    func testExportVectors() throws {
        for c in try cases("portable-export.json") {
            let p = try SetupProfile(json: c["profile"]!)
            var selfId: SetupSelfIdentity?
            if case .object(let s)? = c["self"] { selfId = SetupSelfIdentity(id: s["id"]!.string!, tailscaleName: s["tailscaleName"]?.string, lanAddress: s["lanAddress"]?.string) }
            let b = SetupPortable.exportSetup(p, selfIdentity: selfId, pairKey: c["pairKey"]?.string)
            eq(b, c["expected"], name(c))
        }
    }

    func testImportVectors() throws {
        let root = try Self.load("portable-import.json")
        for c in root["cases"]!.array! {
            let o = c["options"]?.object ?? [:]
            var dev: SetupDeviceIdentity?
            if case .object(let d)? = o["device"], let id = d["id"]?.string { dev = SetupDeviceIdentity(id: id, name: d["name"]?.string, kind: d["kind"]?.string) }
            let e = c["expected"]!
            do {
                let yes = o["confirmYes"]?.bool == true
                let r = try SetupPortable.importSetup(c["bundle"]!, device: dev, role: o["role"]?.string, pairKey: o["pairKey"]?.string, requireHmac: o["requireHmac"]?.bool ?? false, confirm: yes ? { _ in true } : nil)
                XCTAssertEqual(e["ok"]?.bool, true, "\(name(c)) unexpectedly imported")
                eq(r.profile.json, e["profile"], name(c))
                eq(.array(r.warnings.map(\.json)), e["warnings"], name(c))
                eq(.array(r.changes.map { .string($0) }), e["changes"], name(c))
            } catch let err as SetupImportError {
                XCTAssertEqual(e["ok"]?.bool, false, "\(name(c)) unexpectedly failed: \(err.code)")
                XCTAssertEqual(err.code, e["code"]?.string, name(c))
                if err.code == "signature_required" || err.code == "confirm_required" {
                    eq(.array((err.changes ?? []).map { .string($0) }), e["errors"], name(c))
                } else if case .array(let want)? = e["errors"] { eq(.array((err.errors ?? []).map(\.json)), .array(want), name(c)) }
            }
        }
    }

    func testExportImportRoundTripAcrossDevices() throws {
        var mac = SetupPreset.hari(deviceKind: "mac")
        mac.device = .init(id: "mac-1", name: "Mac mini", kind: .mac)
        let bundle = SetupPortable.exportSetup(mac, selfIdentity: SetupSelfIdentity(id: "mac-1", tailscaleName: "mac-mini"), pairKey: "k")
        // survives serialization
        let wire = try JSONValue.parse(try bundle.serialized())
        let r = try SetupPortable.importSetup(wire, device: SetupDeviceIdentity(id: "iphone-1", name: "iPhone", kind: "phone"), pairKey: "k", requireHmac: true, confirm: { _ in true })
        XCTAssertEqual(r.profile.role, .connected)
        XCTAssertEqual(r.profile.hub?.id, "mac-1")
        XCTAssertEqual(r.profile.device.id, "iphone-1")
        XCTAssertTrue(r.profile.validate().ok)
        XCTAssertThrowsError(try SetupPortable.importSetup(wire, device: SetupDeviceIdentity(id: "iphone-1"), pairKey: "wrong"))
    }

    func testUnsignedImportCannotChangeHubRoleOrTransports() throws {
        var mac = SetupPreset.hari(deviceKind: "mac")
        mac.device = .init(id: "mac-1", name: "Mac mini", kind: .mac)
        let me = SetupDeviceIdentity(id: "iphone-1", name: "iPhone", kind: "phone")
        // Unsigned: refused (it would point this phone at a hub).
        let unsigned = SetupPortable.exportSetup(mac, selfIdentity: SetupSelfIdentity(id: "mac-1", tailscaleName: "mac-mini"), pairKey: nil)
        XCTAssertThrowsError(try SetupPortable.importSetup(unsigned, device: me, confirm: { _ in true })) {
            XCTAssertEqual(($0 as? SetupImportError)?.code, "signature_required")
        }
        // Signed but not confirmed: refused.
        let signed = SetupPortable.exportSetup(mac, selfIdentity: SetupSelfIdentity(id: "mac-1", tailscaleName: "mac-mini"), pairKey: "k")
        XCTAssertThrowsError(try SetupPortable.importSetup(signed, device: me, pairKey: "k", requireHmac: true)) {
            XCTAssertEqual(($0 as? SetupImportError)?.code, "confirm_required")
        }
        // Signed and confirmed: allowed, and the changes are reported.
        var asked: [String] = []
        let ok = try SetupPortable.importSetup(signed, device: me, pairKey: "k", requireHmac: true, confirm: { asked = $0; return true })
        XCTAssertFalse(asked.isEmpty)
        XCTAssertEqual(ok.changes, asked)
        // An unsigned bundle that changes nothing sensitive is fine.
        var same = SetupProfile.defaults()
        same.device = .init(id: "mac-1", name: "Mac mini", kind: .mac)
        let calm = SetupPortable.exportSetup(same, selfIdentity: nil, pairKey: nil)
        let imported = try SetupPortable.importSetup(calm, device: me, role: same.role.rawValue)
        XCTAssertTrue(imported.changes.isEmpty)
    }

    func testHugeProfileVersionIsRefusedNotATrap() throws {
        XCTAssertThrowsError(try SetupMigrate.migrate(.object(["version": .number(1e300)])))
        XCTAssertThrowsError(try SetupProfile(json: .object(["version": .number(1e300)])))
    }

    func testWizardVectors() throws {
        for c in try cases("wizard.json") {
            var s = SetupWizard.start()
            let steps = c["steps"]!.array!
            eq(s.json, steps[0]["state"], "\(name(c)) start")
            eq(SetupWizard.current(s).json, steps[0]["current"], "\(name(c)) start current")
            for (i, step) in steps.dropFirst().enumerated() {
                let label = "\(name(c)) #\(i + 1) \(step["op"]!.string!)"
                switch step["op"]!.string! {
                case "answer":
                    let r = SetupWizard.answer(s, step["value"]!)
                    s = r.state
                    eq(s.json, step["state"], label)
                    eq(.str(r.error), step["error"], label + " error")
                    eq(SetupWizard.current(s).json, step["current"], label + " current")
                case "back":
                    s = SetupWizard.back(s)
                    eq(s.json, step["state"], label)
                    eq(SetupWizard.current(s).json, step["current"], label + " current")
                default:
                    let o = step["opts"]?.object ?? [:]
                    let id = o["deviceId"]?.string, nm = o["deviceName"]?.string
                    let r = step["op"]!.string! == "finish" ? SetupWizard.finish(s, deviceId: id, deviceName: nm) : SetupWizard.preview(s, deviceId: id, deviceName: nm)
                    eq(r.json, step["result"], label)
                }
            }
        }
    }

    func testStoreRoundTripAndMigration() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("setup-store-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let f = dir.appendingPathComponent("setup.json")
        XCTAssertEqual(SetupStore.load(from: f), .missing)
        var p = SetupPreset.friend(); p.device = .init(id: "d1", name: "x", kind: .pc)
        try SetupStore.save(p, to: f)
        try SetupStore.save(p, to: f) // second save keeps a .bak
        XCTAssertTrue(FileManager.default.fileExists(atPath: f.path + ".bak"))
        XCTAssertEqual(SetupStore.load(from: f), .loaded(profile: p, migrated: false, from: 2))
        XCTAssertThrowsError(try SetupStore.save(SetupPreset.hari(), to: dir.appendingPathComponent("bad.json"))) // connected without hub
        try Data("{not json".utf8).write(to: f)
        XCTAssertEqual(SetupStore.load(from: f), .corrupt)
        try Data(#"{"version":1,"role":"hub","brain":"claude"}"#.utf8).write(to: f)
        if case .loaded(_, let migrated, let from) = SetupStore.load(from: f) { XCTAssertTrue(migrated); XCTAssertEqual(from, 1) } else { XCTFail("v1 should load") }
        try Data(#"{"version":9}"#.utf8).write(to: f)
        XCTAssertEqual(SetupStore.load(from: f), .tooNew)
    }
}
