// Built by Hari - MIT License
import XCTest
@testable import HariAICore

/// Portable tests for the review fixes (they run on Windows too).
final class ReviewFixesTests: XCTestCase {
    // MARK: actions.log spec format

    func testSpecLinesDecodeAndReencodeWithoutExtraFields() throws {
        let trashLine = #"{"time":"2026-11-30T13:50:00-06:00","action":"move_to_trash","target":"/Users/example/Downloads/old.zip","brain":"local","dry_run":false,"result":"ok","undo":{"kind":"restore_from_trash","id":"a1b2c3d4"}}"#
        let undoLine = #"{"time":"2026-11-30T14:05:00-06:00","action":"undo_action","target":"a1b2c3d4","brain":"local","dry_run":false,"result":"ok","undo_info":{"restored_to":"/Users/example/Downloads/old.zip"}}"#
        let dec = JSONDecoder()
        let a = try dec.decode(ActionRecord.self, from: Data(trashLine.utf8))
        XCTAssertEqual(a.undo, UndoRef(id: "a1b2c3d4"))
        XCTAssertNil(a.undoInfo)
        let b = try dec.decode(ActionRecord.self, from: Data(undoLine.utf8))
        XCTAssertEqual(b.undoInfo?.restoredTo, "/Users/example/Downloads/old.zip")
        let log = ActionLog(url: tempDir().appendingPathComponent("actions.log"))
        log.append(a); log.append(b)
        let text = try String(contentsOf: log.url, encoding: .utf8)
        for line in text.split(separator: "\n") {
            let keys = Set(try XCTUnwrap(try JSONValue.parse(Data(line.utf8)).object).keys)
            XCTAssertTrue(keys.isSubset(of: ["time", "action", "target", "brain", "dry_run", "result", "undo", "undo_info"]), "\(keys)")
        }
        XCTAssertNil(log.lastUndoable(), "the trash line is already undone")
    }

    func testUndoActionRestoresAndIsNeverUndoneTwice() async throws {
        let root = tempDir()
        let log = ActionLog(url: root.appendingPathComponent("actions.log"))
        let trasher = FakeTrasher()
        let file = root.appendingPathComponent("keep.txt")
        try "x".write(to: file, atomically: true, encoding: .utf8)
        let trashed = try trasher.trash(file)
        log.saveUndo(id: "0a1b2c3d", trashed: trashed.path, original: file.path)
        log.append(ActionRecord(action: "move_to_trash", target: file.path, brain: "local", result: "ok", undo: UndoRef(id: "0a1b2c3d")))
        let ctx = ToolContext(memory: MemoryStore(url: root.appendingPathComponent("m.md")), notes: NotesStore(dir: root.appendingPathComponent("n")),
                              trasher: trasher, host: FakeHost())
        let runner = ToolRunner(tools: BuiltinTools.all(), context: ctx, log: log)
        XCTAssertEqual(runner.undoLast().status, .ok)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        let last = try XCTUnwrap(log.records().last)
        XCTAssertEqual(last.action, "undo_action")
        XCTAssertEqual(last.target, "0a1b2c3d")
        XCTAssertEqual(last.undoInfo?.restoredTo, file.path)
        XCTAssertEqual(runner.undoLast().status, .error)
        XCTAssertEqual(runner.undo(actionID: "0a1b2c3d").status, .error)
    }

    func testLogRotatesKeepingThreeFiles() throws {
        let log = ActionLog(url: tempDir().appendingPathComponent("actions.log"))
        for i in 1...5 {
            log.append(ActionRecord(action: "open_app", target: "App\(i)", brain: "local", result: "ok"))
            log.rotateNowForTests(limit: 10)
        }
        let fm = FileManager.default
        XCTAssertTrue(fm.fileExists(atPath: log.url.path + ".1"))
        XCTAssertTrue(fm.fileExists(atPath: log.url.path + ".2"))
        XCTAssertTrue(fm.fileExists(atPath: log.url.path + ".3"))
        XCTAssertFalse(fm.fileExists(atPath: log.url.path + ".4"))
    }

    // MARK: names

    func testDeviceNamesAreCleanedLikeNode() {
        XCTAssertEqual(DeviceNames.clean("Sri\u{2019}s MacBook Pro"), "Sris MacBook Pro")
        XCTAssertEqual(DeviceNames.clean("e\u{301}x"), "ex")
        XCTAssertEqual(DeviceNames.clean("\u{2019}\u{2019}"), "device")
        XCTAssertEqual(DeviceNames.clean(String(repeating: "a", count: 60)).count, 40)
        let store = SyncStore(dir: tempDir(), deviceName: "Sri\u{2019}s Mac", secrets: InMemorySecretStore())
        XCTAssertEqual(store.selfName, "Sris Mac")
    }

    func testConflictNameCountsUTF16LikeNode() {
        XCTAssertEqual(NotesSync.conflictName("a.md", device: "A\u{1F600}B", ms: 0), "a (conflict A__B 19700101-000000).md")
    }

    // MARK: stores

    func testTombstonesPerMessageAreCapped() throws {
        let store = SyncStore(dir: tempDir(), deviceName: "x", secrets: InMemorySecretStore())
        var notes: [String: JSONValue] = [:]
        for i in 0..<1000 { notes["n\(i).md"] = .object(["d": .number(1000), "r": .number(0)]) }
        store.mergeInTombs(.object(["notes": .object(notes)]))
        XCTAssertLessThanOrEqual(store.state.notes.count, SyncStore.maxTombstonesPerMessage)
    }

    func testMemoryUpdateRereadsTheFile() throws {
        let m = MemoryStore(url: tempDir().appendingPathComponent("memory.md"))
        try m.remember("one", source: .owner, date: "2026-11-30")
        let changed = try m.update { cur in
            XCTAssertTrue(cur.contains("one"))
            return cur + MemoryFormat.format(MemoryEntry(fact: "two", source: .owner, date: "2026-11-30")) + "\n"
        }
        XCTAssertTrue(changed)
        XCTAssertEqual(m.entries().count, 2)
    }

    func testMassDeleteHeuristic() {
        XCTAssertFalse(SyncService.looksLikeMassDelete(gone: 1, of: 1, nothingLeft: true))
        XCTAssertFalse(SyncService.looksLikeMassDelete(gone: 1, of: 10, nothingLeft: false))
        XCTAssertTrue(SyncService.looksLikeMassDelete(gone: 5, of: 6, nothingLeft: false))
        XCTAssertTrue(SyncService.looksLikeMassDelete(gone: 3, of: 3, nothingLeft: true))
        XCTAssertTrue(SyncService.looksLikeMassDelete(gone: 51, of: 1000, nothingLeft: false))
    }

    // MARK: network helpers and policy

    func testPrivateLANRanges() {
        for ok in ["10.0.0.1", "172.16.0.1", "172.31.255.1", "192.168.1.5", "192.168.1.5%en0"] { XCTAssertTrue(Tailscale.isPrivateLAN(ok), ok) }
        for bad in ["172.15.0.1", "172.32.0.1", "100.64.0.1", "0.0.0.0", "8.8.8.8", "fe80::1", "192.169.0.1", ""] { XCTAssertFalse(Tailscale.isPrivateLAN(bad), bad) }
    }

    func testPathPolicyPartsBelowIsStrict() {
        XCTAssertEqual(PathPolicy.partsBelow(root: ["Users", "a", "Documents"], path: ["Users", "a", "Documents", "x", "y.txt"]), ["x", "y.txt"])
        XCTAssertNil(PathPolicy.partsBelow(root: ["Users", "a", "Documents"], path: ["Users", "a", "Documents"]))
        XCTAssertNil(PathPolicy.partsBelow(root: ["Users", "a", "Documents"], path: ["Users", "a", "Library", "x"]))
        XCTAssertNil(PathPolicy.partsBelow(root: ["Users", "a", "Documents"], path: ["Users", "b", "Documents", "x"]))
    }

    // MARK: one failover per message

    func testAgentLoopFailsOverOncePerMessageNotPerRound() async throws {
        let cloud = FakeBrain(id: "cloud", kind: .cloud, outcomes: [.fail(BrainError.timeout)])
        let local = FakeBrain(id: "local", kind: .local, outcomes: [
            .tokens([#"<tool_call>{"name":"frontmost_app","input":{}}</tool_call>"#]),
            .tokens(["done"]),
        ])
        let root = tempDir()
        let ctx = ToolContext(memory: MemoryStore(url: root.appendingPathComponent("m.md")), notes: NotesStore(dir: root.appendingPathComponent("n")),
                              trasher: FakeTrasher(), host: FakeHost())
        let tools = ToolRunner(tools: BuiltinTools.all(), context: ctx, log: ActionLog(url: root.appendingPathComponent("a.log")))
        let loop = AgentLoop(router: BrainRouter(brains: [.cloud: cloud, .local: local]), tools: tools)
        let events = try await collect(loop.run(system: nil, history: [.user("hi")]))
        XCTAssertEqual(events.last, AgentLoop.Event.finished("done"))
        XCTAssertEqual(cloud.requests.count, 1, "the failed brain is not asked again in later rounds")
        XCTAssertEqual(local.requests.count, 2)
        XCTAssertEqual(events.filter { if case .failover = $0 { return true } else { return false } }.count, 1)
    }

    // MARK: trash: symlink leaves still need a contained parent

    func testSymlinkLeafUnderASymlinkedParentOutsideTheRootIsDenied() throws {
        let base = tempDir("trashlink")
        let root = base.appendingPathComponent("Documents"), outside = base.appendingPathComponent("outside")
        let fm = FileManager.default
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        try fm.createDirectory(at: outside, withIntermediateDirectories: true)
        let target = base.appendingPathComponent("target.txt")
        try "x".write(to: target, atomically: true, encoding: .utf8)
        do {
            try fm.createSymbolicLink(at: root.appendingPathComponent("alias"), withDestinationURL: outside)
            try fm.createSymbolicLink(at: outside.appendingPathComponent("item"), withDestinationURL: target)
        } catch { throw XCTSkip("symlinks are not available here: \(error)") }
        XCTAssertThrowsError(try PathPolicy.checkTrashable(root.appendingPathComponent("alias/item").path, home: base.path, roots: [root.path]),
                             "alias points outside Documents, so alias/item must not be trashable")
        // A symlink leaf directly in the root is allowed and is trashed as the link itself.
        try fm.createSymbolicLink(at: root.appendingPathComponent("link"), withDestinationURL: target)
        let ok = try PathPolicy.checkTrashable(root.appendingPathComponent("link").path, home: base.path, roots: [root.path])
        XCTAssertEqual(ok.lastPathComponent, "link")
        // A leaf under a symlinked parent that leads to a sensitive folder inside the root is denied too.
        let ssh = root.appendingPathComponent(".ssh")
        try fm.createDirectory(at: ssh, withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: ssh.appendingPathComponent("k"), withDestinationURL: target)
        try fm.createSymbolicLink(at: root.appendingPathComponent("sshalias"), withDestinationURL: ssh)
        XCTAssertThrowsError(try PathPolicy.checkTrashable(root.appendingPathComponent("sshalias/k").path, home: base.path, roots: [root.path]))
    }
}

// Built by Hari - MIT License
final class HubHostPolicyTests: XCTestCase {
    func testTailscaleOnlyByDefault() {
        for ok in ["100.64.0.1", "100.100.1.1", "100.127.255.254", "mac-mini.tail1234.ts.net", "A.TS.NET",
                   "fd7a:115c:a1e0::1", "fd7a:115c:a1e0:ab12::5", "[fd7a:115c:a1e0::1]", "FD7A:115C:A1E0:0:0:0:0:1"] {
            XCTAssertTrue(HubHostPolicy.isAllowed(ok), ok)
        }
        for bad in ["", "mac-mini", "192.168.1.5", "10.0.0.2", "8.8.8.8", "100.63.255.255", "100.128.0.1", "100.64.0", "evil.com",
                    "x.ts.net.evil.com", ".ts.net", "ts.net", "a..ts.net", "fd7a:115c:a1e1::1", "fd00::1", "::1", "fd7a:115c::1", "mac.local"] {
            XCTAssertFalse(HubHostPolicy.isAllowed(bad), bad)
        }
    }

    func testLANFallbackAddsPrivateLocalAndPlainNames() {
        for ok in ["192.168.1.5", "10.0.0.2", "172.16.4.4", "mac-mini", "mac.local", "100.64.0.1", "x.ts.net"] {
            XCTAssertTrue(HubHostPolicy.isAllowed(ok, lanFallback: true), ok)
        }
        for bad in ["8.8.8.8", "evil.com", "172.32.0.1", "12345", "", "fe80::1"] {
            XCTAssertFalse(HubHostPolicy.isAllowed(bad, lanFallback: true), bad)
        }
    }
}
