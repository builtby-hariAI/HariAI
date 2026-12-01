// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

private let ny = TimeZone(identifier: "America/New_York")!
private func cal() -> Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = ny; return c }
private func at(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int = 0) -> Date {
    cal().date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
}
private func utc(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int = 0) -> Date {
    var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!
    return c.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
}

final class DockScheduleTests: XCTestCase {
    let e = DockScheduleEngine(calendar: cal())
    // 2026-03-09 is a Monday, 2026-03-07 a Saturday, 2026-03-08 a Sunday.

    func testWeekdayDefaults() {
        var p = e.plan(at: at(2026, 3, 9, 9, 0))
        XCTAssertEqual(p.slot, .home); XCTAssertEqual(p.brightness, 1); XCTAssertEqual(p.appearance, .light)
        XCTAssertEqual(e.plan(at: at(2026, 3, 9, 9, 30)).slot, .desk)
        XCTAssertEqual(e.plan(at: at(2026, 3, 9, 15, 59)).slot, .desk)
        XCTAssertEqual(e.plan(at: at(2026, 3, 9, 16, 0)).slot, .evening)
        XCTAssertEqual(e.plan(at: at(2026, 3, 9, 18, 59)).appearance, .light)
        XCTAssertEqual(e.plan(at: at(2026, 3, 9, 19, 0)).appearance, .dark)
        p = e.plan(at: at(2026, 3, 9, 23, 0))
        XCTAssertEqual(p.brightness, 0.3); XCTAssertEqual(p.slot, .evening)
        XCTAssertTrue(e.plan(at: at(2026, 3, 9, 2, 0)).isOff)
        XCTAssertTrue(e.plan(at: at(2026, 3, 9, 6, 59)).isOff)
        p = e.plan(at: at(2026, 3, 9, 7, 0))
        XCTAssertEqual(p.brightness, 1); XCTAssertEqual(p.appearance, .light); XCTAssertEqual(p.slot, .home)
        XCTAssertEqual(e.plan(at: at(2026, 3, 9, 1, 0)).brightness, 0.3)   // dim carries past midnight until off
    }

    func testWeekendIsFreeButDimOffAndDarkStillApply() {
        XCTAssertEqual(e.plan(at: at(2026, 3, 7, 10, 0)).slot, .free)
        XCTAssertEqual(e.plan(at: at(2026, 3, 7, 23, 30)).brightness, 0.3)
        XCTAssertTrue(e.plan(at: at(2026, 3, 7, 3, 0)).isOff)
        XCTAssertEqual(e.plan(at: at(2026, 3, 7, 20, 0)).appearance, .dark)
        XCTAssertEqual(e.plan(at: at(2026, 3, 8, 12, 0)).slot, .free)
        var cfg = DockScheduleConfig(); cfg.weekendFree = false
        XCTAssertEqual(DockScheduleEngine(config: cfg, calendar: cal()).plan(at: at(2026, 3, 7, 10, 0)).slot, .desk)
    }

    func testSpringForwardDay() {
        // 2026-03-08: 02:00 EST jumps to 03:00 EDT. It is a Sunday.
        XCTAssertEqual(e.plan(at: utc(2026, 3, 8, 6, 59)).brightness, 0.3)   // 01:59 EST: dim
        XCTAssertTrue(e.plan(at: utc(2026, 3, 8, 7, 0)).isOff)                // 03:00 EDT: off (02:00 never existed)
        XCTAssertTrue(e.plan(at: utc(2026, 3, 8, 10, 59)).isOff)              // 06:59 EDT
        XCTAssertEqual(e.plan(at: utc(2026, 3, 8, 11, 0)).brightness, 1)      // 07:00 EDT
        XCTAssertEqual(e.plan(at: utc(2026, 3, 8, 11, 0)).slot, .free)
        // From Saturday night the next change is dimming at 23:00, then Sunday 00:00 is not a change (free stays free, dim stays dim).
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 7, 22, 0)), at(2026, 3, 7, 23, 0))
        // After 01:59 EST the next boundary is the (shifted) 02:00 off, 03:00 EDT.
        XCTAssertEqual(e.nextBoundary(after: utc(2026, 3, 8, 6, 30)), utc(2026, 3, 8, 7, 0))
        // Monday after the change: normal weekday.
        XCTAssertEqual(e.plan(at: at(2026, 3, 9, 8, 0)).slot, .home)
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 9, 8, 0)), at(2026, 3, 9, 9, 30))
    }

    func testFallBackDay() {
        // 2026-11-01: 02:00 EDT falls back to 01:00 EST, so 01:30 happens twice.
        XCTAssertEqual(e.plan(at: utc(2026, 11, 1, 5, 30)).brightness, 0.3)   // 01:30 EDT
        XCTAssertEqual(e.plan(at: utc(2026, 11, 1, 6, 30)).brightness, 0.3)   // 01:30 EST
        XCTAssertTrue(e.plan(at: utc(2026, 11, 1, 7, 0)).isOff)               // 02:00 EST
        XCTAssertEqual(e.plan(at: utc(2026, 11, 1, 12, 0)).brightness, 1)     // 07:00 EST
        XCTAssertEqual(e.plan(at: at(2026, 11, 2, 10, 0)).slot, .desk)        // Monday
    }

    func testBoundaries() {
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 9, 8, 0)), at(2026, 3, 9, 9, 30))
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 9, 9, 30)), at(2026, 3, 9, 16, 0))
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 9, 17, 0)), at(2026, 3, 9, 19, 0))
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 9, 22, 0)), at(2026, 3, 9, 23, 0))
        // Friday 23:30 (2026-03-13): the day changes to the weekend at midnight, before the screen goes off at 02:00.
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 13, 23, 30)), at(2026, 3, 14, 0, 0))
        // Saturday noon: free all day, so the next change is dark at 19:00.
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 14, 12, 0)), at(2026, 3, 14, 19, 0))
        // Sunday 23:30: the weekend ends at midnight.
        XCTAssertEqual(e.nextBoundary(after: at(2026, 3, 15, 23, 30)), at(2026, 3, 16, 0, 0))
    }

    func testOverrideLastsUntilNextBoundary() {
        let now = at(2026, 3, 9, 8, 0)
        let o = e.makeOverride(.desk, now: now)
        XCTAssertEqual(o.until, at(2026, 3, 9, 9, 30))
        var p = e.plan(at: at(2026, 3, 9, 9, 29), override: o)
        XCTAssertEqual(p.slot, .desk); XCTAssertEqual(p.scheduledSlot, .home); XCTAssertTrue(p.overridden)
        p = e.plan(at: at(2026, 3, 9, 9, 30), override: o)
        XCTAssertEqual(p.slot, .desk); XCTAssertEqual(p.scheduledSlot, .desk); XCTAssertFalse(p.overridden)   // schedule took over
        p = e.plan(at: at(2026, 3, 9, 9, 31), override: o)
        XCTAssertFalse(p.overridden)
        // Override never changes brightness or theme.
        let late = at(2026, 3, 9, 23, 30)
        XCTAssertEqual(e.plan(at: late, override: DockOverride(slot: .home, until: at(2026, 3, 10, 2, 0))).brightness, 0.3)
    }

    func testAutomaticTextSize() {
        // Monday 10:00 (desk hours): dense. Monday 18:00 idle: far, but dense while typing or talking.
        XCTAssertEqual(e.effectiveTextSize(.automatic, at: at(2026, 3, 9, 10, 0), busy: false), .dense)
        XCTAssertEqual(e.effectiveTextSize(.automatic, at: at(2026, 3, 9, 7, 59), busy: false), .far)
        XCTAssertEqual(e.effectiveTextSize(.automatic, at: at(2026, 3, 9, 8, 0), busy: false), .dense)
        XCTAssertEqual(e.effectiveTextSize(.automatic, at: at(2026, 3, 9, 16, 0), busy: false), .far)
        XCTAssertEqual(e.effectiveTextSize(.automatic, at: at(2026, 3, 9, 18, 0), busy: true), .dense)
        XCTAssertEqual(e.effectiveTextSize(.automatic, at: at(2026, 3, 7, 10, 0), busy: false), .far)   // Saturday
        for m in [DockTextSize.far, .near, .dense] {
            XCTAssertEqual(e.effectiveTextSize(m, at: at(2026, 3, 9, 10, 0), busy: true), m)           // fixed modes never change
        }
        XCTAssertEqual(DockTextSize.allCases.count, 4)
    }

    func testOddConfigDoesNotTrap() {
        var c = DockScheduleConfig(); c.offStart = 100; c.offEnd = 100; c.dimAt = 100
        let eng = DockScheduleEngine(config: c, calendar: cal())
        XCTAssertEqual(eng.plan(at: at(2026, 3, 9, 3, 0)).brightness, 1)
        _ = eng.nextBoundary(after: at(2026, 3, 9, 3, 0))
    }
}

final class DockSettingsTests: XCTestCase {
    func testDefaults() {
        let s = DockUserSettings()
        XCTAssertEqual(s.version, 1)
        XCTAssertEqual(s.schedule.homeUntil, 570); XCTAssertEqual(s.schedule.deskUntil, 960)
        XCTAssertEqual(s.schedule.dimAt, 1380); XCTAssertEqual(s.schedule.offStart, 120); XCTAssertEqual(s.schedule.offEnd, 420)
        XCTAssertEqual(s.schedule.darkStart, 1140); XCTAssertEqual(s.schedule.darkEnd, 420)
        XCTAssertTrue(s.schedule.weekendFree); XCTAssertTrue(s.burnInShift)
        XCTAssertEqual(s.transition, .fade); XCTAssertEqual(s.textSize, .automatic)
        XCTAssertEqual(s.voiceOutput, .macBuiltIn); XCTAssertEqual(s.talkKey, .rightOption)
        XCTAssertEqual(s.microphone, .none)
        XCTAssertEqual(s.schedule.autoDenseStart, 480); XCTAssertEqual(s.schedule.autoDenseEnd, 960)
    }

    func testNoMicrophoneState() {
        var s = DockUserSettings()
        XCTAssertEqual(s.talkKeyStatus, .noMicrophone); XCTAssertFalse(s.talkEnabled)
        XCTAssertEqual(DockTalkKeyStatus.noMicrophone.rawValue, "No microphone")
        s.microphone = .available
        XCTAssertEqual(s.talkKeyStatus, .ready); XCTAssertTrue(s.talkEnabled)
        // survives a save and load, and an old file without the key reads as no microphone
        XCTAssertEqual(try DockSettingsStore.decode(DockSettingsStore.encode(s)).microphone, .available)
        XCTAssertEqual(try DockSettingsStore.decode(Data(#"{"version":1}"#.utf8)).microphone, .none)
    }

    func testRoundTripAndAtomicSave() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dock-settings-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("sub/dock.json")
        XCTAssertEqual(try DockSettingsStore.load(from: url), DockUserSettings())   // missing file: defaults
        var s = DockUserSettings(); s.transition = .slide; s.textSize = .near; s.burnInShift = false; s.schedule.dimAt = 22 * 60
        try DockSettingsStore.save(s, to: url)
        XCTAssertEqual(try DockSettingsStore.load(from: url), s)
        try DockSettingsStore.save(DockUserSettings(), to: url)   // overwrite
        XCTAssertEqual(try DockSettingsStore.load(from: url), DockUserSettings())
        let left = try FileManager.default.contentsOfDirectory(atPath: url.deletingLastPathComponent().path)
        XCTAssertEqual(left, ["dock.json"])   // no temp files left behind
    }

    func testMigrationFromV0() throws {
        let v0 = #"{"nightStartHour": 22, "nightEndHour": 6, "burnIn": false, "bigText": true, "darkMode": true}"#
        let s = try DockSettingsStore.decode(Data(v0.utf8))
        XCTAssertEqual(s.version, 1)
        XCTAssertEqual(s.schedule.dimAt, 22 * 60); XCTAssertEqual(s.schedule.offEnd, 360); XCTAssertEqual(s.schedule.darkEnd, 360)
        XCTAssertFalse(s.burnInShift); XCTAssertEqual(s.textSize, .near)
        XCTAssertEqual(s.schedule.deskUntil, 960)   // untouched keys keep defaults
        let json = try DockSettingsStore.encode(s)
        XCTAssertFalse(String(decoding: json, as: UTF8.self).contains("nightStartHour"))
    }

    func testTolerantAndSafe() throws {
        let s = try DockSettingsStore.decode(Data(#"{"version":1,"transition":"spin","schedule":{"dimAt":99999,"dimLevel":7},"burnInShift":false}"#.utf8))
        XCTAssertEqual(s.transition, .fade)                    // bad value: default
        XCTAssertEqual(s.schedule.dimAt, 1439)                 // clamped
        XCTAssertEqual(s.schedule.dimLevel, 1)                 // clamped
        XCTAssertFalse(s.burnInShift)                          // good keys survive
        XCTAssertThrowsError(try DockSettingsStore.decode(Data(#"{"version":9}"#.utf8))) { XCTAssertEqual($0 as? DockSettingsError, .newerVersion(9)) }
        XCTAssertThrowsError(try DockSettingsStore.decode(Data("not json".utf8))) { XCTAssertEqual($0 as? DockSettingsError, .unreadable) }
        XCTAssertThrowsError(try DockSettingsStore.decode(Data("[1]".utf8)))
    }
}

// MARK: endpoint through HubCore

actor DockAudits { var lines: [String] = []; func add(_ s: String) { lines.append(s) } }

struct DockTestHost: HubHost {
    let control: DockControl
    let audits = DockAudits()
    var appVersion: String { "test" }
    func isAppOpen() async -> Bool { true }
    func isGameMode() async -> Bool { false }
    func dockControl(method: String, route: String, body: JSONValue) async throws -> HubDockReply {
        control.handle(method: method, route: route, body: body)
    }
    func audit(action: String, target: String, result: String, deviceID: String) async { await audits.add("\(action)|\(target)|\(result)") }
}

struct DockTestModel: HubModel {
    var name: String? { "m" }
    func stream(messages: [ChatMessage], deviceID: String) -> AsyncThrowingStream<String, Error> { AsyncThrowingStream { $0.finish() } }
}

struct DockTestWhois: TailscaleWhois {
    var nodes: [String: TailscaleNode]
    func whois(ip: String) async -> TailscaleNode? { nodes[ip] }
}

final class DockEndpointTests: XCTestCase {
    let token = "dock-test-token-0123456789abcdef"
    let macIP = "100.100.1.1", phoneIP = "100.100.1.2", otherIP = "100.100.9.9"

    func make(lan: Bool = false, perMinute: Int = 30) -> (HubCore, DockTestHost) {
        let control = DockControl(calendar: cal(), clock: { at(2026, 3, 9, 8, 0) })
        let host = DockTestHost(control: control)
        var cfg = HubConfig(); cfg.lanMode = lan; cfg.controlPerMinute = perMinute
        let whois = DockTestWhois(nodes: [phoneIP: TailscaleNode(id: "nPHONE", name: "ipad"), otherIP: TailscaleNode(id: "nOTHER", name: "laptop")])
        let devices = HubDeviceStore()
        _ = devices.addDerived(token: token, name: "ipad", node: "nPHONE", nowMs: 1)
        return (HubCore(host: host, model: DockTestModel(), devices: devices, config: cfg, whois: whois, clock: { 5000 }), host)
    }

    func call(_ core: HubCore, _ method: String, _ path: String, body: [String: JSONValue]? = nil, token: String? = nil,
              addr: String? = nil) async -> (status: Int, json: JSONValue?) {
        var h = ["host": "\(macIP):47822"]
        if let t = token ?? Optional(self.token) { h["authorization"] = "Bearer \(t)" }
        let data = body.flatMap { try? JSONValue.object($0).serialized() } ?? Data()
        let r = await core.handle(HubRequest(method: method, path: path, headers: h, body: data, remoteAddress: addr ?? phoneIP))
        switch r {
        case .json(let s, let b, _): return (s, b)
        case .drop: return (0, nil)
        case .stream: return (200, nil)
        }
    }

    func testStateAndScreenSwitch() async {
        let (core, host) = make()
        await core.setBound([macIP], port: 47822)
        var r = await call(core, "GET", "/api/control/dock/state")
        XCTAssertEqual(r.status, 200)
        XCTAssertEqual(r.json?["screen"]?.string, "home"); XCTAssertEqual(r.json?["overridden"]?.bool, false)
        XCTAssertEqual(r.json?["brightness"]?.number, 1); XCTAssertEqual(r.json?["theme"]?.string, "light")
        r = await call(core, "POST", "/api/control/dock/screen", body: ["screen": .string("desk")])
        XCTAssertEqual(r.status, 200)
        XCTAssertEqual(r.json?["screen"]?.string, "desk"); XCTAssertEqual(r.json?["scheduled_screen"]?.string, "home")
        XCTAssertEqual(r.json?["overridden"]?.bool, true); XCTAssertNotNil(r.json?["override_until"]?.string)
        r = await call(core, "POST", "/api/control/dock/screen", body: ["screen": .string("auto")])
        XCTAssertEqual(r.json?["screen"]?.string, "home"); XCTAssertEqual(r.json?["overridden"]?.bool, false)
        r = await call(core, "POST", "/api/control/dock/screen", body: ["screen": .string("night")])
        XCTAssertEqual(r.status, 400)
        r = await call(core, "POST", "/api/control/dock/screen", body: [:])
        XCTAssertEqual(r.status, 400)
        let a = await host.audits.lines
        XCTAssertEqual(a, ["dock_state|state|ok", "dock_screen|screen|ok", "dock_screen|screen|ok", "dock_screen|screen|error", "dock_screen|screen|error"])
    }

    func testSettingsToggles() async {
        let (core, host) = make()
        await core.setBound([macIP], port: 47822)
        var r = await call(core, "POST", "/api/control/dock/settings", body: ["burnInShift": .bool(false), "transition": .string("slide"), "textSize": .string("near")])
        XCTAssertEqual(r.status, 200)
        let s = host.control.currentSettings
        XCTAssertFalse(s.burnInShift); XCTAssertEqual(s.transition, .slide); XCTAssertEqual(s.textSize, .near)
        XCTAssertEqual(r.json?["settings"]?["transition"]?.string, "slide")
        // One bad key applies nothing.
        r = await call(core, "POST", "/api/control/dock/settings", body: ["burnInShift": .bool(true), "volume": .number(3)])
        XCTAssertEqual(r.status, 400)
        XCTAssertFalse(host.control.currentSettings.burnInShift)
        r = await call(core, "POST", "/api/control/dock/settings", body: ["textSize": .string("automatic"), "microphone": .string("available")])
        XCTAssertEqual(r.status, 200)
        XCTAssertEqual(r.json?["settings"]?["textSize"]?.string, "automatic")
        XCTAssertEqual(r.json?["settings"]?["effectiveTextSize"]?.string, "dense")   // Monday 08:00 in the test clock
        XCTAssertEqual(r.json?["settings"]?["microphone"]?.string, "available"); XCTAssertEqual(r.json?["settings"]?["talkKeyState"]?.string, "ready")
        r = await call(core, "POST", "/api/control/dock/settings", body: ["autoDenseStart": .number(540), "autoDenseEnd": .number(1020)])
        XCTAssertEqual(r.status, 200); XCTAssertEqual(host.control.currentSettings.schedule.autoDenseStart, 540)
        r = await call(core, "POST", "/api/control/dock/settings", body: ["autoDenseStart": .number(2000)])
        XCTAssertEqual(r.status, 400)
        r = await call(core, "POST", "/api/control/dock/settings", body: ["microphone": .string("none")])
        XCTAssertEqual(r.json?["settings"]?["talkKeyState"]?.string, "No microphone")
        XCTAssertEqual(r.json?["settings"]?["talkKey"]?.string, "rightOption"); XCTAssertEqual(r.json?["settings"]?["voiceOutput"]?.string, "macBuiltIn")
        r = await call(core, "POST", "/api/control/dock/settings", body: ["textSize": .string("huge")])
        XCTAssertEqual(r.status, 400)
        r = await call(core, "POST", "/api/control/dock/settings", body: [:])
        XCTAssertEqual(r.status, 400)
    }

    func testAuthPeerAndSourceRules() async {
        let (core, host) = make()
        await core.setBound([macIP], port: 47822)
        var r = await call(core, "GET", "/api/control/dock/state", token: "")   // bad token
        XCTAssertEqual(r.status, 401)
        r = await call(core, "GET", "/api/control/dock/state", token: "x" + token)
        XCTAssertEqual(r.status, 401)
        // Right token from another tailnet node.
        r = await call(core, "GET", "/api/control/dock/state", addr: otherIP)
        XCTAssertEqual(r.status, 403); XCTAssertEqual(r.json?["error"]?.string, "peer_mismatch")
        r = await call(core, "POST", "/api/control/dock/screen", body: ["screen": .string("desk")], addr: otherIP)
        XCTAssertEqual(r.status, 403)
        XCTAssertFalse(host.control.state()["overridden"]?.bool ?? true)   // nothing changed
        // Tailscale cannot name the peer.
        r = await call(core, "GET", "/api/control/dock/state", addr: "100.100.7.7")
        XCTAssertEqual(r.json?["error"]?.string, "peer_mismatch")
        // Not tailnet and no LAN mode: dropped without an answer.
        r = await call(core, "GET", "/api/control/dock/state", addr: "192.168.1.9")
        XCTAssertEqual(r.status, 0)
        r = await call(core, "GET", "/api/control/dock/state", addr: "8.8.8.8")
        XCTAssertEqual(r.status, 0)
        let a = await host.audits.lines
        XCTAssertTrue(a.isEmpty)   // refused calls never reach the dock or its audit
    }

    func testLanModeAllowsPrivateLANOnly() async {
        let (core, _) = make(lan: true)
        await core.setBound([macIP], port: 47822)
        var r = await call(core, "GET", "/api/control/dock/state", addr: "192.168.1.9")
        XCTAssertEqual(r.status, 200)
        r = await call(core, "GET", "/api/control/dock/state", addr: "8.8.8.8")
        XCTAssertEqual(r.status, 0)
    }

    func testRateLimitAndUnknownRoutes() async {
        let (core, _) = make(perMinute: 3)
        await core.setBound([macIP], port: 47822)
        for _ in 0..<3 {
            let r = await call(core, "GET", "/api/control/dock/state")
            XCTAssertEqual(r.status, 200)
        }
        let r = await call(core, "GET", "/api/control/dock/state")
        XCTAssertEqual(r.status, 429); XCTAssertEqual(r.json?["error"]?.string, "rate_limited")
        let (core2, _) = make()
        await core2.setBound([macIP], port: 47822)
        var u = await call(core2, "GET", "/api/control/dock/nope")
        XCTAssertEqual(u.status, 404)
        u = await call(core2, "DELETE", "/api/control/dock/state")
        XCTAssertEqual(u.status, 404)
        u = await call(core2, "GET", "/api/control/dock/screen")
        XCTAssertEqual(u.status, 404)
    }

    func testHostWithoutDockSupportAnswers501() async {
        struct Plain: HubHost { var appVersion: String { "t" }; func isAppOpen() async -> Bool { true }; func isGameMode() async -> Bool { false } }
        let devices = HubDeviceStore(); _ = devices.addDerived(token: token, name: "ipad", node: "nPHONE", nowMs: 1)
        let core = HubCore(host: Plain(), model: DockTestModel(), devices: devices, whois: DockTestWhois(nodes: [phoneIP: TailscaleNode(id: "nPHONE", name: "ipad")]), clock: { 5000 })
        await core.setBound([macIP], port: 47822)
        let r = await call(core, "GET", "/api/control/dock/state")
        XCTAssertEqual(r.status, 501)
    }
}
