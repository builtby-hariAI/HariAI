// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIAppModel

private var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }

final class ReminderParserTests: XCTestCase {
    func parts(_ d: Date) -> DateComponents { utc.dateComponents([.day, .hour, .minute], from: d) }

    func testRelativeMinutesAndHours() {
        let p = ReminderParser.parse("call mum in 20 minutes", now: t0, calendar: utc)
        XCTAssertEqual(p.text, "call mum")
        XCTAssertEqual(p.due, t0.addingTimeInterval(1200))
        let h = ReminderParser.parse("in 2 hours, stretch", now: t0, calendar: utc)
        XCTAssertEqual(h.text, "stretch")
        XCTAssertEqual(h.due, t0.addingTimeInterval(7200))
    }

    func testAtTimeRollsToTomorrowWhenPast() {
        let now = utc.date(from: DateComponents(year: 2027, month: 1, day: 15, hour: 8, minute: 0))!
        let later = ReminderParser.parse("take pills at 6pm", now: now, calendar: utc)
        XCTAssertEqual(later.text, "take pills")
        XCTAssertEqual(parts(later.due!).hour, 18)
        XCTAssertEqual(parts(later.due!).day, 15)
        let past = ReminderParser.parse("stand up at 7:30", now: now, calendar: utc)
        XCTAssertEqual(parts(past.due!).day, 16)
        XCTAssertEqual(parts(past.due!).minute, 30)
    }

    func testTomorrow() {
        let now = utc.date(from: DateComponents(year: 2027, month: 1, day: 15, hour: 8))!
        let a = ReminderParser.parse("tomorrow buy milk", now: now, calendar: utc)
        XCTAssertEqual(a.text, "buy milk")
        XCTAssertEqual(parts(a.due!).day, 16)
        XCTAssertEqual(parts(a.due!).hour, 9)
        let b = ReminderParser.parse("tomorrow at 7am gym", now: now, calendar: utc)
        XCTAssertEqual(b.text, "gym")
        XCTAssertEqual(parts(b.due!).hour, 7)
        XCTAssertEqual(parts(b.due!).day, 16)
    }

    func testNoTimeFound() {
        let p = ReminderParser.parse("buy a present for 3 people", now: t0, calendar: utc)
        XCTAssertNil(p.due)
        XCTAssertEqual(p.text, "buy a present for 3 people")
    }
}

@MainActor
final class QuickCaptureViewModelTests: XCTestCase {
    func make() -> (QuickCaptureViewModel, FakeNotes, FakeReminders) {
        let n = FakeNotes(), r = FakeReminders()
        return (QuickCaptureViewModel(notes: n, reminders: r, now: { t0 }, calendar: utc), n, r)
    }

    func testSaveNoteTrimsAndClears() async {
        let (vm, notes, _) = make()
        XCTAssertFalse(vm.canSave)
        vm.text = "  buy bread \n"
        XCTAssertTrue(vm.canSave)
        await vm.save()
        XCTAssertEqual(notes.saved.first?.0, "buy bread")
        XCTAssertEqual(vm.text, "")
        XCTAssertFalse(vm.isError)
    }

    func testNoteFailureKeepsText() async {
        let (vm, notes, _) = make()
        notes.fail = true
        vm.text = "keep me"
        await vm.save()
        XCTAssertTrue(vm.isError)
        XCTAssertEqual(vm.text, "keep me")
    }

    func testTooLongIsRefused() {
        let (vm, _, _) = make()
        vm.text = String(repeating: "a", count: QuickCaptureViewModel.maxChars + 1)
        XCTAssertFalse(vm.canSave)
    }

    func testReminderFromTextSchedules() async {
        let (vm, _, rem) = make()
        vm.kind = .reminder
        vm.text = "call mum in 10 minutes"
        await vm.save()
        XCTAssertEqual(rem.scheduled.first?.0, "call mum")
        XCTAssertEqual(rem.scheduled.first?.1, t0.addingTimeInterval(600))
        XCTAssertEqual(vm.result, "Reminder set.")
        XCTAssertEqual(vm.text, "")
    }

    func testReminderNeedsTimeAndAllowsPicker() async {
        let (vm, _, rem) = make()
        vm.kind = .reminder
        vm.text = "water plants"
        await vm.save()
        XCTAssertTrue(vm.isError)
        XCTAssertEqual(vm.result, "Pick a time for the reminder.")
        vm.customDue = t0.addingTimeInterval(3600)
        await vm.save()
        XCTAssertEqual(rem.scheduled.first?.0, "water plants")
        XCTAssertNil(vm.customDue)
    }

    func testReminderBlockedCases() async {
        let (vm, _, rem) = make()
        vm.kind = .reminder
        vm.text = "x"
        vm.customDue = t0.addingTimeInterval(-5)
        await vm.save()
        XCTAssertEqual(vm.result, "That time has already passed.")
        vm.customDue = t0.addingTimeInterval(60)
        rem.allowed = false
        await vm.save()
        XCTAssertTrue(vm.result?.hasPrefix("Notifications are off") == true)
        rem.allowed = true; rem.pending = QuickCaptureViewModel.maxPendingReminders
        await vm.save()
        XCTAssertTrue(vm.result?.hasPrefix("You have too many") == true)
        XCTAssertTrue(rem.scheduled.isEmpty)
    }
}

@MainActor
final class SendFileViewModelTests: XCTestCase {
    func file(_ name: String, _ size: Int64) -> OutgoingFile { OutgoingFile(url: URL(fileURLWithPath: "/tmp/\(name)"), sizeBytes: size) }

    func testAddDedupesAndEnforcesLimits() {
        let vm = SendFileViewModel(sender: FakeNearby())
        XCTAssertEqual(vm.add([file("a.pdf", 1500), file("a.pdf", 1500)]), 0)
        XCTAssertEqual(vm.files.count, 1)
        XCTAssertEqual(vm.totalText, "1 file, 1.5 KB")
        let refused = vm.add([file("huge.bin", SendFileViewModel.maxFileBytes + 1)])
        XCTAssertEqual(refused, 1)
        XCTAssertNotNil(vm.message)
        XCTAssertEqual(vm.files.count, 1)
    }

    func testSendHappyPathClearsFiles() async {
        let vm = SendFileViewModel(sender: FakeNearby())
        await vm.refreshPeers()
        XCTAssertEqual(vm.selectedPeerID, "p1")
        vm.add([file("a.pdf", 10)])
        XCTAssertTrue(vm.canSend)
        await vm.send()?.value
        XCTAssertEqual(vm.progress, .done)
        XCTAssertEqual(vm.message, "Sent to Mac mini.")
        XCTAssertTrue(vm.files.isEmpty)
        XCTAssertFalse(vm.isSending)
    }

    func testDeclinedKeepsFiles() async {
        var n = FakeNearby(); n.script = [.waitingForAccept, .declined]
        let vm = SendFileViewModel(sender: n)
        await vm.refreshPeers()
        vm.add([file("a.pdf", 10)])
        await vm.send()?.value
        XCTAssertEqual(vm.message, "Mac mini said no. Nothing was sent.")
        XCTAssertEqual(vm.files.count, 1)
    }

    func testStubIsHonest() async {
        let vm = SendFileViewModel(sender: StubNearbySender())
        await vm.refreshPeers()
        vm.add([file("a.pdf", 10)])
        XCTAssertFalse(vm.isAvailable)
        XCTAssertFalse(vm.canSend)
        XCTAssertNil(vm.send())
        XCTAssertEqual(vm.message, "Sending to nearby devices is not set up in this build yet.")
    }

    func testTransportFailureMessage() async {
        var n = FakeNearby(); n.script = []; n.error = NearbyError.failed("x")
        let vm = SendFileViewModel(sender: n)
        await vm.refreshPeers()
        vm.add([file("a.pdf", 10)])
        await vm.send()?.value
        XCTAssertEqual(vm.message, "Could not send to Mac mini. Is it on, awake and on Tailscale?")
        XCTAssertEqual(vm.files.count, 1)
    }
}
