// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class StatsRobustnessTests: XCTestCase {
    func testFailedStartClosesTheSessionAndLeavesNoSubscriber() async {
        let m = StatsManager()
        let bad = FailingStatsSession()
        await m.deviceConnected("pc", session: bad, tick: nil)
        XCTAssertTrue(bad.isClosed, "the failed session must be closed, not leaked")
        let ids = await m.connectedDevices()
        XCTAssertTrue(ids.isEmpty)
        XCTAssertEqual(m.store.device("pc")?.link, .offline)
    }

    func testReconnectReplacesAndClosesTheOldSession() async {
        let m = StatsManager()
        let a = FakeStatsSession(), b = FakeStatsSession()
        await m.deviceConnected("pc", session: a, tick: nil)
        await m.deviceConnected("pc", session: b, tick: nil)
        XCTAssertTrue(a.isClosed)
        XCTAssertFalse(b.isClosed)
        let ids = await m.connectedDevices()
        XCTAssertEqual(ids, ["pc"])
        await m.deviceDisconnected("pc")
    }

    func testBadTickValuesDoNotTrap() async {
        for tick in [0.0, -1.0, .nan, .infinity] {
            let session = FakeStatsSession()
            let sub = PeerStatsSubscriber(deviceID: "pc", session: session, store: PeerStatsStore())
            let run = Task { await sub.run(tick: tick) }
            try? await Task.sleep(nanoseconds: 20_000_000)
            session.hangUp()
            await run.value
        }
    }

    func testStoreAnnouncesOnlyRealChanges() {
        let store = PeerStatsStore()
        final class Count: @unchecked Sendable { var n = 0 }
        let c = Count()
        store.onChange = { c.n += 1 }
        store.update("pc") { $0.link = .live }
        store.update("pc") { $0.link = .live }         // same value: silent
        store.update("pc") { $0.link = .stale }
        XCTAssertEqual(c.n, 2)
        store.remove("pc"); store.remove("pc")
        XCTAssertEqual(c.n, 3)
    }
}
