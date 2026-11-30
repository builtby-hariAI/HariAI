// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class DockAdapterTests: XCTestCase {
    func testVoicePhaseRawValuesMatch() {
        for p in [VoicePhase.idle, .listening, .thinking, .speaking] {
            XCTAssertEqual(DockVoice(p).rawValue, p.rawValue)
        }
    }

    func testTimerMapping() {
        let now = Date(timeIntervalSince1970: 5000)
        var t = HariTimer(id: "t1", label: "tea", seconds: 60, startedAt: now, endsAt: now.addingTimeInterval(60), state: .running)
        XCTAssertEqual(DockTimerItem(t), DockTimerItem(id: "t1", label: "tea", endsAt: now.addingTimeInterval(60), isRinging: false))
        t.state = .ringing
        XCTAssertTrue(DockTimerItem(t).isRinging)
    }

    func testReminderMapping() throws {
        let due = try ReminderDue.parse("2026-12-01T09:30")
        let item = ReminderItem(id: "r", text: "call the bank", list: "Reminders", due: due, completed: true)
        let d = DockReminderItem(item, deviceTimeZone: TimeZone(identifier: "UTC")!)
        XCTAssertEqual(d.title, "call the bank")
        XCTAssertTrue(d.isDone)
        XCTAssertNotNil(d.due)
        XCTAssertNil(DockReminderItem(ReminderItem(id: "x", text: "a", list: "l")).due)
    }

    func testLinkMapping() {
        XCTAssertEqual(DockLink(.live), .live)
        XCTAssertEqual(DockLink(.connecting), .connecting)
        XCTAssertEqual(DockLink(.stale), .stale)
        XCTAssertEqual(DockLink(.offline), .offline)
        XCTAssertEqual(DockLink(.ended(.sleep)), .asleep)
        XCTAssertEqual(DockLink(.ended(.unsub)), .offline)
        XCTAssertEqual(DockLink(.refused(.disabled)), .unavailable)
    }

    func testPCStatsMappingKeepsUnknownAsNil() {
        let d = DeviceStats(deviceID: "pc")
        let m = DockPCStats(d, name: "Gaming PC")
        XCTAssertEqual(m.name, "Gaming PC")
        XCTAssertEqual(m.link, .connecting)
        XCTAssertNil(m.cpuLoad)
        XCTAssertNil(m.gaming)
    }
}
