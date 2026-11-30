// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class RouterTests: XCTestCase {
    private func router(cloud: FakeBrain?, home: FakeBrain? = nil, local: FakeBrain?, mode: RouteMode = .auto) -> BrainRouter {
        var b: [RouteTarget: Brain] = [:]
        if let cloud { b[.cloud] = cloud }
        if let home { b[.home] = home }
        if let local { b[.local] = local }
        return BrainRouter(brains: b, mode: mode)
    }

    private func texts(_ events: [RouterEvent]) -> String {
        events.compactMap { if case .token(let t) = $0 { return t } else { return nil } }.joined()
    }

    func testPrefersCloudWhenHealthy() async throws {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.tokens(["from cloud"])])
        let local = FakeBrain(id: "l", outcomes: [.tokens(["from local"])])
        let events = try await collect(router(cloud: cloud, local: local).respond(BrainRequest(messages: [.user("hi")])))
        XCTAssertEqual(texts(events), "from cloud")
        XCTAssertEqual(events.first, RouterEvent.route(.cloud, brainID: "c"))
        XCTAssertEqual(events.last, RouterEvent.done)
        XCTAssertTrue(local.requests.isEmpty)
    }

    func testFailsOverOncePerMessageAndDropsPartialText() async throws {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.partialThenFail(["partial "], BrainError.http(500, "x"))])
        let local = FakeBrain(id: "l", outcomes: [.tokens(["local answer"])])
        let r = router(cloud: cloud, local: local)
        let events = try await collect(r.respond(BrainRequest(messages: [.user("hi")])))
        XCTAssertTrue(events.contains(.failover(from: .cloud, to: .local)))
        XCTAssertEqual(events.last, RouterEvent.done)
        // The UI clears its text at .failover, so only the part after it counts.
        let afterFailover = events.drop(while: { $0 != .failover(from: .cloud, to: .local) })
        XCTAssertEqual(texts(Array(afterFailover)), "local answer")
        let health = await r.health
        XCTAssertEqual(health[.cloud]?.up, false)
        // Next message goes straight to local without touching cloud.
        let cloudCalls = cloud.requests.count
        _ = try await collect(r.respond(BrainRequest(messages: [.user("again")])))
        XCTAssertEqual(cloud.requests.count, cloudCalls)
    }

    func testSecondFailureSurfacesTheError() async {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.fail(BrainError.timeout)])
        let local = FakeBrain(id: "l", outcomes: [.fail(BrainError.http(500, "down"))])
        let r = router(cloud: cloud, local: local)
        do { _ = try await collect(r.respond(BrainRequest(messages: [.user("hi")]))); XCTFail("expected error") }
        catch { XCTAssertEqual(error as? BrainError, .http(500, "down")) }
        XCTAssertEqual(cloud.requests.count, 1)
        XCTAssertEqual(local.requests.count, 1)
    }

    func testForcedModeNeverFailsOver() async {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.fail(BrainError.timeout)])
        let local = FakeBrain(id: "l", outcomes: [.tokens(["x"])])
        let r = router(cloud: cloud, local: local, mode: .alwaysCloud)
        do { _ = try await collect(r.respond(BrainRequest(messages: [.user("hi")]))); XCTFail("expected error") }
        catch { XCTAssertEqual(error as? BrainError, .timeout) }
        XCTAssertTrue(local.requests.isEmpty)
    }

    func testRecoveryNeedsTwoPassingProbes() async {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.fail(BrainError.timeout)])
        let local = FakeBrain(id: "l", outcomes: [.tokens(["x"])])
        let r = router(cloud: cloud, local: local)
        _ = try? await collect(r.respond(BrainRequest(messages: [.user("hi")])))
        var t = await r.currentTarget()
        XCTAssertEqual(t, .local)
        cloud.probeResult = true
        await r.runProbeRound()
        t = await r.currentTarget()
        XCTAssertEqual(t, .local, "one pass is not enough")
        await r.runProbeRound()
        t = await r.currentTarget()
        XCTAssertEqual(t, .cloud)
    }

    func testFailingProbeMarksDownAndResetsPasses() async {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.tokens(["x"])])
        let local = FakeBrain(id: "l", outcomes: [.tokens(["x"])])
        let r = router(cloud: cloud, local: local)
        cloud.probeResult = false
        await r.runProbeRound()
        var t = await r.currentTarget()
        XCTAssertEqual(t, .local)
        cloud.probeResult = true
        await r.runProbeRound()
        cloud.probeResult = false
        await r.runProbeRound()
        cloud.probeResult = true
        await r.runProbeRound()
        t = await r.currentTarget()
        XCTAssertEqual(t, .local, "the failed probe reset the pass count")
    }

    func testPhoneOrderPrefersHome() async throws {
        let home = FakeBrain(id: "h", kind: .home, outcomes: [.tokens(["from hub"])])
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.tokens(["from cloud"])])
        let r = BrainRouter(brains: [.home: home, .cloud: cloud], order: BrainRouter.phoneOrder)
        let events = try await collect(r.respond(BrainRequest(messages: [.user("hi")])))
        XCTAssertEqual(texts(events), "from hub")
    }

    func testNoBrainsGivesAClearError() async {
        let r = BrainRouter(brains: [:])
        do { _ = try await collect(r.respond(BrainRequest(messages: [.user("hi")]))); XCTFail("expected error") }
        catch { if case BrainError.unavailable = error {} else { XCTFail("wrong error \(error)") } }
    }

    func testEmptyReplyCountsAsFailure() async throws {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.tokens([])])
        let local = FakeBrain(id: "l", outcomes: [.tokens(["rescued"])])
        let events = try await collect(router(cloud: cloud, local: local).respond(BrainRequest(messages: [.user("hi")])))
        XCTAssertTrue(texts(events).hasSuffix("rescued"))
    }

    func testMonitoringProbesOnTheInjectedClock() async {
        let cloud = FakeBrain(id: "c", kind: .cloud, outcomes: [.tokens(["x"])])
        let r = router(cloud: cloud, local: nil)
        cloud.probeResult = false
        let ticks = Ticker()
        await r.startMonitoring(interval: 30, sleep: { _ in await ticks.tick() })
        await ticks.waitForTicks(2)
        await r.stopMonitoring()
        let h = await r.health[.cloud]
        XCTAssertEqual(h?.up, false)
    }
}

actor Ticker {
    private var count = 0
    func tick() async { count += 1; await Task.yield() }
    func waitForTicks(_ n: Int) async {
        var spins = 0
        while count < n && spins < 10_000 { await Task.yield(); spins += 1 }
    }
}
