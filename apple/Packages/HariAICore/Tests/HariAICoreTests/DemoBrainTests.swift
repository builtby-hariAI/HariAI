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
        XCTAssertEqual(symbols, ["SPY", "QQQ", "DIA", "IWM"])
        for bad in ["position", "pnl", "p&l", "shares", "profit", "cost_basis"] { XCTAssertFalse(text.contains(bad), bad) }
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
        XCTAssertFalse(DemoMode.isOn(settings: SettingsValues(), environment: [:], arguments: []))
        var s = SettingsValues(); s.demoMode = true
        XCTAssertTrue(DemoMode.isOn(settings: s, environment: [:], arguments: []))
        XCTAssertTrue(DemoMode.isOn(settings: SettingsValues(), environment: [:], arguments: ["app", "--hariai-demo"]))
        XCTAssertTrue(DemoMode.isOn(settings: SettingsValues(), environment: ["HARIAI_DEMO": "1"], arguments: []))
        XCTAssertFalse(DemoMode.isOn(settings: SettingsValues(), environment: ["HARIAI_DEMO": "0"], arguments: []))
    }

    func testSettingsOldFileDecodesWithDemoOff() throws {
        let v = try JSONDecoder().decode(SettingsValues.self, from: Data("{}".utf8))
        XCTAssertFalse(v.demoMode)
    }

    /// Real store with sentinel files: every demo call must leave it byte-for-byte unchanged and never read it.
    func testRealStoreIsNeverTouched() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("demo-store-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let paths = AppPaths(root: root)
        try FileManager.default.createDirectory(at: paths.notesDir, withIntermediateDirectories: true)
        try "SECRET-NOTE".write(to: paths.notesDir.appendingPathComponent("private.md"), atomically: true, encoding: .utf8)
        try "SECRET-LOG\n".write(to: paths.actionsLog, atomically: true, encoding: .utf8)
        try "SECRET-MEM".write(to: paths.memoryFile, atomically: true, encoding: .utf8)
        func snapshot() throws -> [String: Data] {
            var out: [String: Data] = [:]
            for case let u as URL in FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)! {
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: u.path, isDirectory: &isDir), !isDir.boolValue { out[u.path] = try Data(contentsOf: u) }
            }
            return out
        }
        let before = try snapshot()

        let b = DemoBrain()
        var replies = try await b.complete(BrainRequest(messages: [.user("show my notes and weather")]))
        b.log(ActionRecord(action: "add_note", target: "n", brain: "local", result: "ok"))
        for p in DemoPage.allCases { replies += String(decoding: try b.pageData(p).serialized(), as: UTF8.self) }
        _ = await b.snapshot()

        XCTAssertEqual(try snapshot(), before)
        XCTAssertFalse(replies.contains("SECRET"))
    }
}
