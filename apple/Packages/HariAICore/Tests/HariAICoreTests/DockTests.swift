// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class DockTests: XCTestCase {
    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c
    }()

    /// 30 Nov 2026 (a Monday) at the given time, UTC.
    private func at(_ h: Int, _ m: Int = 0, _ s: Int = 0, day: Int = 30) -> Date {
        cal.date(from: DateComponents(year: 2026, month: 11, day: day, hour: h, minute: m, second: s))!
    }
    private func machine() -> DockStateMachine { DockStateMachine(schedule: .standard, calendar: cal) }

    // MARK: state machine

    func testVoiceAndBrainTransitionsByDay() {
        var m = machine(); let t = at(12)
        XCTAssertEqual(m.handle(.tick, now: t).screen, .idle)
        XCTAssertEqual(m.handle(.voice(.listening), now: t).screen, .listening)
        XCTAssertEqual(m.handle(.voice(.thinking), now: t).screen, .thinking)
        XCTAssertEqual(m.handle(.voice(.speaking), now: t).screen, .speaking)
        XCTAssertEqual(m.handle(.voice(.idle), now: t).screen, .idle)
        XCTAssertEqual(m.handle(.brainBusy(true), now: t).screen, .thinking, "typed chat shows thinking")
        XCTAssertEqual(m.handle(.brainBusy(false), now: t).screen, .idle)
    }

    func testNightSchedule() {
        let s = NightSchedule()
        XCTAssertTrue(s.isNight(at(23), calendar: cal))
        XCTAssertTrue(s.isNight(at(23, 59), calendar: cal))
        XCTAssertTrue(s.isNight(at(0), calendar: cal))
        XCTAssertTrue(s.isNight(at(6, 59), calendar: cal))
        XCTAssertFalse(s.isNight(at(7), calendar: cal))
        XCTAssertFalse(s.isNight(at(12), calendar: cal))
        XCTAssertFalse(s.isNight(at(22, 59), calendar: cal))
        XCTAssertFalse(NightSchedule(enabled: false).isNight(at(2), calendar: cal))
        XCTAssertFalse(NightSchedule(startHour: 5, endHour: 5).isNight(at(5), calendar: cal))
        // same-day window
        let day = NightSchedule(startHour: 13, endHour: 15)
        XCTAssertTrue(day.isNight(at(14), calendar: cal)); XCTAssertFalse(day.isNight(at(15), calendar: cal))
    }

    func testNightDimsThenDisplaySleeps() {
        var m = machine()
        var o = m.handle(.tick, now: at(23, 0, 0))
        XCTAssertEqual(o.screen, .night)
        XCTAssertEqual(o.brightness, m.dimBrightness); XCTAssertFalse(o.displayAsleep)
        o = m.handle(.tick, now: at(23, 9, 59))
        XCTAssertFalse(o.displayAsleep)
        o = m.handle(.tick, now: at(23, 10, 0))
        XCTAssertTrue(o.displayAsleep); XCTAssertEqual(o.brightness, 0)
        XCTAssertEqual(o.screen, .night)
    }

    func testMorningLeavesNight() {
        var m = machine()
        XCTAssertEqual(m.handle(.tick, now: at(6, 59)).screen, .night)
        XCTAssertEqual(m.handle(.tick, now: at(7, 0)).screen, .idle)
    }

    func testTouchWakesThenReturnsToNight() {
        var m = machine()
        _ = m.handle(.tick, now: at(23, 30))
        XCTAssertEqual(m.handle(.userTouch, now: at(23, 30, 5)).screen, .idle)
        XCTAssertEqual(m.handle(.tick, now: at(23, 30, 20)).screen, .idle, "still within wake hold")
        let back = m.handle(.tick, now: at(23, 30, 26))
        XCTAssertEqual(back.screen, .night)
        XCTAssertFalse(back.displayAsleep, "dim timer restarts after a wake")
    }

    func testPushToTalkAtNightWakesForWholeConversation() {
        var m = machine()
        _ = m.handle(.tick, now: at(2))
        XCTAssertEqual(m.handle(.voice(.listening), now: at(2, 0, 1)).screen, .listening)
        XCTAssertEqual(m.handle(.voice(.thinking), now: at(2, 0, 3)).screen, .thinking)
        // long thinking, no events for a minute: still awake because the brain is busy
        XCTAssertEqual(m.handle(.tick, now: at(2, 1, 30)).screen, .thinking)
        XCTAssertEqual(m.handle(.voice(.speaking), now: at(2, 1, 31)).screen, .speaking)
        XCTAssertEqual(m.handle(.voice(.idle), now: at(2, 1, 40)).screen, .idle, "linger on idle after the answer")
        XCTAssertEqual(m.handle(.tick, now: at(2, 2, 1)).screen, .night)
    }

    func testTimerAlwaysWakesAndBeatsEverything() {
        var m = machine()
        _ = m.handle(.tick, now: at(2))
        XCTAssertEqual(m.handle(.ringing(1), now: at(2, 5)).screen, .alert)
        XCTAssertEqual(m.handle(.tick, now: at(2, 20)).screen, .alert, "no timeout while ringing")
        XCTAssertEqual(m.handle(.voice(.speaking), now: at(2, 21)).screen, .alert, "alert wins over voice")
        _ = m.handle(.voice(.idle), now: at(2, 22))
        XCTAssertEqual(m.handle(.ringing(0), now: at(2, 30)).screen, .idle, "result stays visible briefly")
        XCTAssertEqual(m.handle(.tick, now: at(2, 30, 10)).screen, .idle)
        XCTAssertEqual(m.handle(.tick, now: at(2, 30, 31)).screen, .night)
    }

    func testAlertInDaytimeAndDisplayWakesFromSleep() {
        var m = machine()
        _ = m.handle(.tick, now: at(23)); _ = m.handle(.tick, now: at(23, 15))
        let o = m.handle(.ringing(2), now: at(23, 16))
        XCTAssertEqual(o.screen, .alert); XCTAssertFalse(o.displayAsleep); XCTAssertEqual(o.brightness, 1)
        var d = machine()
        XCTAssertEqual(d.handle(.ringing(1), now: at(12)).screen, .alert)
    }

    func testScheduleChangeAppliesImmediately() {
        var m = machine()
        XCTAssertEqual(m.handle(.tick, now: at(12)).screen, .idle)
        XCTAssertEqual(m.handle(.setSchedule(NightSchedule(startHour: 11, endHour: 13)), now: at(12)).screen, .night)
        XCTAssertEqual(m.handle(.setSchedule(NightSchedule(enabled: false)), now: at(12, 0, 1)).screen, .idle)
    }

    func testStartingAppDuringNightGoesNight() {
        var m = machine()
        XCTAssertEqual(m.handle(.tick, now: at(3)).screen, .night)
    }

    // MARK: formatting

    func testFormatClockDateCountdown() {
        XCTAssertEqual(DockFormat.clock(at(0, 5), calendar: cal), "12:05 am")
        XCTAssertEqual(DockFormat.clock(at(12, 0), calendar: cal), "12:00 pm")
        XCTAssertEqual(DockFormat.clock(at(19, 5), calendar: cal), "7:05 pm")
        XCTAssertEqual(DockFormat.clock(at(7, 5), calendar: cal, use24Hour: true), "07:05")
        XCTAssertEqual(DockFormat.date(at(9), calendar: cal), "Mon 30 Nov")
        XCTAssertEqual(DockFormat.countdown(272), "4:32")
        XCTAssertEqual(DockFormat.countdown(3872), "1:04:32")
        XCTAssertEqual(DockFormat.countdown(-5), "0:00")
        XCTAssertEqual(DockFormat.countdown(0.2), "0:01")
    }

    func testFormatUnknownIsDashNeverZero() {
        XCTAssertEqual(DockFormat.percent(nil), "—")
        XCTAssertEqual(DockFormat.percent(0), "0%")
        XCTAssertEqual(DockFormat.temp(nil), "—")
        XCTAssertEqual(DockFormat.ram(used: nil, total: 16), "—")
        XCTAssertEqual(DockFormat.macLine(nil), "CPU — · — · RAM —")
        XCTAssertEqual(DockFormat.pcLine(nil), "CPU — · GPU — · RAM —")
        XCTAssertEqual(DockFormat.brainBadge(nil), "—")
        XCTAssertEqual(DockFormat.macLine(DockMacStats(cpuLoad: 12, cpuTemp: 48, ramUsedGB: 9.12, ramTotalGB: 16)), "CPU 12% · 48 °C · RAM 9.1/16 GB")
        XCTAssertNil(DockFormat.nowPlaying(nil))
        XCTAssertNil(DockFormat.nowPlaying(DockNowPlaying(title: "  ")))
        XCTAssertEqual(DockFormat.nowPlaying(DockNowPlaying(title: "Song", artist: "Band")), "Song · Band")
        XCTAssertEqual(DockFormat.nowPlaying(DockNowPlaying(title: "Song", artist: " ")), "Song")
    }

    func testFormatDueAndTruncate() {
        let now = at(10)
        XCTAssertEqual(DockFormat.due(at(15, 30), now: now, calendar: cal), "today 3:30 pm")
        XCTAssertEqual(DockFormat.due(at(9, 0, day: 31), now: now, calendar: cal), "tomorrow 9:00 am")
        XCTAssertEqual(DockFormat.due(cal.date(from: DateComponents(year: 2026, month: 12, day: 3, hour: 9))!, now: now, calendar: cal), "Thu 9:00 am")
        let far = cal.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 9))!
        XCTAssertEqual(DockFormat.due(far, now: now, calendar: cal), "Tue 15 Dec 9:00 am")
        XCTAssertEqual(DockFormat.due(at(9), now: now, calendar: cal), "overdue")
        XCTAssertEqual(DockFormat.truncated("abcdefghij", max: 5), "abcd…")
        XCTAssertEqual(DockFormat.truncated("abc", max: 5), "abc")
        XCTAssertEqual(DockFormat.truncated("abc", max: 0), "")
    }

    // MARK: aggregation

    private func model(_ build: (inout ClosureDockSource) -> Void, now: Date) -> DockIdleModel {
        var src = ClosureDockSource(); build(&src)
        return DockIdleModel(mac: src, pcs: src, nowPlaying: src, schedule: src, brain: src, calendar: cal, clock: { now })
    }

    func testEmptySourcesShowDashesAndNoRows() {
        let s = model({ _ in }, now: at(10)).snapshot()
        XCTAssertEqual(s.clock, "10:00 am"); XCTAssertEqual(s.date, "Mon 30 Nov")
        XCTAssertEqual(s.macText, "CPU — · — · RAM —"); XCTAssertEqual(s.brainText, "—")
        XCTAssertTrue(s.pcs.isEmpty); XCTAssertNil(s.nowPlaying); XCTAssertNil(s.next)
    }

    func testAggregationFull() {
        let now = at(10)
        let s = model({ src in
            src.mac = { DockMacStats(cpuLoad: 9, cpuTemp: nil, ramUsedGB: 8, ramTotalGB: 16) }
            src.playing = { DockNowPlaying(title: "Track", artist: "Artist", isPlaying: false) }
            src.brain = { DockBrain(.home) }
            src.pcs = { [DockPCStats(deviceID: "b", name: "Laptop", link: .live, receivedAt: now, cpuLoad: 20),
                         DockPCStats(deviceID: "a", name: "Desk", link: .live, receivedAt: now, cpuLoad: 34, gpuLoad: 72, ramUsedGB: 21.4, ramTotalGB: 32, gaming: true)] }
            src.timerItems = { [DockTimerItem(id: "t", label: "Pasta", endsAt: now.addingTimeInterval(272))] }
        }, now: now).snapshot()
        XCTAssertEqual(s.macText, "CPU 9% · — · RAM 8/16 GB")
        XCTAssertEqual(s.brainText, "Home")
        XCTAssertEqual(s.nowPlaying, "Track · Artist"); XCTAssertTrue(s.nowPlayingPaused)
        XCTAssertEqual(s.pcs.map(\.name), ["Desk", "Laptop"], "sorted by name")
        XCTAssertEqual(s.pcs[0].text, "CPU 34% · GPU 72% · RAM 21.4/32 GB"); XCTAssertTrue(s.pcs[0].gaming)
        XCTAssertNil(s.pcs[0].badge); XCTAssertFalse(s.pcs[0].dimmed)
        XCTAssertEqual(s.next?.text, "Pasta · 4:32")
    }

    func testPCStaleAndOffline() {
        let now = at(10)
        func line(_ ago: TimeInterval, link: DockLink = .live) -> DockPCLine {
            DockIdleBuilder.pcLines([DockPCStats(deviceID: "d", name: "PC", link: link, receivedAt: now.addingTimeInterval(-ago), cpuLoad: 50)],
                                    now: now, settings: DockSettings())[0]
        }
        XCTAssertNil(line(5).badge)
        XCTAssertEqual(line(15).badge, "Stale"); XCTAssertTrue(line(15).dimmed)
        XCTAssertEqual(line(60).badge, "Offline")
        XCTAssertEqual(line(60).text, "CPU 50% · GPU — · RAM —", "keeps the last numbers while dimmed")
        XCTAssertEqual(line(1, link: .asleep).badge, "Asleep")
        XCTAssertEqual(line(1, link: .connecting).badge, "Connecting")
        let none = DockIdleBuilder.pcLines([DockPCStats(deviceID: "d", name: "", link: .offline)], now: now, settings: DockSettings())[0]
        XCTAssertEqual(none.name, "PC"); XCTAssertEqual(none.text, "CPU — · GPU — · RAM —")
    }

    func testNextItemPicksSoonestAndSkipsDoneAndRinging() {
        let now = at(10)
        let timers = [DockTimerItem(id: "1", label: "Late", endsAt: now.addingTimeInterval(900)),
                      DockTimerItem(id: "2", label: "Ringing", endsAt: now.addingTimeInterval(-5), isRinging: true)]
        let rem = [DockReminderItem(id: "r1", title: "Done", due: now.addingTimeInterval(60), isDone: true),
                   DockReminderItem(id: "r2", title: "No date", due: nil),
                   DockReminderItem(id: "r3", title: "Call mum", due: now.addingTimeInterval(600))]
        let n = DockIdleBuilder.nextItem(timers: timers, reminders: rem, now: now, calendar: cal, settings: DockSettings())
        XCTAssertEqual(n?.kind, .reminder); XCTAssertEqual(n?.text, "Call mum · today 10:10 am")
        let overdue = DockIdleBuilder.nextItem(timers: timers, reminders: [DockReminderItem(id: "o", title: "Bins", due: now.addingTimeInterval(-3600))],
                                               now: now, calendar: cal, settings: DockSettings())
        XCTAssertEqual(overdue?.isOverdue, true); XCTAssertEqual(overdue?.whenText, "overdue")
        XCTAssertNil(DockIdleBuilder.nextItem(timers: [timers[1]], reminders: [], now: now, calendar: cal, settings: DockSettings()))
        XCTAssertEqual(DockIdleBuilder.ringingCount(timers), 1)
    }

    func testBrainMapping() {
        XCTAssertEqual(DockBrain(.cloud), .cloud); XCTAssertEqual(DockBrain(.local), .local)
        XCTAssertEqual(DockFormat.brainBadge(.local), "On-device")
    }

    // MARK: layout

    func testIdleLayoutFullFitsAtDesignSize() {
        let p = DockLayout.plan(screen: .idle, content: DockContent(hasNext: true, hasNowPlaying: true, pcCount: 2))
        XCTAssertTrue(p.dropped.isEmpty)
        XCTAssertGreaterThanOrEqual(p.minFontSize, 22)
        XCTAssertNotNil(p.placement(.face)); XCTAssertNotNil(p.placement(.clock)); XCTAssertNotNil(p.placement(.pc, index: 1))
        assertInside(p)
    }

    func testTextNeverBelow22AndAlwaysInsideAcrossSizesAndContent() {
        let sizes: [(Double, Double)] = [(1280, 720), (1280, 500), (1000, 400), (800, 480), (1280, 300), (600, 300)]
        for (w, h) in sizes {
            for pcs in 0...3 {
                for screen in DockScreen.allCases {
                    let p = DockLayout.plan(screen: screen, content: DockContent(hasNext: true, hasNowPlaying: true, pcCount: pcs), width: w, height: h)
                    XCTAssertGreaterThanOrEqual(p.minFontSize, 22, "\(screen) \(w)x\(h) pcs \(pcs)")
                    XCTAssertNotNil(p.placement(.clock))
                    XCTAssertFalse(p.dropped.contains(.clock)); XCTAssertFalse(p.dropped.contains(.face))
                    if h >= 500 { assertInside(p) }
                }
            }
        }
    }

    func testPriorityOrderWhenTight() {
        // Everything: next, nowPlaying, mac, 3 PCs, brain on a short screen.
        let full = DockContent(hasNext: true, hasNowPlaying: true, pcCount: 3)
        let tight = DockLayout.plan(screen: .idle, content: full, width: 1280, height: 520)
        XCTAssertFalse(tight.dropped.isEmpty)
        XCTAssertEqual(tight.dropped.first, .brain, "brain badge is dropped first")
        XCTAssertNotNil(tight.placement(.next)); XCTAssertNotNil(tight.placement(.nowPlaying)); XCTAssertNotNil(tight.placement(.mac))
        XCTAssertEqual(tight.placement(.next)?.fontSize, 22, "shrinks to the minimum before dropping")
        // Very short: next timer survives longest of the rows.
        let tiny = DockLayout.plan(screen: .idle, content: full, width: 1280, height: 340)
        XCTAssertNotNil(tiny.placement(.next)); XCTAssertNil(tiny.placement(.pc, index: 0))
        // Rows with no content take no space.
        let empty = DockLayout.plan(screen: .idle, content: DockContent(hasMac: false, hasBrain: false))
        XCTAssertNil(empty.placement(.next)); XCTAssertNil(empty.placement(.mac))
    }

    func testNightLayoutIsOnlyAClock() {
        let p = DockLayout.plan(screen: .night)
        XCTAssertEqual(p.placements.map(\.widget), [.clock])
        XCTAssertGreaterThan(p.placements[0].fontSize, 100)
    }

    private func assertInside(_ p: DockLayoutPlan, file: StaticString = #filePath, line: UInt = #line) {
        for pl in p.placements {
            XCTAssertGreaterThanOrEqual(pl.rect.x, 0, file: file, line: line)
            XCTAssertGreaterThanOrEqual(pl.rect.y, 0, file: file, line: line)
            XCTAssertLessThanOrEqual(pl.rect.maxX, p.size.width + 0.001, "\(pl.widget)", file: file, line: line)
            XCTAssertLessThanOrEqual(pl.rect.maxY, p.size.height + 0.001, "\(pl.widget)", file: file, line: line)
        }
    }
}
