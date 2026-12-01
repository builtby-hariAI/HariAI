// Built by Hari - MIT License
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Home Assistant client for the hub's Home page. Pure logic over the HTTPTransport seam: no UI, and it never
// touches a real server unless the app injects a URLSessionTransport.

public enum HomeMode: String, Sendable, Equatable { case heat, cool, auto, off }

public struct HomeThermostat: Sendable, Equatable {
    public var name: String
    public var mode: HomeMode
    public var currentF: Double?
    public var targetF: Double?
    public var humidityPct: Double?
    public var running: Bool
}

public struct HomeRoom: Sendable, Equatable {
    public var name: String
    public var tempF: Double?
    public var humidityPct: Double?
    public var source: String
    /// Seconds since 1970 of the latest sensor update (0 when unknown).
    public var updatedTs: Double
}

public struct HomeScene: Sendable, Equatable {
    public var id: String
    public var name: String
}

public enum HomeTempUnit: Sendable, Equatable {
    case fahrenheit, celsius
    public func toF(_ v: Double) -> Double { self == .celsius ? v * 9 / 5 + 32 : v }
    public func fromF(_ f: Double) -> Double { self == .celsius ? ((f - 32) * 5 / 9 * 2).rounded() / 2 : f }
    static func parse(_ s: String?) -> HomeTempUnit? {
        guard let s = s?.uppercased() else { return nil }
        if s.hasSuffix("C") { return .celsius }
        if s.hasSuffix("F") { return .fahrenheit }
        return nil
    }
}

public enum HomeError: Error, Equatable, CustomStringConvertible, Sendable {
    case unauthorized          // 401/403: the token is wrong or revoked
    case notFound              // 404: entity or service missing
    case timeout
    case offline
    case server(Int)
    case badResponse           // reachable, but the JSON was not what we expect
    case invalidValue          // NaN or infinity
    case confirmationRequired  // a scene was activated without a valid confirm step
    case noToken

    // Fixed strings only: nothing request-derived (URL, headers, token) is ever put in an error.
    public var description: String {
        switch self {
        case .unauthorized: return "Home Assistant refused the token"
        case .notFound: return "Home Assistant could not find that entity"
        case .timeout: return "Home Assistant did not answer in time"
        case .offline: return "Home Assistant is not reachable"
        case .server(let c): return "Home Assistant returned status \(c)"
        case .badResponse: return "Home Assistant sent an unexpected reply"
        case .invalidValue: return "That temperature is not a valid number"
        case .confirmationRequired: return "This scene needs a confirmation first"
        case .noToken: return "No Home Assistant token is set up"
        }
    }
}

/// Supplies the long-lived token (the app reads it from the Keychain). The client never stores or logs it.
public protocol TokenProvider: Sendable {
    func token() throws -> String
}

public struct StaticTokenProvider: TokenProvider {
    private let value: String
    public init(_ value: String) { self.value = value }
    public func token() throws -> String { value }
}

/// Proof that the user confirmed a scene (the UI asks for a second tap). Valid for one scene, for a short time.
public struct SceneConfirmation: Sendable, Equatable {
    public let sceneID: String
    public let issuedAt: Date
}

public final class HomeAssistantClient: @unchecked Sendable {
    public static let minTargetF = 60.0
    public static let maxTargetF = 85.0
    public static let confirmationLifetime: TimeInterval = 30

    private let baseURL: String
    private let tokens: TokenProvider
    private let transport: HTTPTransport
    private let climateEntity: String
    private let defaultUnit: HomeTempUnit
    private let roomSource: String
    private let timeout: TimeInterval
    private let now: @Sendable () -> Date

    public init(baseURL: URL, tokens: TokenProvider, transport: HTTPTransport,
                climateEntity: String = "climate.main_floor", defaultUnit: HomeTempUnit = .fahrenheit,
                roomSource: String = "switchbot", timeout: TimeInterval = 10,
                now: @escaping @Sendable () -> Date = { Date() }) {
        var b = baseURL.absoluteString
        while b.hasSuffix("/") { b.removeLast() }
        self.baseURL = b
        self.tokens = tokens; self.transport = transport
        self.climateEntity = climateEntity; self.defaultUnit = defaultUnit
        self.roomSource = roomSource; self.timeout = timeout; self.now = now
    }

    // MARK: Reads

    public func thermostat() async throws -> HomeThermostat {
        let obj = try await getJSON("/api/states/\(try Self.entityPath(climateEntity))")
        guard let o = obj as? [String: Any] else { throw HomeError.badResponse }
        let a = o["attributes"] as? [String: Any] ?? [:]
        let unit = HomeTempUnit.parse(a["temperature_unit"] as? String) ?? defaultUnit
        let state = (o["state"] as? String)?.lowercased() ?? "off"
        let mode: HomeMode
        switch state {
        case "heat": mode = .heat
        case "cool": mode = .cool
        case "heat_cool", "auto": mode = .auto
        default: mode = .off
        }
        let action = (a["hvac_action"] as? String)?.lowercased() ?? ""
        let running = ["heating", "cooling", "fan", "drying", "defrosting", "preheating"].contains(action)
        let name = (a["friendly_name"] as? String) ?? climateEntity
        return HomeThermostat(name: name, mode: mode,
                              currentF: Self.number(a["current_temperature"]).map(unit.toF),
                              targetF: Self.number(a["temperature"]).map(unit.toF),
                              humidityPct: Self.number(a["current_humidity"]),
                              running: running)
    }

    /// Temperature sensors become rooms; a humidity sensor with the same name prefix joins its room.
    public func rooms() async throws -> [HomeRoom] {
        let states = try await allStates()
        var temps: [String: (name: String, f: Double?, ts: Double)] = [:]
        var hums: [String: Double] = [:]
        for s in states {
            guard let id = s["entity_id"] as? String, id.hasPrefix("sensor.") else { continue }
            let a = s["attributes"] as? [String: Any] ?? [:]
            guard let value = Self.number(s["state"]) else { continue }   // "unavailable", "unknown", odd values
            let cls = (a["device_class"] as? String)?.lowercased()
            let key = Self.roomKey(id)
            if cls == "temperature" {
                let unit = HomeTempUnit.parse(a["unit_of_measurement"] as? String) ?? defaultUnit
                let friendly = (a["friendly_name"] as? String) ?? key
                temps[key] = (Self.stripSuffix(friendly), unit.toF(value), Self.timestamp(s["last_updated"]))
            } else if cls == "humidity" {
                hums[key] = value
            }
        }
        return temps.keys.sorted().map { k in
            let t = temps[k]!
            return HomeRoom(name: t.name, tempF: t.f, humidityPct: hums[k], source: roomSource, updatedTs: t.ts)
        }
    }

    public func scenes() async throws -> [HomeScene] {
        try await allStates().compactMap { s in
            guard let id = s["entity_id"] as? String, id.hasPrefix("scene.") else { return nil }
            let a = s["attributes"] as? [String: Any] ?? [:]
            let fallback = id.dropFirst("scene.".count).replacingOccurrences(of: "_", with: " ").capitalized
            return HomeScene(id: id, name: (a["friendly_name"] as? String) ?? fallback)
        }
    }

    // MARK: Writes

    /// Clamps to 60-85 F before sending. Returns the value that was sent (in F).
    @discardableResult
    public func setTarget(_ f: Double) async throws -> Double {
        guard f.isFinite else { throw HomeError.invalidValue }
        let clamped = min(max(f, Self.minTargetF), Self.maxTargetF)
        let sent = defaultUnit.fromF(clamped)
        _ = try await post("/api/services/climate/set_temperature",
                           ["entity_id": climateEntity, "temperature": sent])
        return clamped
    }

    /// First tap: the caller gets a token. Second tap passes it to `activateScene`.
    public func confirmation(forScene id: String) -> SceneConfirmation {
        SceneConfirmation(sceneID: id, issuedAt: now())
    }

    public func activateScene(_ id: String, confirm: SceneConfirmation) async throws {
        guard confirm.sceneID == id, id.hasPrefix("scene."),
              now().timeIntervalSince(confirm.issuedAt) <= Self.confirmationLifetime,
              now().timeIntervalSince(confirm.issuedAt) >= 0 else { throw HomeError.confirmationRequired }
        _ = try await post("/api/services/scene/turn_on", ["entity_id": id])
    }

    // MARK: Plumbing

    private func allStates() async throws -> [[String: Any]] {
        guard let arr = try await getJSON("/api/states") as? [Any] else { throw HomeError.badResponse }
        return arr.compactMap { $0 as? [String: Any] }
    }

    private func getJSON(_ path: String) async throws -> Any {
        let data = try await send(method: "GET", path: path, body: nil)
        guard let obj = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else { throw HomeError.badResponse }
        return obj
    }

    private func post(_ path: String, _ body: [String: Any]) async throws -> Data {
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { throw HomeError.invalidValue }
        return try await send(method: "POST", path: path, body: data)
    }

    private func send(method: String, path: String, body: Data?) async throws -> Data {
        let token: String
        do { token = try tokens.token() } catch { throw HomeError.noToken }
        guard !token.isEmpty, let url = URL(string: baseURL + path) else { throw HomeError.noToken }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body { req.httpBody = body; req.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let result: (status: Int, body: Data)
        do { result = try await transport.data(req) }
        catch let e as URLError { throw e.code == .timedOut ? HomeError.timeout : HomeError.offline }
        catch is CancellationError { throw CancellationError() }
        catch { throw HomeError.offline }
        switch result.status {
        case 200..<300: return result.body
        case 401, 403: throw HomeError.unauthorized
        case 404: throw HomeError.notFound
        default: throw HomeError.server(result.status)
        }
    }

    private static func entityPath(_ id: String) throws -> String {
        let ok = !id.isEmpty && id.unicodeScalars.allSatisfy { ($0.value >= 97 && $0.value <= 122) || ($0.value >= 48 && $0.value <= 57) || $0 == "_" || $0 == "." }
        guard ok else { throw HomeError.notFound }
        return id
    }

    static func number(_ v: Any?) -> Double? {
        if let d = v as? Double { return d.isFinite ? d : nil }
        if let i = v as? Int { return Double(i) }
        if let s = v as? String, let d = Double(s.trimmingCharacters(in: .whitespaces)), d.isFinite { return d }
        return nil
    }

    private static func roomKey(_ id: String) -> String {
        var k = String(id.dropFirst("sensor.".count))
        for suffix in ["_temperature", "_humidity"] where k.hasSuffix(suffix) { k.removeLast(suffix.count) }
        return k
    }

    private static func stripSuffix(_ s: String) -> String {
        for suffix in [" Temperature", " temperature"] where s.hasSuffix(suffix) { return String(s.dropLast(suffix.count)) }
        return s
    }

    private static func timestamp(_ v: Any?) -> Double {
        guard let s = v as? String else { return 0 }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d.timeIntervalSince1970 }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)?.timeIntervalSince1970 ?? 0
    }
}
