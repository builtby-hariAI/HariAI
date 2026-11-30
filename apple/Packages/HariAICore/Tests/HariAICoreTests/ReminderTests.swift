// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class ReminderTests: XCTestCase {
    func testDueParsing() throws {
        let d = try ReminderDue.parse("2026-12-01")
        XCTAssertEqual([d.year, d.month, d.day], [2026, 12, 1]); XCTAssertFalse(d.hasTime)
        let t = try ReminderDue.parse("2026-12-01T09:30")
        XCTAssertEqual([t.hour, t.minute, t.second], [9, 30, 0]); XCTAssertNil(t.utcOffsetSeconds)
        XCTAssertEqual(try ReminderDue.parse("2026-12-01T09:30:15Z").utcOffsetSeconds, 0)
        XCTAssertEqual(try ReminderDue.parse("2026-12-01T09:30+05:30").utcOffsetSeconds, 19800)
        XCTAssertEqual(try ReminderDue.parse("2026-12-01T09:30-08:00").utcOffsetSeconds, -28800)
        XCTAssertEqual(t.text, "2026-12-01 09:30")
        XCTAssertEqual(try ReminderDue.parse("2028-02-29").day, 29)
    }

    func testDueRejectsBad() {
        for s in ["tomorrow", "2026-13-01", "2026-02-29", "2026-12-01T25:00", "2026-12-01T9:30", "2026-1-01", "2026-12-01T09:30+99:00", "2026-12-01T09"] {
            XCTAssertThrowsError(try ReminderDue.parse(s), s)
        }
    }

    func testAbsoluteDate() throws {
        let d = try ReminderDue.parse("2026-12-01T09:30:00Z").date()
        XCTAssertEqual(d?.timeIntervalSince1970, 1_796_117_400)
    }

    func testDraftValidation() throws {
        let d = try ReminderDraft.validated(text: "  milk ", list: " Shopping ", due: nil)
        XCTAssertEqual(d.text, "milk"); XCTAssertEqual(d.list, "Shopping"); XCTAssertNil(d.due)
        XCTAssertNil(try ReminderDraft.validated(text: "x", list: "  ", due: "").list)
        XCTAssertThrowsError(try ReminderDraft.validated(text: nil, list: nil, due: nil))
        XCTAssertThrowsError(try ReminderDraft.validated(text: "  ", list: nil, due: nil))
        XCTAssertThrowsError(try ReminderDraft.validated(text: String(repeating: "a", count: 301), list: nil, due: nil))
        XCTAssertThrowsError(try ReminderDraft.validated(text: "a", list: String(repeating: "l", count: 61), due: nil))
        XCTAssertThrowsError(try ReminderDraft.validated(text: "a", list: nil, due: "soon"))
    }

    func testMatcher() throws {
        let items = [ReminderItem(id: "1", text: "Buy milk", list: "S"), ReminderItem(id: "2", text: "Buy milk chocolate", list: "S"),
                     ReminderItem(id: "3", text: "Call bank", list: "P"), ReminderItem(id: "4", text: "Old", list: "P", completed: true)]
        XCTAssertEqual(try ReminderMatcher.find("buy milk", in: items).id, "1")
        XCTAssertEqual(try ReminderMatcher.find("bank", in: items).id, "3")
        XCTAssertThrowsError(try ReminderMatcher.find("buy", in: items))
        XCTAssertThrowsError(try ReminderMatcher.find("old", in: items))
        XCTAssertThrowsError(try ReminderMatcher.find("zzz", in: items))
    }

    func testToolsEndToEnd() async throws {
        let store = InMemoryReminderStore()
        let ctx = makeVoiceToolContext()
        let tools = Dictionary(uniqueKeysWithValues: ReminderTools.all(store: store).map { ($0.name, $0) })
        XCTAssertEqual(Set(tools.keys), ["add_reminder", "list_reminders", "complete_reminder"])
        let a = try await tools["add_reminder"]!.run(["text": .string("milk"), "list": .string("Shopping"), "due": .string("2026-12-01")], context: ctx)
        XCTAssertEqual(a.text, "Added milk to Shopping, due 2026-12-01.")
        _ = try await tools["add_reminder"]!.run(["text": .string("call bank")], context: ctx)
        let l = try await tools["list_reminders"]!.run([:], context: ctx)
        XCTAssertEqual(l.text, "milk [Shopping] due 2026-12-01\ncall bank [Reminders]")
        let c = try await tools["complete_reminder"]!.run(["text": .string("milk")], context: ctx)
        XCTAssertEqual(c.text, "Done: milk.")
        let l2 = try await tools["list_reminders"]!.run([:], context: ctx)
        XCTAssertEqual(l2.text, "call bank [Reminders]")
        do { _ = try await tools["add_reminder"]!.run(["text": .string("x"), "due": .string("nope")], context: ctx); XCTFail() }
        catch { XCTAssertTrue(error is ToolError) }
        do { _ = try await tools["complete_reminder"]!.run(["text": .string("zzz")], context: ctx); XCTFail() }
        catch { XCTAssertTrue(error is ToolError) }
    }
}
