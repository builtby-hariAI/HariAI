// Built by Hari - MIT License
import XCTest
import HariAICore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HariAIAppModel

private final class ScriptedTransport: HTTPTransport, @unchecked Sendable {
    var status = 200
    var body = "{}"
    var bodies: [String: String] = [:]
    var fail = false
    private(set) var requests: [URLRequest] = []
    func stream(_ request: URLRequest) async throws -> HTTPLineStream { throw BrainError.unavailable("unused") }
    func data(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        requests.append(request)
        if fail { throw URLError(.cannotConnectToHost) }
        let b = request.url.flatMap { bodies[$0.path] } ?? body
        return (status, Data(b.utf8))
    }
}

private struct Creds: HubCredentials {
    var ok = true
    func endpoint(peerID: String) -> HubEndpoint? {
        ok ? HubEndpoint(base: URL(string: "http://pc.tail.ts.net:47822")!, token: "tok123") : nil
    }
}

final class HTTPHubControlTests: XCTestCase {
    func testStatsUsesTheHubRoutesAndShapes() async throws {
        let t = ScriptedTransport()
        t.bodies["/api/control/stats"] = #"{"target":"hub","stats":{"schema":1,"cpu":{"load":12.5,"temp_c":61.5},"gpu":{"temp_c":70},"ram":{"used_gb":8,"total_gb":32}}}"#
        t.bodies["/api/control/targets"] = #"{"targets":[{"id":"hub","name":"PC","kind":"hub","online":true,"apps":["Steam","../evil","Spotify"]},{"id":"x","name":"X","kind":"pc","online":true,"apps":["Other"]}]}"#
        t.bodies["/api/control/game_mode"] = #"{"target":"hub","active":true,"since":"2026-11-30T19:00:00Z"}"#
        let c = HTTPHubControl(transport: t, credentials: Creds())
        let s = try await c.stats(peerID: "p")
        XCTAssertEqual(s.cpuTempC, 61.5)
        XCTAssertEqual(s.gpuTempC, 70)
        XCTAssertEqual(s.cpuLoadPercent, 12.5)
        XCTAssertEqual(s.ramUsedPercent, 25)
        XCTAssertTrue(s.gameMode)
        XCTAssertEqual(s.openableApps, ["Steam", "Spotify"], "path-like names are dropped; only the hub's own apps")
        XCTAssertEqual(t.requests.map { $0.url?.path }, ["/api/control/stats", "/api/control/targets", "/api/control/game_mode"])
        XCTAssertEqual(t.requests.first?.url?.query, "target=hub")
        XCTAssertEqual(t.requests.first?.value(forHTTPHeaderField: "Authorization"), "Bearer tok123")
    }

    func testGameModeRoundTrip() async throws {
        let t = ScriptedTransport()
        t.body = #"{"ok":true,"target":"hub","active":true}"#
        let c = HTTPHubControl(transport: t, credentials: Creds())
        let on = try await c.setGameMode(peerID: "p", on: true)
        XCTAssertTrue(on)
        XCTAssertEqual(t.requests.first?.httpMethod, "POST")
        XCTAssertEqual(t.requests.first?.url?.path, "/api/control/game_mode")
        let sent = try JSONValue.parse(t.requests.first?.httpBody ?? Data())
        XCTAssertEqual(sent["active"]?.bool, true)
        XCTAssertEqual(sent["target"]?.string, "hub")
    }

    func testOpenAppBody() async throws {
        let t = ScriptedTransport()
        t.body = #"{"ok":true,"target":"hub","app":"Steam"}"#
        let c = HTTPHubControl(transport: t, credentials: Creds())
        try await c.openApp(peerID: "p", name: "Steam")
        XCTAssertEqual(t.requests.first?.url?.path, "/api/control/open_app")
        let sent = try JSONValue.parse(t.requests.first?.httpBody ?? Data())
        XCTAssertEqual(sent["app"]?.string, "Steam")
        XCTAssertEqual(sent["target"]?.string, "hub")
    }

    func testHubErrorsMap() async {
        let t = ScriptedTransport()
        let c = HTTPHubControl(transport: t, credentials: Creds())
        t.status = 403; t.body = #"{"error":"app_not_allowed"}"#
        do { try await c.openApp(peerID: "p", name: "Steam"); XCTFail() }
        catch { XCTAssertEqual(error as? HubControlFailure, .refused("app_not_allowed")) }
        t.status = 501
        await assertThrows(c, .unsupported)
    }

    func testErrorMapping() async {
        let t = ScriptedTransport()
        let c = HTTPHubControl(transport: t, credentials: Creds())
        t.status = 404
        await assertThrows(c, .unsupported)
        t.status = 401
        await assertThrows(c, .notPaired)
        t.status = 503; t.body = #"{"error":"game_mode"}"#
        await assertThrows(c, .refused("game_mode"))
        t.fail = true
        await assertThrows(c, .unreachable)
        let none = HTTPHubControl(transport: ScriptedTransport(), credentials: Creds(ok: false))
        await assertThrows(none, .notPaired)
    }

    func testOpenAppRejectsPaths() async {
        let t = ScriptedTransport()
        let c = HTTPHubControl(transport: t, credentials: Creds())
        do { try await c.openApp(peerID: "p", name: "C:\\Windows\\cmd.exe"); XCTFail("should refuse") }
        catch { XCTAssertEqual(error as? HubControlFailure, .refused("bad_name")) }
        XCTAssertTrue(t.requests.isEmpty)
    }

    private func assertThrows(_ c: HTTPHubControl, _ expected: HubControlFailure, line: UInt = #line) async {
        do { _ = try await c.stats(peerID: "p"); XCTFail("expected \(expected)", line: line) }
        catch { XCTAssertEqual(error as? HubControlFailure, expected, line: line) }
    }
}
