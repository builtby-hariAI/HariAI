// Built by Hari - MIT License
import XCTest
@testable import HariAICore

/// The JSON vectors in Vectors/ come from the Node implementation (win/services/sync/test/vectors.js). Swift must produce exactly
/// what they say: v1 (roles, tombstones, memory merge, brain request rules, pairing commit, ordering primitives) and v2
/// (memory by id, notes vectors, paged tombstones, wire shapes), plus the kit spec memory-merge fixtures.
enum VectorFiles {
    static let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Vectors")

    static func load(_ name: String) throws -> JSONValue {
        try JSONValue.parse(try Data(contentsOf: dir.appendingPathComponent(name)))
    }
}

private func num(_ v: JSONValue?) -> Double { v?.number ?? .nan }
private func strs(_ v: JSONValue?) -> [String] { (v?.array ?? []).compactMap { $0.string } }

final class OrderingVectorTests: XCTestCase {
    func testHybridLogicalClockRows() throws {
        let v = try VectorFiles.load("ordering.json")
        var state = HLC.State()
        for row in v["hlc"]?["rows"]?.array ?? [] {
            let op = row["op"]?.string ?? "", node = row["node"]?.string ?? "", now = num(row["now"])
            switch op {
            case "tick":
                let r = HLC.tick(state, now: now, node: node)
                XCTAssertEqual(r.stamp, row["stamp"]?.string, "tick")
                state = r.state
            case "receive":
                let r = HLC.receive(state, remote: row["remote"]?.string ?? "", now: now, node: node)
                XCTAssertEqual(r?.stamp, row["stamp"]?.string, "receive")
                if let r { state = r.state }
            case "receive-too-far-ahead":
                XCTAssertNil(HLC.receive(state, remote: row["remote"]?.string ?? "", now: now, node: node))
                XCTAssertEqual(row["stamp"], JSONValue.null)
            default: XCTFail("unknown op \(op)")
            }
        }
        let order = strs(v["hlc"]?["order"])
        XCTAssertEqual(order, order.sorted(), "plain string order is stamp order")
        XCTAssertEqual(HLC.format(l: 5, c: 1, node: "ab"), "000000000000005-0001-ab")
        XCTAssertEqual(HLC.parse("000000000000005-0001-ab"), HLC.Parsed(l: 5, c: 1, node: "ab"))
        for bad in ["", "5-1-ab", "000000000000005-001-ab", "000000000000005-0001-AB", "000000000000005-0001-", "000000000000005-000g-ab",
                    "000000000000005-0001-" + String(repeating: "a", count: 33)] {
            XCTAssertNil(HLC.parse(bad), bad)
        }
    }

    func testVersionVectors() throws {
        let v = try VectorFiles.load("ordering.json")
        func vv(_ j: JSONValue?) -> VersionVector.VV { (j?.object ?? [:]).mapValues { Int($0.number ?? 0) } }
        for row in v["versionVectors"]?.array ?? [] {
            let a = vv(row["a"]), b = vv(row["b"])
            XCTAssertEqual(VersionVector.compare(a, b).rawValue, row["compare"]?.string, "\(a) \(b)")
            XCTAssertEqual(VersionVector.merge(a, b), vv(row["merge"]))
        }
    }
}

final class RolesVectorTests: XCTestCase {
    func testRolesAndMassDelete() throws {
        let v = try VectorFiles.load("roles.json")
        for r in v["effective"]?.array ?? [] {
            let got = Roles.effective(setting: RoleSetting(rawValue: r["setting"]?.string ?? "") ?? .auto,
                                      auto: DeviceRole(rawValue: r["auto"]?.string ?? "") ?? .hub,
                                      deviceName: r["deviceName"]?.string ?? "", hubNames: strs(r["hubNames"]))
            XCTAssertEqual(got.rawValue, r["role"]?.string, "\(r)")
        }
        for r in v["sensitiveAllowed"]?.array ?? [] {
            let me = DeviceRole(rawValue: r["me"]?.string ?? "") ?? .hub
            let peer = r["peer"]?.string.flatMap(DeviceRole.init(rawValue:))
            XCTAssertEqual(Roles.sensitiveAllowed(me: me, peer: peer), r["allowed"]?.bool, "\(r)")
        }
        for r in v["massDelete"]?.array ?? [] {
            XCTAssertEqual(SyncService.looksLikeMassDelete(gone: Int(num(r["gone"])), of: Int(num(r["total"])), nothingLeft: r["nothingLeft"]?.bool ?? false),
                           r["held"]?.bool, "\(r)")
        }
    }
}

final class TombstoneVectorTests: XCTestCase {
    private func store(now: Double, local: JSONValue?) -> SyncStore {
        let s = SyncStore(dir: tempDir("vec-tomb"), deviceName: "T", secrets: InMemorySecretStore(), now: { now })
        func load(_ kind: String) -> [String: Tombstone] {
            var out: [String: Tombstone] = [:]
            for (k, t) in local?[kind]?.object ?? [:] { out[k] = Tombstone(d: num(t["d"]), r: t["r"]?.number ?? 0, h: t["h"]?.string) }
            return out
        }
        s.mutateState { $0.notes = load("notes"); $0.memory = load("memory") }
        return s
    }

    private func generated(_ g: JSONValue) -> JSONValue {
        var notes: [String: JSONValue] = [:]
        let n = g["notes"]!
        let d = num(n["d"]), r = num(n["r"]), width = Int(num(n["width"])), suffix = n["suffix"]?.string ?? ""
        for (key, prefixKey) in [("upper", "upper"), ("lower", "lower")] {
            let spec = n[prefixKey]!
            _ = key
            for i in Int(num(spec["from"]))...Int(num(spec["to"])) {
                let digits = String(i)
                let name = (spec["prefix"]?.string ?? "") + String(repeating: "0", count: max(0, width - digits.count)) + digits + suffix
                notes[name] = .object(["d": .number(d), "r": .number(r)])
            }
        }
        var mem: [String: JSONValue] = [:]
        for (k, t) in g["memory"]?.object ?? [:] { mem[k] = t }
        return .object(["notes": .object(notes), "memory": .object(mem)])
    }

    func testMergeInCases() throws {
        let v = try VectorFiles.load("tombstones.json")
        XCTAssertEqual(num(v["ttlMs"]), SyncStore.tombstoneTTL)
        XCTAssertEqual(Int(num(v["maxPerMessage"])), SyncStore.maxTombstonesPerMessage)
        for c in v["mergeIn"]?.array ?? [] {
            let name = c["name"]?.string ?? ""
            let s = store(now: num(c["now"]), local: c["local"])
            let remote = c["generated"].map(generated) ?? c["remote"] ?? .null
            s.mergeInTombs(remote)
            let st = s.state
            if let g = c["generated"] {
                _ = g
                let e = c["expect"]!
                let keys = st.notes.keys.sorted { $0.jsLess(than: $1) }
                XCTAssertEqual(keys.count, Int(num(e["noteCount"])), name)
                XCTAssertEqual(st.memory.count, Int(num(e["memoryCount"])), name)
                XCTAssertEqual(keys.last, e["lastAcceptedNote"]?.string, name)
                XCTAssertNil(st.notes[e["firstRejectedNote"]?.string ?? ""], name)
                continue
            }
            for (kind, got) in [("notes", st.notes), ("memory", st.memory)] {
                let want = c["expect"]?[kind]?.object ?? [:]
                XCTAssertEqual(Set(got.keys), Set(want.keys), "\(name) \(kind)")
                for (k, t) in want {
                    XCTAssertEqual(got[k]?.d, num(t["d"]), "\(name) \(k) d")
                    XCTAssertEqual(got[k]?.r, num(t["r"]), "\(name) \(k) r")
                    XCTAssertEqual(got[k]?.h ?? "", t["h"]?.string ?? "", "\(name) \(k) h")
                }
            }
        }
    }
}

final class MemoryMergeVectorTests: XCTestCase {
    func testV1MergeCases() throws {
        let v = try VectorFiles.load("memory-merge.json")
        for c in v["cases"]?.array ?? [] {
            let name = c["name"]?.string ?? ""
            if let keys = c["keys"]?.array {
                for k in keys { XCTAssertEqual(MemoryFormat.factKey(k["fact"]?.string ?? ""), k["key"]?.string, name) }
                continue
            }
            var tombs: [String: Tombstone] = [:]
            for (k, t) in c["tombs"]?.object ?? [:] { tombs[k] = Tombstone(d: num(t["d"]), r: t["r"]?.number ?? 0) }
            let r = MemoryFormat.merge(local: c["local"]?.string ?? "", remote: c["remote"]?.string ?? "", tombs: tombs)
            XCTAssertEqual(r.text, c["expect"]?["text"]?.string, name)
            XCTAssertEqual(r.removed.map { MemoryFormat.factKey($0.fact) }, strs(c["expect"]?["removed"]), name)
            XCTAssertEqual(r.revived, strs(c["expect"]?["revived"]), name)
        }
    }

    /// The kit spec golden cases (UTF-8 byte order, only space and tab collapse), merged both ways round.
    func testKitSpecFixtures() throws {
        let v = try VectorFiles.load("memory-spec.json")
        let cases = v["cases"]?.array ?? []
        XCTAssertEqual(cases.count, 11)
        for c in cases {
            let name = c["name"]?.string ?? ""
            let l = c["local"]?.string ?? "", r = c["remote"]?.string ?? "", want = c["merged"]?.string
            XCTAssertEqual(MemoryFormat.merge(local: l, remote: r).text, want, name)
            XCTAssertEqual(MemoryFormat.merge(local: r, remote: l).text, want, "\(name) (swapped)")
        }
        for e in v["parse"]?["valid"]?.array ?? [] {
            let p = MemoryFormat.parse(e["line"]?.string ?? "")
            XCTAssertEqual(p.entries.count, 1, e["line"]?.string ?? "")
            XCTAssertEqual(p.entries.first?.fact, e["entry"]?["fact"]?.string)
            XCTAssertEqual(p.entries.first?.source.rawValue, e["entry"]?["source"]?.string)
            XCTAssertEqual(p.entries.first?.date, e["entry"]?["date"]?.string)
        }
        for line in strs(v["parse"]?["invalid_lines"]) { XCTAssertTrue(MemoryFormat.parse(line).entries.isEmpty, line) }
    }

    func testKeyAndByteOrderRules() {
        XCTAssertEqual(MemoryFormat.factKey(" \t Likes \t  TEA  "), "likes tea")
        XCTAssertNotEqual(MemoryFormat.factKey("a\u{00A0}b"), MemoryFormat.factKey("a b"), "NBSP is an ordinary character")
        XCTAssertEqual(MemoryFormat.factKey("a\u{0301}"), "a\u{0301}")
        XCTAssertTrue("\u{FF5E}".byteLess(than: "\u{1F600}"), "U+FF5E sorts before U+1F600 by UTF-8 bytes")
        XCTAssertFalse("\u{FF5E}".jsLess(than: "\u{1F600}"), "(UTF-16 order would say the opposite)")
    }
}

final class BrainVectorTests: XCTestCase {
    private func service() -> SyncService {
        let root = tempDir("vec-brain")
        let cfg = SyncService.Config(memory: MemoryStore(url: root.appendingPathComponent("m.md")), notes: NotesStore(dir: root.appendingPathComponent("n")),
                                     settings: SettingsStoreSyncAdapter(store: SettingsStore(url: nil)))
        return SyncService(store: SyncStore(dir: root.appendingPathComponent("s"), deviceName: "B", secrets: InMemorySecretStore()), config: cfg, enabled: true)
    }

    func testParseRequestCases() async throws {
        let v = try VectorFiles.load("brain.json")
        let svc = service()
        for c in v["parseRequest"]?.array ?? [] {
            let name = c["name"]?.string ?? ""
            var input = c["input"]!.object ?? [:]
            if let g = input["messagesGenerated"] {
                let content = g["content"]?.string ?? String(repeating: "x", count: Int(num(g["contentBytes"])))
                input["messages"] = .array(Array(repeating: .object(["role": .string(g["role"]?.string ?? "user"), "content": .string(content)]), count: Int(num(g["count"]))))
                input["messagesGenerated"] = nil
            }
            // The generator dropped `system` from this input (it only kept a size summary); the rule under test is a 100001-character system.
            if name == "system too long" { input["system"] = .string(String(repeating: "s", count: 100_001)) }
            let result = await svc.parseBrainReq(.object(input))
            let e = c["expect"]!
            switch result {
            case .failure(let f):
                XCTAssertEqual(e["ok"]?.bool, false, name)
                XCTAssertEqual(f.code, e["code"]?.string, name)
            case .success(let r):
                XCTAssertEqual(e["ok"]?.bool, true, name)
                let want = e["req"]!
                XCTAssertEqual(r.maxTokens, Int(num(want["maxTokens"])), name)
                XCTAssertEqual(r.stream, want["stream"]?.bool, name)
                XCTAssertEqual(r.system, want["system"]?.string, name)
                XCTAssertEqual(r.messages.map { $0.role.rawValue }, (want["messages"]?.array ?? []).compactMap { $0["role"]?.string }, name)
                XCTAssertEqual(r.messages.map { $0.content }, (want["messages"]?.array ?? []).compactMap { $0["content"]?.string }, name)
            }
        }
        XCTAssertEqual(strs(v["errorCodes"]).count, 8)
    }
}

final class PairingVectorTests: XCTestCase {
    func testV1CommitHash() throws {
        let v = try VectorFiles.load("pairing.json")
        let c = v["commit"]!
        let h = SyncCrypto.sha256(SyncCrypto.fromHex(c["ephI"]?.string ?? "")!, SyncCrypto.fromHex(c["nI"]?.string ?? "")!)
        XCTAssertEqual(SyncCrypto.hex(h), c["c"]?.string)
        XCTAssertEqual(strs(v["order"]), ["pair-commit", "pair-r", "pair-i"])
    }
}

final class MemoryV2VectorTests: XCTestCase {
    func testDerivedIDAndIDShape() throws {
        let v = try VectorFiles.load("memory-v2.json")
        let d = v["derivedId"]!
        XCTAssertEqual(FactStore.derivedID(d["id"]?.string ?? "", d["stamp"]?.string ?? ""), d["expect"]?.string)
        for _ in 0..<20 {
            let id = FactStore.newID()
            XCTAssertTrue(FactStore.isID(id), id)
            XCTAssertEqual(id.count, 26)
        }
        XCTAssertNotEqual(FactStore.newID(), FactStore.newID())
        XCTAssertFalse(FactStore.isID("short"))
        XCTAssertFalse(FactStore.isID(String(repeating: "a", count: 26)), "lower case is not base32 here")
        XCTAssertEqual(Int(num(v["tombstoneTtlDays"])), 90)
        XCTAssertEqual(Int(num(v["maxFacts"])), FactStore.maxFacts)
        XCTAssertEqual(Int(num(v["maxAncestors"])), FactStore.maxAnc)
        XCTAssertEqual(Base32.encode(Data([0xff, 0xff])), "777Q")
    }

    private func fact(_ j: JSONValue) -> Fact {
        Fact(id: j["id"]?.string ?? "", fact: j["fact"]?.string ?? "", source: j["source"]?.string ?? "", date: j["date"]?.string ?? "",
             hlc: j["hlc"]?.string ?? "", anc: strs(j["anc"]))
    }

    func testMergeCases() throws {
        let v = try VectorFiles.load("memory-v2.json")
        let cases = v["cases"]?.array ?? []
        XCTAssertEqual(cases.count, 11)
        for c in cases {
            let name = c["name"]?.string ?? ""
            let now = num(c["now"])
            let store = FactStore(dir: tempDir("vec-fs"), node: "aaaaaaaa", now: { now })
            for f in c["local"]?.array ?? [] { let x = fact(f); store.facts[x.id] = x }
            for t in c["localTombs"]?.array ?? [] { store.tombs[t["id"]?.string ?? ""] = t["hlc"]?.string ?? "" }
            let r = store.merge(localText: c["localText"]?.string ?? "", remoteFacts: c["remote"], remoteOther: c["remoteOther"],
                                remoteTombs: c["remoteTombs"]?.array ?? [])
            let e = c["expect"]!
            XCTAssertEqual(r.text, e["text"]?.string, name)
            XCTAssertEqual(r.removed.map { $0.id }, strs(e["removed"]), name)
            XCTAssertEqual(r.conflicts, strs(e["conflicts"]), name)
            XCTAssertEqual(store.exportFacts().map { $0.json }, e["facts"]?.array ?? [], name)
            XCTAssertEqual(store.exportTombs().map { JSONValue.object(["id": .string($0.id), "hlc": .string($0.hlc)]) }, e["tombs"]?.array ?? [], name)
        }
    }
}

final class TombstonePagingVectorTests: XCTestCase {
    func testPagesMatchNode() throws {
        let v = try VectorFiles.load("tombstones-v2.json")
        XCTAssertEqual(Int(num(v["pageSize"])), TombPaging.pageSize)
        XCTAssertEqual(Int(num(v["maxPages"])), TombPaging.maxPages)
        let idA = String(repeating: "A", count: 26)
        let stamp = HLC.format(l: 1_800_000_000_000 - 1000, c: 0, node: "aaaaaaaa")
        for c in v["cases"]?.array ?? [] {
            let n = Int(num(c["notes"])), m = Int(num(c["memory"]))
            var notes: [String: Tombstone] = [:]
            for i in 0..<n { notes["n" + String(format: "%05d", i) + ".md"] = Tombstone(d: 5, r: 0, h: "") }
            let mem = (0..<m).map { FactTombstone(id: FactStore.derivedID(idA, String($0)), hlc: stamp) }
            let items = TombPaging.items(notes: notes, memory: mem)
            XCTAssertEqual(items.count, Int(num(c["total"])), "\(n)+\(m)")
            var cursor: String?
            var seen = 0
            for page in c["pages"]?.array ?? [] {
                XCTAssertEqual(page["cursor"]?.string, cursor)
                let pg = TombPaging.page(items, cursor: cursor.map { .string($0) })
                XCTAssertEqual(pg.tombs.count, Int(num(page["count"])), "\(n)+\(m) page \(cursor ?? "-")")
                XCTAssertEqual(pg.next, page["next"]?.string)
                XCTAssertTrue(pg.tombs.count <= TombPaging.pageSize)
                XCTAssertEqual(pg.tombs.first ?? .null, page["first"] ?? .null)
                seen += pg.tombs.count
                cursor = pg.next
            }
            XCTAssertNil(cursor, "the last page has no cursor")
            XCTAssertEqual(seen, items.count)
        }
        XCTAssertTrue(TombPaging.cursorOK(nil) && TombPaging.cursorOK(.null) && TombPaging.cursorOK(.string("500")))
        for bad in [JSONValue.string(""), .string("1234567"), .string("-1"), .string("1e3"), .number(5), .bool(true)] { XCTAssertFalse(TombPaging.cursorOK(bad)) }
    }
}

final class NotesV2VectorTests: XCTestCase {
    private func manifest(_ j: JSONValue?) -> [String: ManifestEntry] {
        var out: [String: ManifestEntry] = [:]
        for (p, e) in j?.object ?? [:] {
            out[p] = ManifestEntry(h: e["h"]?.string ?? "", m: num(e["m"]), s: Int(num(e["s"])),
                                   vv: (e["vv"]?.object ?? [:]).mapValues { Int($0.number ?? 0) })
        }
        return out
    }

    func testCurrentVectorsPlanAndConflictName() throws {
        let v = try VectorFiles.load("notes-v2.json")
        let selfID = v["selfId"]?.string ?? ""
        let versions = NoteVersions(file: tempDir("vec-nv").appendingPathComponent("vv.json"))
        for s in v["current"]?.array ?? [] {
            let got = versions.current(s["rel"]?.string ?? "", s["h"]?.string ?? "", selfID: selfID, baseHash: s["baseHash"]?.string)
            XCTAssertEqual(got, (s["vv"]?.object ?? [:]).mapValues { Int($0.number ?? 0) }, "\(s)")
        }
        for p in v["plan"]?.array ?? [] {
            XCTAssertEqual(NotesSync.planWantsV2(local: manifest(p["local"]), remote: manifest(p["remote"])), strs(p["want"]), p["name"]?.string ?? "")
        }
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let date = cal.date(from: DateComponents(year: 2026, month: 11, day: 30, hour: 12, minute: 34, second: 56))!
        XCTAssertEqual(NotesSync.conflictName("dir/a.md", device: "My Phone!", ms: date.timeIntervalSince1970 * 1000), v["conflictName"]?.string)
    }

    func testVectorValidationAndMergeEqual() {
        let a = String(repeating: "a", count: 32)
        XCTAssertEqual(NotesSync.cleanVV(.object([a: .number(2)])), [a: 2])
        XCTAssertNil(NotesSync.cleanVV(.object(["short": .number(1)])))
        XCTAssertNil(NotesSync.cleanVV(.object([a: .number(-1)])))
        XCTAssertNil(NotesSync.cleanVV(.object([a: .number(1.5)])))
        XCTAssertNil(NotesSync.cleanVV(.object([a: .number(2147483649)])))
        var tooMany: [String: JSONValue] = [:]
        for i in 0..<33 { tooMany[String(format: "%032x", i)] = .number(1) }
        XCTAssertNil(NotesSync.cleanVV(.object(tooMany)))
        let versions = NoteVersions(file: tempDir("vec-nv2").appendingPathComponent("vv.json"))
        var local = ["a.md": ManifestEntry(h: "h", m: 1, s: 1, vv: [a: 1])]
        let remote = ["a.md": ManifestEntry(h: "h", m: 1, s: 1, vv: [String(repeating: "b", count: 32): 3])]
        NotesSync.mergeEqualVV(local: &local, remote: remote, versions: versions)
        XCTAssertEqual(local["a.md"]?.vv?.count, 2)
        XCTAssertEqual(versions.m["a.md"]?.vv, local["a.md"]?.vv)
    }
}
