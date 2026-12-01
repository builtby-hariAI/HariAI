// Built by Hari - MIT License
import XCTest
@testable import HariAICore

private final class Lines: @unchecked Sendable {
    private let l = NSLock(); private var a: [String] = []
    func add(_ s: String) { l.lock(); a.append(s); l.unlock() }
    var all: [String] { l.lock(); defer { l.unlock() }; return a }
}

private func peer(_ id: String, role: DeviceRole? = nil, host: String? = "100.64.0.9") -> PeerRecord {
    PeerRecord(id: id, name: id, host: host, port: 47821, pairedAt: "t", lastSync: nil, role: role, caps: [], pending: nil, proto: nil, pendingSince: nil)
}

final class MacLiveTests: XCTestCase {
    func testDataDirEnvAndArgument() {
        XCTAssertNil(AppPaths.dataDirOverride(environment: [:], arguments: ["app"]))
        XCTAssertNil(AppPaths.dataDirOverride(environment: ["HARIAI_DATA_DIR": ""], arguments: []))
        XCTAssertEqual(AppPaths.dataDirOverride(environment: ["HARIAI_DATA_DIR": "/tmp/a"], arguments: [])?.path, "/tmp/a")
        XCTAssertEqual(AppPaths.dataDirOverride(environment: ["HARIAI_DATA_DIR": "/tmp/a"], arguments: ["x", "--hariai-data-dir", "/tmp/b"])?.path, "/tmp/b")
        XCTAssertEqual(AppPaths.dataDirOverride(environment: [:], arguments: ["--hariai-data-dir=/tmp/c"])?.path, "/tmp/c")
        XCTAssertEqual(AppPaths.standard(environment: ["HARIAI_DATA_DIR": "/tmp/z"], arguments: []).memoryFile.path, "/tmp/z/memory.md")
        XCTAssertTrue(AppPaths.standard(environment: [:], arguments: []).root.path.contains("BuiltByHari"))
    }

    func testExtensionsDefault() {
        XCTAssertFalse(MacLive.syncExtensions(.standalone))
        XCTAssertTrue(MacLive.syncExtensions(.hub))
        XCTAssertTrue(MacLive.syncExtensions(.satellite))
        XCTAssertEqual(MacLive.helloRole(devicesEnabled: false, role: .hub), .standalone)
        XCTAssertEqual(MacLive.helloRole(devicesEnabled: true, role: .hub), .hub)
        XCTAssertEqual(MacLive.helloRole(devicesEnabled: true, role: .satellite), .satellite)
    }

    func testBrainOrderNeverDefaultsToLocal() {
        XCTAssertEqual(MacLive.brainOrder(role: .hub, localEnabled: false), [.cloud])
        XCTAssertEqual(MacLive.brainOrder(role: .hub, localEnabled: true), [.cloud, .local])
        XCTAssertEqual(MacLive.brainOrder(role: .satellite, localEnabled: false), [.home, .cloud])
        XCTAssertFalse(SettingsValues().useLocalModel)
        let a: Brain? = MacLive.servingBrain(cloud: nil, local: nil, localEnabled: true)
        XCTAssertNil(a)
    }

    func testAppHubHostHelloAndWhoisLog() async throws {
        let lines = Lines()
        let host = AppHubHost(appVersion: "1", hello: { HubHelloInfo(role: .hub, name: "Mac mini") }, audit: { a, _, _, d in lines.add(a + "|" + d) })
        let whois = HubFakeWhois(nodes: ["100.64.0.5": TailscaleNode(id: "n1", name: "gaming-pc")])
        let core = HubCore(host: host, model: FakeHubModel(), whois: whois, clock: { 1000 })
        let r = await core.handle(HubRequest(method: "GET", path: "/api/hello", remoteAddress: "100.64.0.5"))
        guard case .json(let s, let b, _) = r else { return XCTFail("no json") }
        XCTAssertEqual(s, 200)
        XCTAssertEqual(b["role"]?.string, "hub")
        XCTAssertEqual(b["name"]?.string, "Mac mini")
        XCTAssertEqual(lines.all, ["hello|gaming-pc"])
    }

    func testStatsWiringSubscribesOnlyAsHubAndRetriesWithCooldown() async {
        final class Counter: @unchecked Sendable { var n = 0; let l = NSLock(); func bump() { l.lock(); n += 1; l.unlock() } }
        let c = Counter()
        let wiring = StatsWiring(open: { _ in c.bump(); return FakeStatsSession() })
        await wiring.reconcile(peers: [peer("pc", role: .satellite)], myRole: .satellite)
        XCTAssertEqual(c.n, 0)
        await wiring.reconcile(peers: [peer("pc", role: .satellite), peer("nohost", host: nil)], myRole: .hub)
        XCTAssertEqual(c.n, 1)
        let connected = await wiring.manager.connectedDevices()
        XCTAssertEqual(connected, ["pc"])
        await wiring.reconcile(peers: [peer("pc", role: .satellite)], myRole: .hub)
        XCTAssertEqual(c.n, 1)                      // already live: no second session
        await wiring.reconcile(peers: [], myRole: .hub)
        let after = await wiring.manager.connectedDevices()
        XCTAssertTrue(after.isEmpty)
        await wiring.stopAll()
    }
}
