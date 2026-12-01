// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class VaultReaderTests: XCTestCase {
    var tmp: URL!
    var vault: URL!

    override func setUpWithError() throws {
        tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vault-test-\(UUID().uuidString)")
        vault = tmp.appendingPathComponent("SampleVault")
        try FileManager.default.createDirectory(at: vault, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: tmp) }

    @discardableResult
    func write(_ rel: String, _ text: String, modified: Date? = nil, in base: URL? = nil) throws -> URL {
        let url = (base ?? vault).appendingPathComponent(rel)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try text.write(to: url, atomically: true, encoding: .utf8)
        if let m = modified { try FileManager.default.setAttributes([.modificationDate: m], ofItemAtPath: url.path) }
        return url
    }
    func day(_ n: Int) -> Date { Date(timeIntervalSince1970: 1_700_000_000 + Double(n) * 86_400) }

    func makeSample() throws {
        try write("index.md", "---\ntype: \"hub\"\nsource: sample-notes\nbroken line without colon\n---\n# Home\nWelcome.\n")
        try write("Projects/Garden.md", "- [ ] Buy seeds 2026-12-05\n- [x] Dig beds\n- [ ] Water plants\n", modified: day(1500))
        try write("Projects/Kitchen.md", "---\ntype: project\n---\n- [ ] Repaint cabinets 2026-11-20\n  - [ ] Sand doors 2026-11-25\n", modified: day(1))
        try write("00 Inbox/idea-a.md", "# Solar lamp\nA lamp that charges by day.\n", modified: day(5))
        try write("00 Inbox/idea-b.md", "---\ntitle: Tea shelf\n---\n\nA shelf above the kettle.\n", modified: day(8))
        try write("wiki/Primus/secret.md", "- [ ] Primus-owned task\n")
        try write("wiki/Other/page.md", "- [ ] Wiki task 2026-12-02\n")
        try write(".obsidian/workspace.md", "- [ ] hidden config task\n")
        try write(".trash/old.md", "- [ ] trashed task\n")
    }

    func testIndexFrontmatterVariants() throws {
        try makeSample()
        let idx = try XCTUnwrap(FileVaultReader(root: vault).readIndex())
        XCTAssertEqual(idx.type, "hub")
        XCTAssertEqual(idx.source, "sample-notes")
        XCTAssertTrue(idx.body.contains("Welcome."))
    }

    func testMissingAndBadFrontmatter() throws {
        let r = FileVaultReader(root: vault)
        XCTAssertNil(try r.readIndex())
        try write("index.md", "---\ntype: hub\nnever closed\n# Home\n")
        var idx = try XCTUnwrap(r.readIndex())
        XCTAssertNil(idx.type)
        XCTAssertTrue(idx.body.contains("# Home"))
        try write("index.md", "# No frontmatter\n")
        idx = try XCTUnwrap(r.readIndex())
        XCTAssertTrue(idx.frontmatter.isEmpty)
        try write("index.md", "---\n: : [ bad\n  nested: x\n---\nbody\n")
        idx = try XCTUnwrap(r.readIndex())
        XCTAssertNil(idx.type)
        XCTAssertEqual(idx.body, "body\n")
    }

    func testOpenTodosSortedOldestFirstAndFiltered() throws {
        try makeSample()
        let todos = try FileVaultReader(root: vault).openTodos()
        XCTAssertEqual(todos.map(\.text), [
            "Repaint cabinets 2026-11-20", "Sand doors 2026-11-25", "Wiki task 2026-12-02",
            "Buy seeds 2026-12-05"] + ["Water plants"])
        XCTAssertFalse(todos.contains { $0.text.contains("Dig beds") })
        XCTAssertEqual(todos.first?.path, "Projects/Kitchen.md")
        let water = try XCTUnwrap(todos.first { $0.text == "Water plants" })
        XCTAssertFalse(water.hasInlineDate)
        XCTAssertEqual(water.date.timeIntervalSince1970, day(1500).timeIntervalSince1970, accuracy: 1)
    }

    func testSkipsPrimusAndHidden() throws {
        try makeSample()
        let all = try FileVaultReader(root: vault).openTodos()
        XCTAssertFalse(all.contains { $0.path.hasPrefix("wiki/Primus") || $0.path.hasPrefix(".") })
        XCTAssertTrue(all.contains { $0.path == "wiki/Other/page.md" })
    }

    func testRecentIdeasNewestFirst() throws {
        try makeSample()
        let ideas = try FileVaultReader(root: vault).recentIdeas(limit: 10)
        XCTAssertEqual(ideas.map(\.title), ["Tea shelf", "idea-a"].map { $0 == "idea-a" ? "idea-a" : $0 })
        XCTAssertEqual(ideas[0].firstLine, "A shelf above the kettle.")
        XCTAssertEqual(ideas[1].firstLine, "Solar lamp")
        XCTAssertEqual(try FileVaultReader(root: vault).recentIdeas(limit: 1).count, 1)
    }

    func testSymlinkEscapeIsRefused() throws {
        try makeSample()
        let outside = tmp.appendingPathComponent("Outside")
        try write("leak.md", "- [ ] outside task\n", in: outside)
        try write("index.md", "---\ntype: leaked\n---\n", in: outside)
        let fm = FileManager.default
        do {
            try fm.createSymbolicLink(at: vault.appendingPathComponent("linkdir"), withDestinationURL: outside)
            try fm.removeItem(at: vault.appendingPathComponent("index.md"))
            try fm.createSymbolicLink(at: vault.appendingPathComponent("index.md"), withDestinationURL: outside.appendingPathComponent("index.md"))
        } catch {
            throw XCTSkip("symlinks unsupported here: \(error)")
        }
        let r = FileVaultReader(root: vault)
        XCTAssertFalse(try r.openTodos().contains { $0.text == "outside task" })
        XCTAssertNil(try r.readIndex())
    }

    func testSizeAndFileCountCaps() throws {
        try write("big.md", "- [ ] big task\n" + String(repeating: "x", count: 5_000))
        try write("small.md", "- [ ] small task\n")
        let r = FileVaultReader(root: vault, maxFileBytes: 1_000)
        XCTAssertEqual(try r.openTodos().map(\.text), ["small task"])
        for i in 0..<10 { try write("n\(i).md", "- [ ] t\(i)\n") }
        let capped = FileVaultReader(root: vault, maxFiles: 3)
        XCTAssertLessThanOrEqual(try capped.openTodos().count, 3)
    }

    func testMissingRootThrows() {
        let r = FileVaultReader(root: tmp.appendingPathComponent("nope"))
        XCTAssertThrowsError(try r.openTodos())
    }
}

