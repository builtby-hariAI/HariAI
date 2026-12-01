// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class ToolsTests: XCTestCase {
    private var root: URL!
    private var log: ActionLog!
    private var trasher: FakeTrasher!
    private var memory: MemoryStore!
    private var notes: NotesStore!

    override func setUp() {
        root = tempDir()
        log = ActionLog(url: root.appendingPathComponent("actions.log"))
        trasher = FakeTrasher()
        memory = MemoryStore(url: root.appendingPathComponent("memory.md"))
        notes = NotesStore(dir: root.appendingPathComponent("notes"))
    }

    private func runner(dry: Bool = false, confirmer: ActionConfirmer = AlwaysYes(), shortcuts: [String] = []) -> ToolRunner {
        let ctx = ToolContext(memory: memory, notes: notes, trasher: trasher, host: FakeHost(), allowedShortcuts: { shortcuts },
                              trashRoots: [root.path])
        return ToolRunner(tools: BuiltinTools.all(), context: ctx, log: log, confirmer: confirmer, dryRun: { dry })
    }

    func testToolNamesMatchConventions() {
        let names = Set(runner().toolNames)
        for n in ["system_stats", "add_note", "read_notes", "remember", "open_app", "open_file", "find_files", "move_to_trash",
                  "frontmost_app", "run_shortcut", "show_widget", "update_widget", "remove_widget", "list_widgets"] {
            XCTAssertTrue(names.contains(n), n)
        }
        XCTAssertFalse(names.contains("shell"))
        XCTAssertFalse(names.contains("delete_file"))
    }

    func testAddAndReadNotes() async throws {
        let r = runner()
        let add = await r.execute(name: "add_note", input: ["text": .string("buy milk"), "title": .string("Shopping")], brain: .local)
        XCTAssertEqual(add.status, .ok)
        let again = await r.execute(name: "add_note", input: ["text": .string("eggs"), "title": .string("Shopping")], brain: .local)
        XCTAssertEqual(again.status, .ok)
        // add_note never overwrites or appends: a second note with the same name becomes "Shopping (2).md" (spec).
        XCTAssertEqual(notes.read("Shopping.md"), "buy milk\n")
        XCTAssertEqual(notes.read("Shopping (2).md"), "eggs\n")
        let found = await r.execute(name: "read_notes", input: ["query": .string("EGGS")], brain: .local)
        XCTAssertTrue(found.text.contains("Shopping (2).md"))
    }

    func testRememberWritesMemoryFormatAndRefusesSecrets() async {
        let r = runner()
        let ok = await r.execute(name: "remember", input: ["fact": .string("Likes oat milk"), "source": .string("owner")], brain: .cloud)
        XCTAssertEqual(ok.status, .ok)
        XCTAssertTrue(memory.read().hasPrefix("- Likes oat milk (source: owner, date: "))
        let bad = await r.execute(name: "remember", input: ["fact": .string("my password: hunter2")], brain: .cloud)
        XCTAssertEqual(bad.status, .error)
        XCTAssertEqual(memory.entries().count, 1)
    }

    #if !os(Windows)
    // PathPolicy is POSIX-path based (macOS/iOS), so this runs off Windows only.
    func testMoveToTrashAsksLogsAndUndoes() async throws {
        let file = root.appendingPathComponent("a/b/report.txt")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "x".write(to: file, atomically: true, encoding: .utf8)
        let r = runner()
        let res = await r.execute(name: "move_to_trash", input: ["path": .string(file.path)], brain: .cloud)
        XCTAssertEqual(res.status, .ok, res.text)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        let rec = try XCTUnwrap(log.records().last)
        XCTAssertEqual(rec.action, "move_to_trash")
        XCTAssertEqual(rec.brain, "cloud")
        XCTAssertEqual(rec.result, "ok")
        XCTAssertFalse(rec.dryRun)
        let undoRef = try XCTUnwrap(rec.undo)
        XCTAssertEqual(undoRef.kind, "restore_from_trash")
        XCTAssertNotNil(undoRef.id.range(of: "^[0-9a-f]{8}$", options: .regularExpression))
        XCTAssertNil(rec.undoInfo)
        let undo = r.undoLast()
        XCTAssertEqual(undo.status, .ok, undo.text)
        let undoLine = try XCTUnwrap(log.records().last)
        XCTAssertEqual(undoLine.action, "undo_action")
        XCTAssertEqual(undoLine.target, undoRef.id)
        XCTAssertNotNil(undoLine.undoInfo?.restoredTo)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(r.undoLast().status, .error, "nothing left to undo")
    }
    #endif

    func testDeniedConfirmationDoesNothingAndIsLogged() async throws {
        let file = root.appendingPathComponent("x/y/keep.txt")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "x".write(to: file, atomically: true, encoding: .utf8)
        let r = runner(confirmer: DenyAllConfirmer())
        let res = await r.execute(name: "move_to_trash", input: ["path": .string(file.path)], brain: .local)
        XCTAssertEqual(res.status, .denied)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(log.records().last?.result, "denied")
        XCTAssertEqual(log.records().last?.brain, "local")
    }

    func testDryRunDescribesButChangesNothing() async throws {
        let file = root.appendingPathComponent("x/y/dry.txt")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try "x".write(to: file, atomically: true, encoding: .utf8)
        let res = await runner(dry: true).execute(name: "move_to_trash", input: ["path": .string(file.path)], brain: .cloud)
        XCTAssertEqual(res.status, .dryRun)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(log.records().last?.dryRun, true)
        XCTAssertNil(log.lastUndoable(), "a dry run is never undoable")
    }

    func testProtectedPathsAreRefused() async {
        let r = runner()
        for p in ["/", "/System/Library", NSHomeDirectory(), NSHomeDirectory() + "/Library/Preferences", NSHomeDirectory() + "/Documents",
                  "relative/path.txt"] {
            let res = await r.execute(name: "move_to_trash", input: ["path": .string(p)], brain: .cloud)
            XCTAssertTrue(res.status == .denied || res.status == .error, "\(p) should be refused")
        }
    }

    func testShortcutsOnlyFromTheAllowedList() async {
        let denied = await runner(shortcuts: ["Focus"]).execute(name: "run_shortcut", input: ["name": .string("Wipe Everything")], brain: .cloud)
        XCTAssertEqual(denied.status, .denied)
        let ok = await runner(shortcuts: ["Focus"]).execute(name: "run_shortcut", input: ["name": .string("focus")], brain: .cloud)
        XCTAssertEqual(ok.status, .ok)
    }

    func testUnknownToolAndLogLineShape() async throws {
        let r = runner()
        let res = await r.execute(name: "rm_rf", input: [:], brain: .local)
        XCTAssertEqual(res.status, .error)
        _ = await r.execute(name: "frontmost_app", input: [:], brain: .cloud)
        let line = try XCTUnwrap(String(contentsOf: log.url, encoding: .utf8).split(separator: "\n").last)
        let obj = try JSONValue.parse(Data(line.utf8))
        for key in ["time", "action", "target", "brain", "dry_run", "result"] { XCTAssertNotNil(obj[key], key) }
        XCTAssertEqual(obj["dry_run"]?.bool, false)
        XCTAssertTrue(try XCTUnwrap(obj["time"]?.string).range(of: #"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$"#, options: .regularExpression) != nil)
    }

    func testWidgets() async {
        let r = runner()
        let shown = await r.execute(name: "show_widget", input: ["title": .string("Timer"), "text": .string("10:00"), "id": .string("t1")], brain: .local)
        XCTAssertEqual(shown.status, .ok)
        let upd = await r.execute(name: "update_widget", input: ["id": .string("t1"), "text": .string("9:59")], brain: .local)
        XCTAssertEqual(upd.status, .ok)
        let listed = await r.execute(name: "list_widgets", input: [:], brain: .local)
        XCTAssertTrue(listed.text.contains("t1: Timer"))
        let gone = await r.execute(name: "remove_widget", input: ["id": .string("t1")], brain: .local)
        XCTAssertEqual(gone.status, .ok)
        let missing = await r.execute(name: "remove_widget", input: ["id": .string("t1")], brain: .local)
        XCTAssertEqual(missing.status, .error)
    }

    func testToolCallParser() {
        let reply = #"Sure. <tool_call>{"name":"add_note","input":{"text":"hi"}}</tool_call>"#
        let call = ToolCallParser.parse(reply)
        XCTAssertEqual(call?.name, "add_note")
        XCTAssertEqual(call?.input["text"]?.string, "hi")
        XCTAssertEqual(ToolCallParser.visibleText(reply), "Sure.")
        XCTAssertNil(ToolCallParser.parse("no tool here"))
        XCTAssertNil(ToolCallParser.parse("<tool_call>not json</tool_call>"))
    }

    func testAgentLoopRunsAToolThenAnswers() async throws {
        let brain = FakeBrain(id: "b", kind: .cloud, outcomes: [
            .tokens([#"<tool_call>{"name":"add_note","input":{"text":"call mum","title":"Todo"}}</tool_call>"#]),
            .tokens(["Saved it."]),
        ])
        let router = BrainRouter(brains: [.cloud: brain])
        let loop = AgentLoop(router: router, tools: runner())
        let events = try await collect(loop.run(system: "sys", history: [.user("note: call mum")]))
        XCTAssertTrue(events.contains(.toolStarted("add_note")))
        XCTAssertEqual(events.last, AgentLoop.Event.finished("Saved it."))
        XCTAssertEqual(notes.read("Todo.md"), "call mum\n")
        XCTAssertEqual(brain.requests.count, 2)
        XCTAssertTrue(brain.requests[1].messages.last?.content.contains("Tool result for add_note") == true)
        XCTAssertTrue(brain.requests[0].system?.contains("add_note") == true)
        XCTAssertEqual(log.records().last?.brain, "cloud")
    }

    func testAgentLoopStopsAfterFiveRounds() async throws {
        let brain = FakeBrain(id: "b", kind: .cloud, outcomes: [.tokens([#"<tool_call>{"name":"frontmost_app","input":{}}</tool_call>"#])])
        let loop = AgentLoop(router: BrainRouter(brains: [.cloud: brain]), tools: runner())
        let events = try await collect(loop.run(system: nil, history: [.user("go")]))
        XCTAssertEqual(brain.requests.count, 5)
        if case .finished(let t)? = events.last { XCTAssertTrue(t.contains("5 steps")) } else { XCTFail("no final event") }
    }
}

final class MemoryTests: XCTestCase {
    func testMergeMatchesNodeVector() {
        let r = MemoryFormat.merge(local: SyncVectors.memL, remote: SyncVectors.memR,
                                   tombs: ["gone": Tombstone(d: 1_793_577_600_000)])   // 2026-11-02 UTC, as in the Node vector
        XCTAssertEqual(r.text, SyncVectors.memMerged)
        XCTAssertEqual(r.removed.map(\.fact), ["gone"])
    }

    func testParseFormatRoundTrip() {
        let line = "- Likes tea (source: owner, date: 2026-11-30)"
        let p = MemoryFormat.parse("# header\n\(line)\nnot an entry\n")
        XCTAssertEqual(p.entries, [MemoryEntry(fact: "Likes tea", source: .owner, date: "2026-11-30")])
        XCTAssertEqual(p.other, ["# header", "not an entry"])
        XCTAssertEqual(MemoryFormat.format(p.entries[0]), line)
    }

    func testValidation() {
        func v(_ f: String, _ d: String = "2026-11-30") -> String? { MemoryFormat.validate(MemoryEntry(fact: f, source: .owner, date: d)) }
        XCTAssertNil(v("Fine fact"))
        XCTAssertNotNil(v(""))
        XCTAssertNotNil(v("two\nlines"))
        XCTAssertNotNil(v("token = abc"))
        XCTAssertNotNil(v("card 4111111111111111"))
        XCTAssertNotNil(v("ok", "30-11-2026"))
        XCTAssertNotNil(v(String(repeating: "a", count: 501)))
    }

    func testNewerWinsAndTieGoesToOwner() {
        let l = "- A (source: local, date: 2026-01-02)\n- B (source: claude, date: 2026-01-01)\n"
        let r = "- a (source: owner, date: 2026-01-01)\n- b (source: owner, date: 2026-01-01)\n"
        let out = MemoryFormat.merge(local: l, remote: r).text
        XCTAssertEqual(out, "- A (source: local, date: 2026-01-02)\n- b (source: owner, date: 2026-01-01)\n")
    }

    func testStoreAppendsAndKeepsBackup() throws {
        let s = MemoryStore(url: tempDir().appendingPathComponent("memory.md"))
        try s.remember("First", source: .owner, date: "2026-11-30")
        try s.remember("Second", source: .local, date: "2026-11-30")
        XCTAssertEqual(s.entries().count, 2)
        XCTAssertThrowsError(try s.remember("api_key=abc", source: .owner))
        try s.write("")
        XCTAssertTrue(FileManager.default.fileExists(atPath: s.url.appendingPathExtension("bak").path))
    }
}

final class SettingsTests: XCTestCase {
    func testAssistantNameIsASettingWithSafeDefault() {
        let s = SettingsStore(url: nil)
        XCTAssertEqual(s.assistantName, "Primus")
        s.setAssistantName("  Jarvis  ")
        XCTAssertEqual(s.assistantName, "Jarvis")
        s.setAssistantName("   ")
        XCTAssertEqual(s.assistantName, "Primus")
        s.setAssistantName(String(repeating: "x", count: 80))
        XCTAssertEqual(s.assistantName.count, 24)
    }

    func testPersistsAndToleratesOldFiles() throws {
        let url = tempDir().appendingPathComponent("settings.json")
        let a = SettingsStore(url: url)
        a.setAssistantName("Jarvis")
        XCTAssertEqual(SettingsStore(url: url).assistantName, "Jarvis")
        try Data(#"{"assistantName":"Old"}"#.utf8).write(to: url)
        let b = SettingsStore(url: url)
        XCTAssertEqual(b.assistantName, "Old")
        XCTAssertFalse(b.values.devicesEnabled)
        XCTAssertEqual(b.values.routeMode, .auto)
    }

    func testNameDefaultTrimBlankLimitAndOldFiles() throws {
        XCTAssertEqual(SettingsValues().assistantName, "Primus")
        XCTAssertEqual(SettingsValues.cleanName("  Nova \n"), "Nova")
        XCTAssertEqual(SettingsValues.cleanName(""), "Primus")
        XCTAssertEqual(SettingsValues.cleanName(" \t\n "), "Primus")
        XCTAssertEqual(SettingsValues.cleanName(String(repeating: "a", count: 24)).count, 24)
        XCTAssertEqual(SettingsValues.cleanName(String(repeating: "a", count: 25)).count, 24)
        let old = try JSONDecoder().decode(SettingsValues.self, from: Data(#"{"dryRun":true,"personality":"noNonsense"}"#.utf8))
        XCTAssertEqual(old.assistantName, "Primus")
        XCTAssertTrue(old.dryRun)
        let blank = try JSONDecoder().decode(SettingsValues.self, from: Data(#"{"assistantName":"  "}"#.utf8))
        XCTAssertEqual(SettingsValues.cleanName(blank.assistantName), "Primus")
    }

    func testPromptDefaultsToPrimus() {
        XCTAssertTrue(PromptBuilder.system(settings: SettingsValues(), memory: "").contains("You are Primus"))
    }

    func testBuiltByHariCreditCannotBeChangedByTheNameSetting() throws {
        XCTAssertEqual(ProductCredit.text, "Built by Hari")
        let s = SettingsStore(url: nil)
        for n in ["", "   ", "Nova", "Built by Hari", String(repeating: "z", count: 99)] {
            s.setAssistantName(n)
            XCTAssertEqual(ProductCredit.text, "Built by Hari")
        }
        let json = String(decoding: try JSONEncoder().encode(s.values), as: UTF8.self)
        XCTAssertFalse(json.contains("credit"))
        let v = try JSONDecoder().decode(SettingsValues.self, from: Data(#"{"credit":"Gone","productCredit":""}"#.utf8))
        XCTAssertEqual(v, SettingsValues())
        XCTAssertEqual(ProductCredit.text, "Built by Hari")
    }

    func testPromptUsesTheNameAndPersonality() {
        var v = SettingsValues()
        v.assistantName = "Jarvis"
        v.personality = .noNonsense
        let p = PromptBuilder.system(settings: v, memory: "- Likes tea")
        XCTAssertTrue(p.contains("Jarvis"))
        XCTAssertTrue(p.contains("No filler"))
        XCTAssertTrue(p.contains("Likes tea"))
    }

    func testSettingsSyncAllowlistRefusesSecretsLikeNames() {
        XCTAssertTrue(SettingsSync.allowed(SettingsSync.defaultAllowlist, "theme"))
        XCTAssertFalse(SettingsSync.allowed(SettingsSync.defaultAllowlist, "apiKey"))
        XCTAssertFalse(SettingsSync.allowed(["apiKey", "modelName", "logPath"], "apiKey"))
        let local = ["theme": SyncedSetting(value: .string("dark"), updatedAt: 10)]
        let remote = ["theme": SyncedSetting(value: .string("light"), updatedAt: 20), "secretX": SyncedSetting(value: .string("x"), updatedAt: 30)]
        let patch = SettingsSync.merge(local: local, remote: remote, allowlist: SettingsSync.defaultAllowlist + ["secretX"])
        XCTAssertEqual(patch.keys.sorted(), ["theme"])
    }
}
