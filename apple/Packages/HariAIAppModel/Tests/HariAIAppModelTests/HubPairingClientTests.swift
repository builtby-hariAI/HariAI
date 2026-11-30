// Built by Hari - MIT License
import XCTest
import HariAICore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HariAIAppModel

/// Runs requests straight into a real `HubCore` (no sockets), so the phone client is tested against the hub's own rules.
private final class InProcessHub: HTTPTransport, @unchecked Sendable {
    let core: HubCore
    init(core: HubCore) { self.core = core }
    func stream(_ request: URLRequest) async throws -> HTTPLineStream { throw BrainError.unavailable("unused") }
    func data(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        var query: [String: String] = [:]
        if let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems { for i in items { query[i.name] = i.value ?? "" } }
        let h = HubRequest(method: request.httpMethod ?? "GET", path: request.url!.path, query: query,
                           headers: (request.allHTTPHeaderFields ?? [:]).merging(["host": "127.0.0.1"]) { a, _ in a },
                           body: request.httpBody ?? Data(), remoteAddress: "127.0.0.1")
        switch await core.handle(h) {
        case .json(let status, let body, _): return (status, (try? body.serialized()) ?? Data())
        default: return (500, Data())
        }
    }
}

private struct PhoneTestHost: HubHost {
    var appVersion: String { "0.1.0" }
    func isAppOpen() async -> Bool { true }
    func isGameMode() async -> Bool { false }
    func controlTargets() async -> [HubTarget] { [HubTarget(id: "hub", name: "Mac mini", kind: "hub", online: true, apps: ["hariai"])] }
    func stats(target: String) async throws -> JSONValue { .object(["schema": .number(1), "cpu": .object(["load": .number(12)])]) }
    func gameModeState(target: String) async throws -> HubGameModeState { HubGameModeState(active: false) }
}

private struct NoModel: HubModel {
    var name: String? { nil }
    func stream(messages: [ChatMessage], deviceID: String) -> AsyncThrowingStream<String, Error> { AsyncThrowingStream { $0.finish() } }
}

private final class Shown: @unchecked Sendable { var digits: String?; var hubDigits: String? }

private struct TestPrompt: HubPairPrompt {
    let shown: Shown
    let hubShows: @Sendable () -> String?
    func show(digits: String) async { shown.digits = digits }
    func askDigits() async -> String? { hubShows() }
}

final class HubPairingClientTests: XCTestCase {
    private let base = URL(string: "http://mac.tail.ts.net:47822")!

    func testPairWithRealHubThenControlWithTheDerivedToken() async throws {
        let core = HubCore(host: PhoneTestHost(), model: NoModel(), clock: { 5000 })
        final class Box: @unchecked Sendable { var digits: String? }
        let hubSaw = Box()
        await core.openPairing(onCode: { hubSaw.digits = $0 }, approve: { _ in hubSaw.digits })   // the hub person types what the phone shows
        let transport = InProcessHub(core: core)
        let shown = Shown()
        let source = HubPairingTokenSource(client: HubPairingClient(transport: transport),
                                           prompt: TestPrompt(shown: shown, hubShows: { hubSaw.digits }), deviceName: "iPhone")
        let hubPeer = peer(id: "p", name: "Mac mini")
        let ep = try await XCTUnwrapAsync(await source.endpoint(afterPairingWith: hubPeer, host: "mac.tail.ts.net"))
        XCTAssertEqual(shown.digits, hubSaw.digits, "both screens show the same digits")
        XCTAssertFalse(ep.token.isEmpty)

        // The stored token works against the hub: caps first, then stats.
        struct C: HubCredentials { let ep: HubEndpoint; func endpoint(peerID: String) -> HubEndpoint? { ep } }
        let control = HTTPHubControl(transport: transport, credentials: C(ep: ep))
        let caps = try await control.capabilities(peerID: "p")
        XCTAssertTrue(caps.controlSupported)
        let stats = try await control.stats(peerID: "p")
        XCTAssertEqual(stats.cpuLoadPercent, 12)
        XCTAssertEqual(stats.gameMode, false)
        XCTAssertEqual(stats.openableApps, ["hariai"])
    }

    func testWrongDigitsAreRefusedAndNoTokenIsReturned() async throws {
        let core = HubCore(host: PhoneTestHost(), model: NoModel(), clock: { 5000 })
        await core.openPairing(onCode: { _ in }, approve: { $0 })
        let transport = InProcessHub(core: core)
        let client = HubPairingClient(transport: transport)
        let session = try await client.begin(base: base)
        do { _ = try await session.finish(typed: "000000" == session.digits ? "111111" : "000000", deviceName: "iPhone"); XCTFail("accepted") }
        catch { XCTAssertEqual(error as? HubPairingError, .wrongDigits) }
    }

    func testClosedWindowAndUnreachable() async {
        let core = HubCore(host: PhoneTestHost(), model: NoModel(), clock: { 5000 })     // pairing never opened
        do { _ = try await HubPairingClient(transport: InProcessHub(core: core)).begin(base: base); XCTFail() }
        catch { XCTAssertEqual(error as? HubPairingError, .closed) }
        struct Down: HTTPTransport {
            func stream(_ request: URLRequest) async throws -> HTTPLineStream { throw URLError(.cannotConnectToHost) }
            func data(_ request: URLRequest) async throws -> (status: Int, body: Data) { throw URLError(.cannotConnectToHost) }
        }
        do { _ = try await HubPairingClient(transport: Down()).begin(base: base); XCTFail() }
        catch { XCTAssertEqual(error as? HubPairingError, .unreachable) }
    }
}

func XCTUnwrapAsync<T>(_ v: @autoclosure () async throws -> T?, file: StaticString = #filePath, line: UInt = #line) async throws -> T {
    guard let x = try await v() else { XCTFail("nil", file: file, line: line); throw CancellationError() }
    return x
}
