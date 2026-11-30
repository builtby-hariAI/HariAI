// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class ReminderTests: XCTestCase {
    func testYearMustBeFourAsciiDigits() {
        for bad in ["+123-01-01", "0000-01-01", "-123-01-01", "２０２６-01-01"] { XCTAssertThrowsError(try ReminderDue.parse(bad), bad) }
        XCTAssertNoThrow(try ReminderDue.parse("2026-01-01"))
    }

    func testUndoOfSetTimerAndAddReminderThroughTheRunner() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ur-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let scheduler = TimerScheduler(alarm: NoTimerAlarm(), notifier: NoTimerNotifier(), persistence: MemoryTimerPersistence(), autoPoll: false)
        let store = InMemoryReminderStore()
        let log = ActionLog(url: dir.appendingPathComponent("a.log"))
        let runner = ToolRunner(tools: TimerTools.all(scheduler: scheduler) + ReminderTools.all(store: store), context: makeVoiceToolContext(), log: log,
                                undoHandlers: TimerTools.undoHandlers(scheduler: scheduler).merging(ReminderTools.undoHandlers(store: store)) { a, _ in a })
        let t = await runner.execute(name: "set_timer", input: ["seconds": .number(60)], brain: .local)
        let timerID = try XCTUnwrap(JSONValue.parse(Data(t.text.utf8))["id"]?.string)
        let r = await runner.execute(name: "add_reminder", input: ["text": .string("milk")], brain: .local)
        let remID = try XCTUnwrap(JSONValue.parse(Data(r.text.utf8))["id"]?.string)
        XCTAssertEqual(log.records().compactMap { $0.undo?.kind }, ["cancel_timer", "cancel_reminder"])
        var left = await scheduler.list().count
        XCTAssertEqual(left, 1)
        let u1 = await runner.undoAction(id: timerID)
        XCTAssertEqual(u1.status, .ok)
        left = await scheduler.list().count
        XCTAssertEqual(left, 0)
        let u2 = await runner.undoAction(id: remID)
        XCTAssertEqual(u2.status, .ok)
        let open = try await store.list(inList: nil, includeCompleted: true, limit: 10)
        XCTAssertTrue(open.isEmpty)
        let again = await runner.undoAction(id: timerID)
        XCTAssertEqual(again.status, .error, "never undone twice")
    }

    func testRestoreDropsInsaneSavedTimers() async {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let good = HariTimer(id: "aaaaaaaa", label: "ok", seconds: 60, startedAt: now, endsAt: now.addingTimeInterval(60), state: .running)
        var huge = good; huge.id = "bbbbbbbb"; huge.endsAt = now.addingTimeInterval(1e12)
        var zero = good; zero.id = "cccccccc"; zero.seconds = 0
        var dup = good; dup.label = "dup"
        let p = MemoryTimerPersistence(); p.save([good, huge, zero, dup])
        let s = TimerScheduler(clock: { now }, alarm: NoTimerAlarm(), notifier: NoTimerNotifier(), persistence: p, autoPoll: false)
        await s.restore()
        let ids = await s.list().map(\.id)
        XCTAssertEqual(ids, ["aaaaaaaa"])
    }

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
        let milkID = try XCTUnwrap(JSONValue.parse(Data(a.text.utf8))["id"]?.string)
        XCTAssertEqual(milkID.count, 8, "spec: an 8 hex id")
        XCTAssertTrue(milkID.allSatisfy { "0123456789abcdef".contains($0) })
        XCTAssertEqual(a.undo, UndoRef(kind: "cancel_reminder", id: milkID))
        _ = try await tools["add_reminder"]!.run(["text": .string("call bank")], context: ctx)
        let l = try JSONValue.parse(Data(try await tools["list_reminders"]!.run([:], context: ctx).text.utf8))
        let rows = try XCTUnwrap(l["reminders"]?.array)
        XCTAssertEqual(rows.map { $0["text"]?.string }, ["milk", "call bank"])
        XCTAssertEqual(rows[0]["id"]?.string, milkID)
        XCTAssertEqual(rows[0]["due"]?.string, "2026-12-01")
        XCTAssertEqual(rows[0]["done"]?.bool, false)
        let c = try await tools["complete_reminder"]!.run(["id": .string(milkID)], context: ctx)
        XCTAssertEqual(c.text, "Done: milk.")
        let c2 = try await tools["complete_reminder"]!.run(["id": .string(milkID)], context: ctx)   // already done: ok
        XCTAssertEqual(c2.text, "Done: milk.")
        let l2 = try JSONValue.parse(Data(try await tools["list_reminders"]!.run([:], context: ctx).text.utf8))
        XCTAssertEqual(l2["reminders"]?.array?.count, 1)
        let l3 = try JSONValue.parse(Data(try await tools["list_reminders"]!.run(["include_done": .bool(true)], context: ctx).text.utf8))
        XCTAssertEqual(l3["reminders"]?.array?.count, 2, "include_done is the spec name")
        do { _ = try await tools["add_reminder"]!.run(["text": .string("x"), "due": .string("nope")], context: ctx); XCTFail() }
        catch { XCTAssertTrue(error is ToolError) }
        do { _ = try await tools["complete_reminder"]!.run(["text": .string("zzz")], context: ctx); XCTFail() }
        catch { XCTAssertTrue(error is ToolError) }
    }
}
