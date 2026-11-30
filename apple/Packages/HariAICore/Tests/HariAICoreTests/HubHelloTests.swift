// Built by Hari - MIT License
import XCTest
@testable import HariAICore

private struct HelloHost: HubHost {
    var appVersion: String { "9.9.9" }
    var info: HubHelloInfo
    func isAppOpen() async -> Bool { true }
    func isGameMode() async -> Bool { false }
    func helloInfo() async -> HubHelloInfo { info }
}

final class HubHelloTests: XCTestCase {
    private func vector() throws -> JSONValue { try VectorFiles.load("hub-hello.json") }

    private func core(lan: Bool = false, info: HubHelloInfo = HubHelloInfo(role: .hub, name: "Studio"), now: @escaping @Sendable () -> Int = { 1000 }) -> HubCore {
        var cfg = HubConfig(); cfg.lanMode = lan
        return HubCore(host: HelloHost(info: info), model: FakeHubModel(), config: cfg, clock: now)
    }
    private func get(_ c: HubCore, from addr: String, method: String = "GET") async -> HubResponse {
        await c.handle(HubRequest(method: method, path: "/api/hello", remoteAddress: addr))
    }
    private func body(_ r: HubResponse) -> (Int, JSONValue)? { if case .json(let s, let b, _) = r { return (s, b) }; return nil }

    func testVectorReplies() throws {
        let v = try vector()
        let fallback = v["fallbackName"]?.string ?? ""
        for c in v["replies"]?.array ?? [] {
            let i = c["input"]!
            let info = HubHelloInfo(role: HubHelloInfo.Role(rawValue: i["role"]?.string ?? "") ?? .standalone, name: i["name"]?.string ?? "")
            XCTAssertEqual(HubHello.reply(info, pairingOpen: i["pairing"]?.bool ?? false, fallbackName: fallback), c["reply"], c["name"]?.string ?? "")
        }
        XCTAssertEqual(v["rateLimit"]?["max"]?.number, Double(HubHello.perMinute))
    }

    func testVectorAddresses() throws {
        for a in try vector()["addresses"]?.array ?? [] {
            XCTAssertEqual(HubHostPolicy.isAllowed(a["addr"]?.string ?? "", lanFallback: a["lanFallback"]?.bool ?? false), a["ok"]?.bool, a["addr"]?.string ?? "")
        }
    }

    func testTailnetPeerGetsExactReplyWithoutPairing() async throws {
        let r = await get(core(), from: "100.100.1.2")
        let (status, json) = try XCTUnwrap(body(r))
        XCTAssertEqual(status, 200)
        XCTAssertEqual(json, .object(["app": .string("HariAI"), "role": .string("hub"), "name": .string("Studio"),
                                      "protocol": .array([.number(1), .number(2)]), "pairing": .string("closed")]))
    }

    func testPairingOpenIsReported() async throws {
        let c = core()
        await c.openPairing(onCode: { _ in }, approve: { _ in nil })
        let r = await get(c, from: "100.100.1.2")
        let (_, json) = try XCTUnwrap(body(r))
        XCTAssertEqual(json["pairing"]?.string, "open")
    }

    func testLANOnlyWithLanMode() async {
        let lanOff = await get(core(), from: "192.168.1.9"), pub = await get(core(lan: true), from: "8.8.8.8"), loop = await get(core(), from: "127.0.0.1")
        if case .drop = lanOff {} else { XCTFail("LAN peer must be dropped without LAN mode") }
        let lanOK = await get(core(lan: true), from: "192.168.1.9")
        XCTAssertEqual(body(lanOK)?.0, 200)
        if case .drop = pub {} else { XCTFail("public address must be dropped") }
        if case .drop = loop {} else { XCTFail("loopback is not the tailnet") }
    }

    func testRateLimitTenPerMinutePerPeer() async {
        let c = core()
        for _ in 0..<HubHello.perMinute { let r = await get(c, from: "100.100.1.2"); XCTAssertEqual(body(r)?.0, 200) }
        let over = await get(c, from: "100.100.1.2"), other = await get(c, from: "100.100.1.3")
        XCTAssertEqual(body(over)?.0, 429)
        XCTAssertEqual(body(other)?.0, 200)
    }

    func testOtherRoutesAreUnchanged() async {
        let r = await core().handle(HubRequest(method: "GET", path: "/api/status", remoteAddress: "100.100.1.2"))
        XCTAssertEqual(body(r)?.0, 401)
    }
}
