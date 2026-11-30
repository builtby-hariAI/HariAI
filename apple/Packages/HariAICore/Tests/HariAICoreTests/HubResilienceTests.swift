// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class HubResilienceTests: XCTestCase {
    func testConnectionCapTotalAndPerAddress() {
        let l = HubConnectionLimiter(maxOpen: 4, maxPerAddress: 2)
        XCTAssertTrue(l.acquire("a")); XCTAssertTrue(l.acquire("a"))
        XCTAssertFalse(l.acquire("a"), "third from one address is refused")
        XCTAssertTrue(l.acquire("b")); XCTAssertTrue(l.acquire("c"))
        XCTAssertFalse(l.acquire("d"), "fifth overall is refused")
        XCTAssertEqual(l.open, 4)
        l.release("a")
        XCTAssertTrue(l.acquire("d"))
        l.release("zzz")   // unknown address: no underflow
        XCTAssertEqual(l.open, 4)
    }

    func testIdleTimeoutIsThirtySecondsNotTenMinutes() {
        XCTAssertEqual(HubTimeouts.readIdle, 30)
        let t0 = Date(timeIntervalSince1970: 1000)
        let w = HubIdleWatch(now: t0)
        XCTAssertFalse(w.expired(now: t0.addingTimeInterval(29)))
        XCTAssertTrue(w.expired(now: t0.addingTimeInterval(30)))
        w.touch(now: t0.addingTimeInterval(25))
        XCTAssertFalse(w.expired(now: t0.addingTimeInterval(50)), "activity resets the idle clock")
        w.setLimit(HubTimeouts.streamIdle, now: t0.addingTimeInterval(50))
        XCTAssertFalse(w.expired(now: t0.addingTimeInterval(160)))
        XCTAssertTrue(w.expired(now: t0.addingTimeInterval(170)))
    }

    func testHardCapEndsEvenBusyConnections() {
        let t0 = Date(timeIntervalSince1970: 0)
        let w = HubIdleWatch(now: t0)
        w.touch(now: t0.addingTimeInterval(599))
        XCTAssertTrue(w.expired(now: t0.addingTimeInterval(601)))
    }

    func testRestartBackoffThenGivesUp() {
        var b = HubRestartBackoff()
        XCTAssertEqual((0..<6).compactMap { _ in b.next() }, [1, 2, 4, 8, 16, 30])
        XCTAssertNil(b.next())
        b.reset()
        XCTAssertEqual(b.next(), 1)
    }

    func testRequestReadDeadlineIsFifteenSecondsAndFlagWorks() {
        XCTAssertEqual(HubTimeouts.requestRead, 15)
        XCTAssertLessThan(HubTimeouts.requestRead, HubTimeouts.readIdle)
        let f = HubFlag()
        XCTAssertFalse(f.isSet)
        f.set()
        XCTAssertTrue(f.isSet)
    }

    func testStatusLines() {
        XCTAssertTrue(HubListenerStatus.ready(["100.64.0.1"]).line.contains("100.64.0.1"))
        XCTAssertTrue(HubListenerStatus.restarting(attempt: 2, inSeconds: 2).line.contains("Trying again"))
        XCTAssertTrue(HubListenerStatus.failed("x").line.contains("stopped"))
    }
}
