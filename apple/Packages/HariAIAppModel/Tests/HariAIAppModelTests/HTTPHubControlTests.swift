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
    var fail = false
    private(set) var requests: [URLRequest] = []
    func stream(_ request: URLRequest) async throws -> HTTPLineStream { throw BrainError.unavailable("unused") }
    func data(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        requests.append(request)
        if fail { throw URLError(.cannotConnectToHost) }
        return (status, Data(body.utf8))
    }
}

private struct Creds: HubCredentials {
    var ok = true
    func endpoint(peerID: String) -> HubEndpoint? {
        ok ? HubEndpoint(base: URL(string: "http://pc.tail.ts.net:47822")!, token: "tok123") : nil
    }
}

final class HTTPHubControlTests: XCTestCase {
    func testStatsDecodeAndAuthHeader() async throws {
        let t = ScriptedTransport()
        t.body = #"{"cpuTempC":61.5,"gpuTempC":70,"cpuLoad":12,"ramUsed":40,"gameMode":true,"apps":["Steam","../evil","Spotify"]}"#
        let c = HTTPHubControl(transport: t, credentials: Creds())
        let s = try await c.stats(peerID: "p")
        XCTAssertEqual(s.cpuTempC, 61.5)
        XCTAssertTrue(s.gameMode)
        XCTAssertEqual(s.openableApps, ["Steam", "Spotify"], "path-like names are dropped")
        XCTAssertEqual(t.requests.first?.value(forHTTPHeaderField: "Authorization"), "Bearer tok123")
        XCTAssertEqual(t.requests.first?.url?.path, "/api/control/stats")
    }

    func testGameModeRoundTrip() async throws {
        let t = ScriptedTransport()
        t.body = #"{"gameMode":true}"#
        let c = HTTPHubControl(transport: t, credentials: Creds())
        let on = try await c.setGameMode(peerID: "p", on: true)
        XCTAssertTrue(on)
        XCTAssertEqual(t.requests.first?.httpMethod, "POST")
        XCTAssertEqual(String(data: t.requests.first?.httpBody ?? Data(), encoding: .utf8), #"{"on":true}"#)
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
        catch { XCTAssertEqual(error as? HubControlError, .refused("bad_name")) }
        XCTAssertTrue(t.requests.isEmpty)
    }

    private func assertThrows(_ c: HTTPHubControl, _ expected: HubControlError, line: UInt = #line) async {
        do { _ = try await c.stats(peerID: "p"); XCTFail("expected \(expected)", line: line) }
        catch { XCTAssertEqual(error as? HubControlError, expected, line: line) }
    }
}
