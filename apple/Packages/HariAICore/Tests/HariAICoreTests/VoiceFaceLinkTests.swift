// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class VoiceFaceLinkTests: XCTestCase {
    final class Box: @unchecked Sendable { var last: VoiceFaceLink.Output?; var count = 0 }

    func testVoiceLevelsDriveTheFace() {
        let hub = VoiceEventHub(), box = Box()
        let link = VoiceFaceLink(hub: hub) { box.last = $0; box.count += 1 }
        hub.send(.phase(.listening)); hub.send(.micLevel(0.6))
        XCTAssertEqual(box.last, .init(state: .listening, level: Double(Float(0.6))))
        hub.send(.outputLevel(0.9))
        XCTAssertEqual(box.last?.level ?? 0, Double(Float(0.6)), accuracy: 1e-6, "speaker level is ignored while listening")
        hub.send(.phase(.thinking))
        XCTAssertEqual(box.last, .init(state: .thinking, level: 0))
        hub.send(.phase(.speaking)); hub.send(.outputLevel(0.8))
        XCTAssertEqual(box.last?.state, .speaking)
        XCTAssertEqual(box.last?.level ?? 0, Double(Float(0.8)), accuracy: 1e-6)
        hub.send(.phase(.idle))
        XCTAssertEqual(link.output, .init(state: .idle, level: 0))
    }

    func testLevelsAreClampedAndPauseSleeps() {
        let hub = VoiceEventHub(), box = Box()
        let link = VoiceFaceLink(hub: hub) { box.last = $0 }; defer { withExtendedLifetime(link) {} }
        hub.send(.phase(.listening)); hub.send(.micLevel(7))
        XCTAssertEqual(box.last?.level, 1)
        hub.send(.micLevel(.nan))
        XCTAssertEqual(box.last?.level, 0)
        hub.send(.paused(true))
        XCTAssertEqual(box.last, .init(state: .sleep, level: 0))
        hub.send(.paused(false))
        XCTAssertEqual(box.last?.state, .listening)
    }

    func testTextEventsDoNotRedraw() {
        let hub = VoiceEventHub(), box = Box()
        let link = VoiceFaceLink(hub: hub) { _ in box.count += 1 }; defer { withExtendedLifetime(link) {} }
        hub.send(.partialText("hi")); hub.send(.heard("hi"))
        XCTAssertEqual(box.count, 0)
    }

    func testToolRegistryHasTimersAndReminders() async {
        let tools = BuiltinTools.all(timers: TimerScheduler(alarm: NoTimerAlarm(), notifier: NoTimerNotifier(), persistence: MemoryTimerPersistence()),
                                     reminders: InMemoryReminderStore())
        let names = Set(tools.map { $0.name })
        for n in ["set_timer", "cancel_timer", "list_timers", "add_reminder", "list_reminders", "complete_reminder", "system_stats", "add_note"] { XCTAssertTrue(names.contains(n), n) }
        XCTAssertEqual(names.count, Set(tools.map { $0.name }).count)
    }
}
