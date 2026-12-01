// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class DemoBrainTests: XCTestCase {
    func testAskIsDeterministicAndFake() async throws {
        let b = DemoBrain()
        let req = BrainRequest(messages: [.user("What's the weather?")])
        let a1 = try await b.complete(req), a2 = try await DemoBrain().complete(req)
        XCTAssertEqual(a1, a2)
        XCTAssertTrue(a1.contains("Alex"))
        let hi = try await b.complete(BrainRequest(messages: [.user("hello")]))
        XCTAssertTrue(hi.contains("Alex"))
        let unknown = try await b.complete(BrainRequest(messages: [.user("zzz")]))
        XCTAssertTrue(unknown.contains("demo"))
        let up = await b.probe()
        XCTAssertTrue(up)
    }

    func testLogKeepsEntryInMemory() {
        let b = DemoBrain()
        b.log(ActionRecord(time: "t", action: "add_note", target: "x", brain: "local", result: "ok"))
        XCTAssertEqual(b.loggedEntries().map(\.action), ["add_note"])
    }

    func testEveryPageHasDeterministicData() {
        for p in DemoPage.allCases {
            XCTAssertEqual(DemoBrain().pageData(p), DemoBrain().pageData(p), p.rawValue)
            XCTAssertNotNil(DemoBrain().pageData(p).object, p.rawValue)
        }
        XCTAssertEqual(DemoBrain().pageData(.home).object?["person"]?.string, "Alex")
        XCTAssertEqual(DemoBrain().pageData(.notes).object?["notes"]?.array?.count, 3)
        XCTAssertEqual(DemoBrain().pageData(.timers).object?["timers"]?.array?.count, 2)
        XCTAssertEqual(DemoBrain().pageData(.food).object?["total_calories"]?.number, 1240)
        XCTAssertNotNil(DemoBrain().pageData(.weather).object?["temp_c"]?.number)
    }

    func testMarketsAreIndexQuotesOnly() throws {
        let text = String(decoding: try DemoBrain().pageData(.markets).serialized(), as: UTF8.self).lowercased()
        let symbols = DemoBrain().pageData(.markets).object?["quotes"]?.array?.compactMap { $0.object?["symbol"]?.string }
        XCTAssertEqual(symbols, ["DEMO1", "DEMO2", "DEMO3", "DEMO4"])
        XCTAssertTrue(text.contains("demo data"))
        for bad in ["spy", "qqq", "\"dia\"", "iwm", "position", "pnl", "p&l", "shares", "profit", "cost_basis"] { XCTAssertFalse(text.contains(bad), bad) }
    }

    func testDockAndStatsProviders() async {
        let b = DemoBrain()
        XCTAssertEqual(b.macStats()?.cpuLoad, 23)
        XCTAssertEqual(b.pcStats().first?.link, .live)
        XCTAssertEqual(b.nowPlaying()?.title, "Sample Song")
        XCTAssertEqual(b.timers().count, 2)
        XCTAssertEqual(b.reminders().count, 2)
        XCTAssertEqual(b.currentBrain(), .local)
        let s = await b.snapshot()
        XCTAssertEqual(s, b.pageData(.stats))
    }

    func testDemoModeSwitch() {
        XCTAssertFalse(DemoMode.isOn(environment: [:], arguments: []))
        XCTAssertTrue(DemoMode.isOn(defaultsFlag: true, environment: [:], arguments: []))
        XCTAssertTrue(DemoMode.isOn(environment: [:], arguments: ["app", "--hariai-demo"]))
        XCTAssertTrue(DemoMode.isOn(environment: ["HARIAI_DEMO": "1"], arguments: []))
        XCTAssertFalse(DemoMode.isOn(environment: ["HARIAI_DEMO": "0"], arguments: []))
    }

    func testDemoAnswerHasNoRealTicker() {
        let a = DemoBrain.answer(for: "how are the markets")
        XCTAssertTrue(a.contains("DEMO1"))
        XCTAssertFalse(a.contains("SPY"))
    }

    /// Records every call that would touch real data or the network.
    final class RecordingFactory: RealServicesFactory, @unchecked Sendable {
        let root: URL
        var calls: [String] = []
        init(root: URL) { self.root = root }
        func makePaths() -> AppPaths { calls.append("paths"); return AppPaths(root: root) }
        func makeSettings(paths: AppPaths) -> SettingsStore { calls.append("settings"); return SettingsStore(url: paths.settingsFile) }
        func makeMemory(paths: AppPaths) -> MemoryStore { calls.append("memory"); return MemoryStore(url: paths.memoryFile) }
        func makeNotes(paths: AppPaths) -> NotesStore { calls.append("notes"); return NotesStore(dir: paths.notesDir) }
        func makeActionLog(paths: AppPaths) -> ActionLog { calls.append("log"); return ActionLog(url: paths.actionsLog) }
        func makeTimerPersistence(paths: AppPaths) -> TimerPersistence { calls.append("timers"); return FileTimerPersistence(url: paths.timersFile) }
        func makeDevices(settings: SettingsStore, paths: AppPaths) -> AnyObject? { calls.append("devices"); return NSObject() }
    }

    private func fileState(_ root: URL) throws -> [String: Data] {
        var out: [String: Data] = [:]
        guard let e = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil) else { return out }
        for case let u as URL in e {
            var isDir: ObjCBool = false
            if FileManager.default.fileExists(atPath: u.path, isDirectory: &isDir), !isDir.boolValue { out[u.path] = try Data(contentsOf: u) }
        }
        return out
    }

    /// Build the app wiring with demo on over a data folder holding a sentinel: nothing real is built, read, written or opened.
    func testDemoWiringNeverTouchesRealStoreOrNetwork() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("demo-real-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let real = AppPaths(root: root)
        try FileManager.default.createDirectory(at: real.notesDir, withIntermediateDirectories: true)
        try "SECRET-NOTE".write(to: real.notesDir.appendingPathComponent("private.md"), atomically: true, encoding: .utf8)
        try "SECRET-LOG\n".write(to: real.actionsLog, atomically: true, encoding: .utf8)
        try "SECRET-MEM".write(to: real.memoryFile, atomically: true, encoding: .utf8)
        try "{\"assistantName\":\"SECRETNAME\"}".write(to: real.settingsFile, atomically: true, encoding: .utf8)
        let before = try fileState(root)

        let factory = RecordingFactory(root: root)
        let services = AppWiring.build(demo: true, factory: factory)
        XCTAssertTrue(services.isDemo)
        XCTAssertEqual(factory.calls, [], "no real store, path or client may be constructed in demo mode")
        XCTAssertNil(AppWiring.devices(services, factory: factory), "no sync, hub or stats client in demo mode")
        XCTAssertEqual(factory.calls, [])

        // The demo stores are not the real ones and exist nowhere on disk yet.
        XCTAssertFalse(services.paths.root.path.hasPrefix(root.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: services.paths.root.path))
        XCTAssertEqual(services.settings.values.assistantName, SettingsValues.defaultAssistantName)
        XCTAssertEqual(services.memory.read(), "")
        XCTAssertTrue(services.notes.list().isEmpty)
        XCTAssertTrue(services.actionLog.records().isEmpty)
        XCTAssertTrue(services.timerPersistence.load().isEmpty)

        // Use the demo brain for everything the apps ask.
        let demo = try XCTUnwrap(services.demo)
        var out = try await demo.complete(BrainRequest(messages: [.user("show my notes")]))
        for p in DemoPage.allCases { out += String(decoding: try demo.pageData(p).serialized(), as: UTF8.self) }
        demo.log(ActionRecord(action: "x", target: "y", brain: "local", result: "ok"))
        XCTAssertFalse(out.contains("SECRET"))
        XCTAssertEqual(try fileState(root), before, "real data folder must be byte-for-byte unchanged")
        XCTAssertEqual(factory.calls, [])
    }

    /// Sanity: with demo off the same wiring does use the real factory (so the test above can fail).
    func testRealWiringUsesFactoryWhenDemoOff() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("demo-off-\(UUID().uuidString)", isDirectory: true)
        let factory = RecordingFactory(root: root)
        let services = AppWiring.build(demo: false, factory: factory)
        XCTAssertFalse(services.isDemo)
        XCTAssertNil(services.demo)
        XCTAssertEqual(factory.calls, ["paths", "settings", "memory", "notes", "log", "timers"])
        XCTAssertNotNil(AppWiring.devices(services, factory: factory))
        XCTAssertEqual(factory.calls.last, "devices")
    }
}
