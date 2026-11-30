// Built by Hari - MIT License
import Foundation
import HariAICore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Where to reach a paired hub's control API and the bearer token that proves this phone is paired.
public struct HubEndpoint: Equatable, Sendable {
    public var base: URL
    public var token: String
    public init(base: URL, token: String) { self.base = base; self.token = token }
}

public protocol HubCredentials: Sendable {
    func endpoint(peerID: String) -> HubEndpoint?
}

/// Hub control over HTTP, the same bearer-token scheme as the home-brain HTTP transport (spec/home-brain.md).
///
///   GET  /api/control/stats      -> {"cpuTempC":61,"gpuTempC":70,"cpuLoad":12,"ramUsed":40,"gameMode":false,"apps":["Steam"]}
///   POST /api/control/game-mode  {"on":true}      -> {"gameMode":true}
///   POST /api/control/open-app   {"name":"Steam"} -> {"ok":true}
///
/// SPEC ADDITION: these three endpoints are not in the spec yet. A hub that lacks them answers 404, which maps to
/// `HubControlError.unsupported`, so the screen says "needs a newer HariAI" instead of failing.
public struct HTTPHubControl: HubControl {
    private let transport: HTTPTransport
    private let credentials: HubCredentials

    public init(transport: HTTPTransport = URLSessionTransport(), credentials: HubCredentials) {
        self.transport = transport; self.credentials = credentials
    }

    public func stats(peerID: String) async throws -> HubStats {
        let json = try await call(peerID, "GET", "stats", body: nil)
        func num(_ k: String) -> Double? { if case .number(let n)? = json[k] { return n } else { return nil } }
        var apps: [String] = []
        if case .array(let a)? = json["apps"] { apps = a.compactMap { $0.string }.filter { Self.validAppName($0) } }
        var gm = false
        if case .bool(let b)? = json["gameMode"] { gm = b }
        return HubStats(cpuTempC: num("cpuTempC"), gpuTempC: num("gpuTempC"), cpuLoadPercent: num("cpuLoad"),
                        ramUsedPercent: num("ramUsed"), gameMode: gm, openableApps: apps)
    }

    public func setGameMode(peerID: String, on: Bool) async throws -> Bool {
        let json = try await call(peerID, "POST", "game-mode", body: .object(["on": .bool(on)]))
        if case .bool(let b)? = json["gameMode"] { return b }
        throw HubControlError.refused("bad_response")
    }

    public func openApp(peerID: String, name: String) async throws {
        guard Self.validAppName(name) else { throw HubControlError.refused("bad_name") }
        _ = try await call(peerID, "POST", "open-app", body: .object(["name": .string(name)]))
    }

    /// App names are short display names, never paths or commands.
    static func validAppName(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 60 && !s.contains("/") && !s.contains("\\") && !s.contains("\0")
    }

    private func call(_ peerID: String, _ method: String, _ path: String, body: JSONValue?) async throws -> [String: JSONValue] {
        guard let ep = credentials.endpoint(peerID: peerID) else { throw HubControlError.notPaired }
        var req = URLRequest(url: ep.base.appendingPathComponent("api/control/\(path)"))
        req.httpMethod = method
        req.timeoutInterval = 8
        req.setValue("Bearer \(ep.token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try body.serialized()
        }
        let result: (status: Int, body: Data)
        do { result = try await transport.data(req) } catch { throw HubControlError.unreachable }
        let parsed = (try? JSONValue.parse(result.body)).flatMap { v -> [String: JSONValue]? in if case .object(let o) = v { return o } else { return nil } } ?? [:]
        switch result.status {
        case 200..<300: return parsed
        case 401: throw HubControlError.notPaired
        case 404, 405: throw HubControlError.unsupported
        case 503: throw HubControlError.refused(parsed["error"]?.string ?? "unavailable")
        default: throw HubControlError.refused(parsed["error"]?.string ?? "http_\(result.status)")
        }
    }
}
