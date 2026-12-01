// Built by Hari - MIT License
import XCTest
import Foundation
import HariAICore
@testable import HariAIDock

final class PCHubSnapshotTests: XCTestCase {
    static let sample = """
    {"ok":true,"host":"test-pc","ts":1700000000000,"cpu":{"load":0,"temp":null},
     "gpu":{"name":"GPU","load":4,"temp":33,"vramUsed":591,"vramTotal":8192},
     "ram":{"used":10.8,"total":80},"drives":[{"name":"C","used":149.4,"total":476.4}],
     "fans":[{"name":"F1","rpm":900,"pct":30}],
     "network":{"rxBps":null,"txBps":null,"down":null,"up":null},"power":{"watts":null},
     "temps":{"cpu":null,"gpu":33},"topApps":[{"name":"app","cpu":3.4,"ramMB":200}],"game":null,"extra":{"x":1}}
    """
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    func d(_ s: String) -> Data { Data(s.utf8) }

    func testSampleDecodesAndKeepsNullsUnknown() throws {
        let s = try XCTUnwrap(PCHubSnapshot.decode(d(Self.sample)))
        XCTAssertEqual(s.host, "test-pc")
        XCTAssertEqual(s.cpu?.load, 0); XCTAssertNil(s.cpu?.temp)
        XCTAssertEqual(s.gpu?.vramTotalMB, 8192); XCTAssertEqual(s.ram?.totalGB, 80)
        XCTAssertEqual(s.drives?.first?.name, "C"); XCTAssertNil(s.powerWatts); XCTAssertEqual(s.temps?["gpu"], 33)
        XCTAssertNil(s.temps?["cpu"])
        let m = s.monitorSample()
        XCTAssertEqual(m.cpuLoad, 0); XCTAssertNil(m.cpuTemp); XCTAssertEqual(m.gpuTemp, 33); XCTAssertEqual(m.gpuLoad, 4)
        XCTAssertNil(m.netDownKbps); XCTAssertNil(m.netUpKbps)
        XCTAssertEqual(m.gaming, false); XCTAssertNil(m.game)
        XCTAssertEqual(m.topApps, [MonitorApp(name: "app", percent: 3)])
    }

    func testWrappedShapeDecodesTheSame() throws {
        let wrapped = "{\"ok\":true,\"data\":" + Self.sample + "}"
        XCTAssertEqual(PCHubSnapshot.decode(d(wrapped)), PCHubSnapshot.decode(d(Self.sample)))
        XCTAssertNil(PCHubSnapshot.decode(d("{\"ok\":false,\"data\":" + Self.sample + "}")))
    }

    func testNullsAndMissingAreNilNeverZero() throws {
        let s = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ok\":true,\"ts\":1700000000000,\"cpu\":{\"load\":null,\"temp\":null},\"gpu\":{},\"ram\":{\"used\":null}}")))
        let m = s.monitorSample()
        XCTAssertNil(m.cpuLoad); XCTAssertNil(m.gpuLoad); XCTAssertNil(m.gpuTemp); XCTAssertNil(m.gaming)
        let st = s.dockStats(deviceID: "p", name: "PC", receivedAt: t0, now: t0)
        XCTAssertNil(st.cpuLoad); XCTAssertNil(st.ramUsedGB); XCTAssertNil(st.gaming)
    }

    func testWrongTypesAndBadListItemsAreSkipped() throws {
        let s = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ts\":1700000000000,\"cpu\":{\"load\":\"high\",\"temp\":55},\"drives\":[5,{\"name\":\"D\",\"used\":1,\"total\":2}]}")))
        XCTAssertNil(s.cpu?.load); XCTAssertEqual(s.cpu?.temp, 55); XCTAssertEqual(s.drives?.count, 1)
    }

    func testGameOnFiresStartedGamingOnce() throws {
        let json = "{\"ok\":true,\"ts\":1700000000000,\"game\":{\"game\":\"Some Game\",\"since\":1699999000000,\"fps\":143.6}}"
        let s = try XCTUnwrap(PCHubSnapshot.decode(d(json)))
        let m = s.monitorSample()
        XCTAssertEqual(m.gaming, true); XCTAssertEqual(m.game, "Some Game"); XCTAssertEqual(m.fps, 144)
        let monitor = MonitorModel(options: MonitorOptions())
        monitor.options.autoSwitchOnGaming = true
        XCTAssertEqual(monitor.ingestPC(m, now: t0), [.pcStartedGaming(game: "Some Game")])
        XCTAssertEqual(monitor.ingestPC(m, now: t0.addingTimeInterval(2)), [])
        XCTAssertEqual(s.dockStats(deviceID: "p", name: "PC", receivedAt: t0, now: t0).gaming, true)
    }

    func testStaleReadsOfflineAfter15Seconds() throws {
        let s = try XCTUnwrap(PCHubSnapshot.decode(d(Self.sample)))
        XCTAssertEqual(s.dockStats(deviceID: "p", name: "PC", receivedAt: t0, now: t0.addingTimeInterval(14)).link, .live)
        let old = s.dockStats(deviceID: "p", name: "PC", receivedAt: t0, now: t0.addingTimeInterval(16))
        XCTAssertEqual(old.link, .offline)
        let row = DockPCRows.build([old], now: t0.addingTimeInterval(16), settings: DockSettings())[0]
        XCTAssertEqual(row.status, "PC offline"); XCTAssertTrue(row.dimmed)
    }

    func testMalformedGameIsUnknownNotFalse() throws {
        for g in ["\"yes\"", "5", "[1]", "true"] {
            let s = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ts\":1700000000000,\"game\":" + g + "}")), g)
            XCTAssertNil(s.monitorSample().gaming, g)
            XCTAssertNil(s.dockStats(deviceID: "p", name: "PC", receivedAt: t0, now: t0).gaming, g)
        }
        let nul = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ts\":1700000000000,\"game\":null}")))
        XCTAssertEqual(nul.monitorSample().gaming, false)
        let absent = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ts\":1700000000000}")))
        XCTAssertNil(absent.monitorSample().gaming)
        let monitor = MonitorModel(options: MonitorOptions())
        monitor.options.autoSwitchOnGaming = true
        let bad = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ts\":1700000000000,\"game\":\"yes\"}")))
        XCTAssertEqual(monitor.ingestPC(bad.monitorSample(), now: t0), [])
    }

    func testStalenessIgnoresPCClockSkew() throws {
        for ts in ["1000000000000", "4000000000000"] {
            let s = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ts\":" + ts + ",\"cpu\":{\"load\":5}}")))
            XCTAssertEqual(s.dockStats(deviceID: "p", name: "PC", receivedAt: t0, now: t0.addingTimeInterval(5)).link, .live, ts)
            XCTAssertEqual(s.dockStats(deviceID: "p", name: "PC", receivedAt: t0, now: t0.addingTimeInterval(16)).link, .offline, ts)
        }
    }

    func testGarbageIsNil() {
        for g in ["", "not json", "[]", "42", "{}", "{\"hello\":1}", "{\"ok\":false}", "{\"ok\":true,\"data\":null}"] {
            XCTAssertNil(PCHubSnapshot.decode(d(g)), g)
        }
    }

    func testFeedConnectingLiveThenOffline() async throws {
        let snap = try XCTUnwrap(PCHubSnapshot.decode(d(Self.sample.replacingOccurrences(of: "1700000000000", with: "1700000100000"))))
        let box = ClockBox(Date(timeIntervalSince1970: 1_700_000_100))
        let feed = PCStatsFeed(provider: ClosurePCStatsProvider { snap }, deviceID: "p", name: "PC", clock: { box.now })
        XCTAssertEqual(feed.pcStats().first?.link, .connecting)
        let sample = await feed.refresh()
        XCTAssertEqual(sample?.gpuTemp, 33); XCTAssertEqual(feed.pcStats().first?.link, .live); XCTAssertFalse(feed.isOffline())
        box.now = Date(timeIntervalSince1970: 1_700_000_120)
        XCTAssertTrue(feed.isOffline()); XCTAssertEqual(feed.pcStats().first?.link, .offline)
    }

    func testFailedFetchReturnsNilAndKeepsLast() async {
        struct Boom: Error {}
        let feed = PCStatsFeed(provider: ClosurePCStatsProvider { throw Boom() })
        let s = await feed.refresh()
        XCTAssertNil(s); XCTAssertEqual(feed.pcStats().first?.link, .connecting)
    }

    func testNetworkConvertsBytesPerSecondToKbps() throws {
        let s = try XCTUnwrap(PCHubSnapshot.decode(d("{\"ts\":1700000000000,\"network\":{\"rxBps\":125000,\"txBps\":1000}}")))
        let m = s.monitorSample(); XCTAssertEqual(m.netDownKbps, 1000); XCTAssertEqual(m.netUpKbps, 8)
    }
}

private final class ClockBox: @unchecked Sendable {
    private let lock = NSLock(); private var _now: Date
    init(_ d: Date) { _now = d }
    var now: Date { get { lock.lock(); defer { lock.unlock() }; return _now } set { lock.lock(); _now = newValue; lock.unlock() } }
}
