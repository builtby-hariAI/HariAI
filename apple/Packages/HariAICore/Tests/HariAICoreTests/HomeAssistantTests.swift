// Built by Hari - MIT License
import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HariAICore

// Recorded-style fixtures with invented names and values.
private enum HAFixture {
    static let climateF = #"{"entity_id":"climate.main_floor","state":"heat","attributes":{"friendly_name":"Main Floor","current_temperature":68.5,"temperature":70,"current_humidity":41,"hvac_action":"heating","temperature_unit":"°F"}}"#
    static let climateC = #"{"entity_id":"climate.main_floor","state":"heat_cool","attributes":{"friendly_name":"Main Floor","current_temperature":20,"temperature":"22","current_humidity":"45","hvac_action":"idle","temperature_unit":"°C"}}"#
    static let states = #"""
    [
     {"entity_id":"sensor.den_temperature","state":"71.2","attributes":{"friendly_name":"Den Temperature","device_class":"temperature","unit_of_measurement":"°F"},"last_updated":"2026-01-05T10:00:00.250000+00:00"},
     {"entity_id":"sensor.den_humidity","state":"38","attributes":{"friendly_name":"Den Humidity","device_class":"humidity","unit_of_measurement":"%"},"last_updated":"2026-01-05T10:00:00+00:00"},
     {"entity_id":"sensor.loft_temperature","state":"20","attributes":{"friendly_name":"Loft Temperature","device_class":"temperature","unit_of_measurement":"°C"},"last_updated":"2026-01-05T10:01:00+00:00"},
     {"entity_id":"sensor.attic_temperature","state":"unavailable","attributes":{"friendly_name":"Attic Temperature","device_class":"temperature"}},
     {"entity_id":"scene.movie_night","state":"scening","attributes":{"friendly_name":"Movie Night"}},
     {"entity_id":"scene.good_morning","state":"scening","attributes":{}},
     {"entity_id":"light.hall","state":"on","attributes":{}},
     "junk", 7
    ]
    """#
}

final class HAFixtureTransport: HTTPTransport, @unchecked Sendable {
    var status = 200
    var body = "{}"
    var error: Error?
    private let lock = NSLock()
    private(set) var requests: [URLRequest] = []
    init(status: Int = 200, body: String = "{}", error: Error? = nil) { self.status = status; self.body = body; self.error = error }
    func stream(_ request: URLRequest) async throws -> HTTPLineStream { throw URLError(.unsupportedURL) }
    func data(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        lock.lock(); requests.append(request); lock.unlock()
        if let error { throw error }
        return (status, Data(body.utf8))
    }
    var last: URLRequest? { lock.lock(); defer { lock.unlock() }; return requests.last }
}

final class HomeAssistantTests: XCTestCase {
    static let secret = "tok-SECRET-123"
    private func client(_ t: HAFixtureTransport, unit: HomeTempUnit = .fahrenheit, now: @escaping @Sendable () -> Date = { Date() }) -> HomeAssistantClient {
        HomeAssistantClient(baseURL: URL(string: "http://ha.test:8123/")!, tokens: StaticTokenProvider(Self.secret), transport: t, defaultUnit: unit, now: now)
    }

    func testThermostatFahrenheit() async throws {
        let t = HAFixtureTransport(body: HAFixture.climateF)
        let th = try await client(t).thermostat()
        XCTAssertEqual(th, HomeThermostat(name: "Main Floor", mode: .heat, currentF: 68.5, targetF: 70, humidityPct: 41, running: true))
        XCTAssertEqual(t.last?.url?.absoluteString, "http://ha.test:8123/api/states/climate.main_floor")
        XCTAssertEqual(t.last?.httpMethod, "GET")
        XCTAssertEqual(t.last?.value(forHTTPHeaderField: "Authorization"), "Bearer \(Self.secret)")
    }

    func testThermostatCelsiusConvertsAndIdleIsNotRunning() async throws {
        let th = try await client(HAFixtureTransport(body: HAFixture.climateC)).thermostat()
        XCTAssertEqual(th.mode, .auto)
        XCTAssertEqual(th.currentF ?? 0, 68, accuracy: 0.001)
        XCTAssertEqual(th.targetF ?? 0, 71.6, accuracy: 0.001)
        XCTAssertEqual(th.humidityPct, 45)
        XCTAssertFalse(th.running)
    }

    func testRoomsFromSensors() async throws {
        let rooms = try await client(HAFixtureTransport(body: HAFixture.states)).rooms()
        XCTAssertEqual(rooms.map(\.name), ["Den", "Loft"])   // unavailable attic skipped
        XCTAssertEqual(rooms[0].tempF ?? 0, 71.2, accuracy: 0.001)
        XCTAssertEqual(rooms[0].humidityPct, 38)
        XCTAssertEqual(rooms[0].source, "switchbot")
        XCTAssertEqual(rooms[0].updatedTs, 1767607200.25, accuracy: 0.001)
        XCTAssertEqual(rooms[1].tempF ?? 0, 68, accuracy: 0.001)
        XCTAssertNil(rooms[1].humidityPct)
    }

    func testScenesFilteredToSceneDomain() async throws {
        let t = HAFixtureTransport(body: HAFixture.states)
        let scenes = try await client(t).scenes()
        XCTAssertEqual(scenes, [HomeScene(id: "scene.movie_night", name: "Movie Night"), HomeScene(id: "scene.good_morning", name: "Good Morning")])
        XCTAssertEqual(t.last?.url?.path, "/api/states")
    }

    func testSetTargetClamps() async throws {
        let t = HAFixtureTransport(body: "[]")
        let c = client(t)
        let low = try await c.setTarget(59)
        XCTAssertEqual(low, 60)
        var sent = try JSONSerialization.jsonObject(with: t.last!.httpBody!) as! [String: Any]
        XCTAssertEqual(sent["temperature"] as? Double, 60)
        XCTAssertEqual(sent["entity_id"] as? String, "climate.main_floor")
        XCTAssertEqual(t.last?.httpMethod, "POST")
        XCTAssertEqual(t.last?.url?.path, "/api/services/climate/set_temperature")
        let high = try await c.setTarget(90)
        XCTAssertEqual(high, 85)
        sent = try JSONSerialization.jsonObject(with: t.last!.httpBody!) as! [String: Any]
        XCTAssertEqual(sent["temperature"] as? Double, 85)
        let mid = try await c.setTarget(71.5)
        XCTAssertEqual(mid, 71.5)
    }

    func testSetTargetSendsCelsiusWhenConfigured() async throws {
        let t = HAFixtureTransport(body: "[]")
        _ = try await client(t, unit: .celsius).setTarget(72)
        let sent = try JSONSerialization.jsonObject(with: t.last!.httpBody!) as! [String: Any]
        XCTAssertEqual(sent["temperature"] as? Double, 22)   // 22.2 rounded to the nearest half degree
    }

    func testSetTargetRefusesNonFinite() async {
        let t = HAFixtureTransport(body: "[]")
        for v in [Double.nan, .infinity, -.infinity] {
            do { _ = try await client(t).setTarget(v); XCTFail("should refuse") }
            catch { XCTAssertEqual(error as? HomeError, .invalidValue) }
        }
        XCTAssertTrue(t.requests.isEmpty)
    }

    func testActivateSceneNeedsConfirmation() async throws {
        let t = HAFixtureTransport(body: "[]")
        let clock = Box(Date(timeIntervalSince1970: 1000))
        let c = client(t, now: { clock.value })
        let ok = c.confirmation(forScene: "scene.movie_night")
        // wrong scene
        do { try await c.activateScene("scene.good_morning", confirm: ok); XCTFail() }
        catch { XCTAssertEqual(error as? HomeError, .confirmationRequired) }
        // expired
        clock.value = Date(timeIntervalSince1970: 1100)
        do { try await c.activateScene("scene.movie_night", confirm: ok); XCTFail() }
        catch { XCTAssertEqual(error as? HomeError, .confirmationRequired) }
        XCTAssertTrue(t.requests.isEmpty)
        // valid
        clock.value = Date(timeIntervalSince1970: 1010)
        try await c.activateScene("scene.movie_night", confirm: ok)
        XCTAssertEqual(t.last?.url?.path, "/api/services/scene/turn_on")
        let sent = try JSONSerialization.jsonObject(with: t.last!.httpBody!) as! [String: Any]
        XCTAssertEqual(sent["entity_id"] as? String, "scene.movie_night")
    }

    func testErrorMapping() async {
        let cases: [(HAFixtureTransport, HomeError)] = [
            (HAFixtureTransport(status: 401), .unauthorized),
            (HAFixtureTransport(status: 404), .notFound),
            (HAFixtureTransport(status: 502), .server(502)),
            (HAFixtureTransport(error: URLError(.timedOut)), .timeout),
            (HAFixtureTransport(error: URLError(.notConnectedToInternet)), .offline),
            (HAFixtureTransport(error: URLError(.cannotConnectToHost)), .offline),
        ]
        for (t, expected) in cases {
            do { _ = try await client(t).thermostat(); XCTFail("expected \(expected)") }
            catch { XCTAssertEqual(error as? HomeError, expected) }
        }
    }

    func testOddJSONDoesNotCrash() async {
        for body in ["", "not json", "null", "42", "[]", #"{"attributes":5}"#, #"{"state":null,"attributes":{"temperature":"abc","current_temperature":null}}"#] {
            let t = HAFixtureTransport(body: body)
            _ = try? await client(t).thermostat()
            _ = try? await client(t).rooms()
            _ = try? await client(t).scenes()
        }
        let th = try? await client(HAFixtureTransport(body: #"{"state":null,"attributes":{"temperature":"abc"}}"#)).thermostat()
        XCTAssertEqual(th?.mode, .off)
        XCTAssertNil(th?.targetF)
        do { _ = try await client(HAFixtureTransport(body: "not json")).thermostat(); XCTFail() }
        catch { XCTAssertEqual(error as? HomeError, .badResponse) }
    }

    func testTokenNeverInErrors() async {
        let all: [HomeError] = [.unauthorized, .notFound, .timeout, .offline, .server(500), .badResponse, .invalidValue, .confirmationRequired, .noToken]
        for e in all {
            XCTAssertFalse("\(e)".contains(Self.secret)); XCTAssertFalse(e.description.contains("Bearer"))
        }
        let t = HAFixtureTransport(status: 401, body: "{\"message\":\"bad \(Self.secret)\"}")
        do { _ = try await client(t).scenes(); XCTFail() }
        catch { XCTAssertFalse("\(error)".contains(Self.secret)); XCTAssertFalse(String(reflecting: error).contains(Self.secret)) }
    }

    func testMissingTokenIsTypedError() async {
        struct Broken: TokenProvider { func token() throws -> String { throw URLError(.userAuthenticationRequired) } }
        let c = HomeAssistantClient(baseURL: URL(string: "http://ha.test:8123")!, tokens: Broken(), transport: HAFixtureTransport())
        do { _ = try await c.thermostat(); XCTFail() }
        catch { XCTAssertEqual(error as? HomeError, .noToken) }
    }
}

private final class Box<T>: @unchecked Sendable { var value: T; init(_ v: T) { value = v } }
