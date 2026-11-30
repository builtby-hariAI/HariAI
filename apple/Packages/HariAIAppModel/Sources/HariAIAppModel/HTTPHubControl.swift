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
/// Wire = the hub's real API (Swift HomeHub HubCore and Node win/services/brain/control agree):
///
///   GET  /api/control/targets               -> {"targets":[{"id":"hub","name":..,"kind":"hub","online":true,"apps":["Steam"]}]}
///   GET  /api/control/stats?target=hub      -> {"target":"hub","stats":{"schema":1,"cpu":{"load":12.5,"temp_c":61},"gpu":{"temp_c":70},"ram":{"used_gb":9.1,"total_gb":32}}}
///   GET  /api/control/game_mode?target=hub  -> {"target":"hub","active":false,"since":"..."}
///   POST /api/control/game_mode {"target":"hub","active":true} -> {"ok":true,"target":"hub","active":true}
///   POST /api/control/open_app  {"target":"hub","app":"Steam"} -> {"ok":true,"target":"hub","app":"Steam"}
///
/// The paired hub is always target "hub". Errors: 401 not_paired, 403 app_not_allowed or refused, 404 unknown_target or
/// not_found (an older hub without control maps to `HubControlFailure.unsupported`), 429 rate_limited, 501 unsupported,
/// 502 target_unreachable, 503 app_closed. `stats(peerID:)` makes three calls (stats, targets for the app list,
/// game_mode) so the card is complete.
public struct HTTPHubControl: HubControl {
    static let target = "hub"
    private let transport: HTTPTransport
    private let credentials: HubCredentials

    public init(transport: HTTPTransport = URLSessionTransport(), credentials: HubCredentials) {
        self.transport = transport; self.credentials = credentials
    }

    public func stats(peerID: String) async throws -> HubStats {
        let st = try await call(peerID, "GET", "stats?target=\(Self.target)", body: nil)
        let targets = try await call(peerID, "GET", "targets", body: nil)
        let gm = try await call(peerID, "GET", "game_mode?target=\(Self.target)", body: nil)
        let raw: [String: JSONValue]
        if case .object(let o)? = st["stats"] { raw = o } else { raw = [:] }
        func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n } else { return nil } }
        func obj(_ k: String) -> [String: JSONValue] { if case .object(let o)? = raw[k] { return o } else { return [:] } }
        let cpu = obj("cpu"), gpu = obj("gpu"), ram = obj("ram")
        var ramPercent = num(ram["used_percent"])
        if ramPercent == nil, let used = num(ram["used_gb"]), let total = num(ram["total_gb"]), total > 0 { ramPercent = used / total * 100 }
        var apps: [String] = []
        if case .array(let list)? = targets["targets"] {
            for t in list {
                guard case .object(let o) = t, o["id"]?.string == Self.target, case .array(let a)? = o["apps"] else { continue }
                apps = a.compactMap { $0.string }.filter { Self.validAppName($0) }
            }
        }
        var active: Bool?
        if case .bool(let b)? = gm["active"] { active = b }      // absent stays nil: unknown is not "off"
        return HubStats(cpuTempC: num(cpu["temp_c"]), gpuTempC: num(gpu["temp_c"]), cpuLoadPercent: num(cpu["load"]),
                        ramUsedPercent: ramPercent, gameMode: active, openableApps: apps)
    }

    /// `GET /api/caps` first: the `control` block says the hub can be controlled from a phone at all.
    public func capabilities(peerID: String) async throws -> HubCaps {
        let j = try await call(peerID, "GET", nil, body: nil, absolute: "api/caps")
        var gm: Bool?
        if case .bool(let b)? = j["game_mode"] { gm = b }
        return HubCaps(controlSupported: j["control"] != nil, gameMode: gm)
    }

    public func setGameMode(peerID: String, on: Bool) async throws -> Bool {
        let json = try await call(peerID, "POST", "game_mode", body: .object(["target": .string(Self.target), "active": .bool(on)]))
        if case .bool(let b)? = json["active"] { return b }
        throw HubControlFailure.refused("bad_response")
    }

    public func openApp(peerID: String, name: String) async throws {
        guard Self.validAppName(name) else { throw HubControlFailure.refused("bad_name") }
        _ = try await call(peerID, "POST", "open_app", body: .object(["target": .string(Self.target), "app": .string(name)]))
    }

    /// App names are short display names, never paths or commands.
    static func validAppName(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 60 && !s.contains("/") && !s.contains("\\") && !s.contains("\0")
    }

    private func call(_ peerID: String, _ method: String, _ path: String?, body: JSONValue?, absolute: String? = nil) async throws -> [String: JSONValue] {
        // No stored token is not the same as a rejected token: the phone paired for sync only.
        guard let ep = credentials.endpoint(peerID: peerID) else { throw HubControlFailure.noControlToken }
        guard let url = URL(string: absolute ?? "api/control/\(path ?? "")", relativeTo: ep.base)?.absoluteURL else { throw HubControlFailure.unreachable }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 8
        req.setValue("Bearer \(ep.token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try body.serialized()
        }
        let result: (status: Int, body: Data)
        do { result = try await transport.data(req) }
        catch is CancellationError { throw CancellationError() }                 // a cancelled refresh is not "unreachable"
        catch let e as URLError where e.code == .cancelled { throw CancellationError() }
        catch { throw HubControlFailure.unreachable }
        let parsed = (try? JSONValue.parse(result.body)).flatMap { v -> [String: JSONValue]? in if case .object(let o) = v { return o } else { return nil } } ?? [:]
        switch result.status {
        case 200..<300: return parsed
        case 401: throw HubControlFailure.notPaired
        case 403 where parsed["error"]?.string == "peer_mismatch": throw HubControlFailure.peerMismatch
        case 404, 405: throw HubControlFailure.unsupported
        case 501: throw HubControlFailure.unsupported
        case 503: throw HubControlFailure.refused(parsed["error"]?.string ?? "unavailable")
        default: throw HubControlFailure.refused(parsed["error"]?.string ?? "http_\(result.status)")
        }
    }
}
