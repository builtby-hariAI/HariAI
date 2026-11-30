// Built by Hari - MIT License
import XCTest
@testable import HariAICore

// MARK: fakes

actor HostState {
    var open = true, game = false, pcGame = false
    var opened: [String] = []
    var audits: [String] = []
    func recordAudit(_ s: String) { audits.append(s) }
    func set(open: Bool? = nil, game: Bool? = nil) { if let open { self.open = open }; if let game { self.game = game } }
    func record(_ s: String) { opened.append(s) }
    func setPC(_ b: Bool) { pcGame = b }
}

struct HubFakeHost: HubHost {
    let state = HostState()
    var appVersion: String { "0.1.0" }
    func isAppOpen() async -> Bool { await state.open }
    func isGameMode() async -> Bool { await state.game }
    func features() async -> [String] { ["brain", "memory"] }
    func controlTargets() async -> [HubTarget] {
        [HubTarget(id: "hub", name: "Mac mini", kind: "hub", online: true, apps: ["hariai"]),
         HubTarget(id: "pc", name: "Gaming PC", kind: "pc", online: true, apps: ["hariai", "pc-manager"])]
    }
    func stats(target: String) async throws -> JSONValue {
        guard target == "hub" || target == "pc" else { throw HubControlError.unknownTarget }
        return .object(["schema": .number(1), "cpu": .number(12)])
    }
    func gameModeState(target: String) async throws -> HubGameModeState {
        guard target == "pc" else { throw HubControlError.unsupported }
        return HubGameModeState(active: await state.pcGame)
    }
    func setGameMode(target: String, active: Bool) async throws {
        guard target == "pc" else { throw HubControlError.unknownTarget }
        await state.setPC(active)
    }
    func openApp(target: String, app: String) async throws { await state.record("\(target):\(app)") }
    func audit(action: String, target: String, result: String, deviceID: String) async { await state.recordAudit("\(action)|\(target)|\(result)") }
}

struct FakeHubModel: HubModel {
    var name: String? { "mock" }
    var tokens = ["Hel", "lo", "!"]
    var delayNs: UInt64 = 0
    func stream(messages: [ChatMessage], deviceID: String) -> AsyncThrowingStream<String, Error> {
        let tokens = self.tokens, delayNs = self.delayNs
        return AsyncThrowingStream { c in
            let t = Task {
                for tok in tokens {
                    if delayNs > 0 { try? await Task.sleep(nanoseconds: delayNs) }
                    if Task.isCancelled { c.finish(); return }
                    c.yield(tok)
                }
                c.finish()
            }
            c.onTermination = { _ in t.cancel() }
        }
    }
}

struct HubFakeWhois: TailscaleWhois {
    var nodes: [String: TailscaleNode]
    func whois(ip: String) async -> TailscaleNode? { nodes[ip] }
}

func jsonBody(_ s: String) -> Data { Data(s.utf8) }
func obj(_ pairs: [String: JSONValue]) -> Data { (try? JSONValue.object(pairs).serialized()) ?? Data() }

/// Drain a response into (status, JSON or NDJSON lines).
func drain(_ r: HubResponse) async -> (status: Int, json: JSONValue?, lines: [JSONValue], headers: [String: String]) {
    switch r {
    case .json(let s, let b, let h): return (s, b, [], h)
    case .drop: return (0, nil, [], [:])
    case .stream(let st):
        var text = ""
        for await l in st { text += l }
        return (200, nil, HubFraming.parse(text), [:])
    }
}

final class HubTests: XCTestCase {
    func makeCore(config: HubConfig = HubConfig(), model: HubModel = FakeHubModel(), host: HubFakeHost = HubFakeHost(),
                  whois: TailscaleWhois? = nil, store: HubDeviceStore = HubDeviceStore()) -> (HubCore, HubFakeHost) {
        (HubCore(host: host, model: model, devices: store, config: config, whois: whois, clock: { 5000 }), host)
    }

    func pairLegacy(_ core: HubCore, name: String = "phone", addr: String = "127.0.0.1") async -> String {
        let code = await core.startPairing().code
        let r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair", headers: ["host": "127.0.0.1"], body: obj(["code": .string(code), "name": .string(name)]), remoteAddress: addr)))
        return r.json?["token"]?.string ?? ""
    }

    func authed(_ method: String, _ path: String, token: String, body: Data = Data(), query: [String: String] = [:], addr: String = "127.0.0.1") -> HubRequest {
        HubRequest(method: method, path: path, query: query, headers: ["authorization": "Bearer \(token)", "host": "100.100.1.1:47822"], body: body, remoteAddress: addr)
    }

    // MARK: vectors from the Node server

    private func substitute(_ s: String, code: String, wrong: String) -> String {
        var out = s.replacingOccurrences(of: "$CODE", with: code).replacingOccurrences(of: "$WRONG", with: wrong)
        while let r = out.range(of: #"\$PAD(\d+)"#, options: .regularExpression) {
            let n = Int(out[r].dropFirst(4))!
            out.replaceSubrange(r, with: String(repeating: "a", count: n))
        }
        return out
    }

    func testNodeScenarioVectors() async throws {
        let root = try JSONValue.parse(Data(HubVectors.json.utf8))
        var count = 0
        for sc in root["scenarios"]?.array ?? [] {
            var cfg = HubConfig(); cfg.legacyCodePairing = true
            cfg.allowedHosts = (sc["allowedHosts"]?.array ?? []).compactMap { $0.string }
            if !cfg.allowedHosts.isEmpty { cfg.allowedHosts.append("127.0.0.1") }
            let (core, host) = makeCore(config: cfg)
            var token = ""
            if let name = sc["pairFirst"]?.string { token = await pairLegacy(core, name: name) }
            var code = "000000", wrong = "000001"
            for st in sc["steps"]?.array ?? [] {
                let label = "\(sc["scenario"]?.string ?? "") \(st["method"]?.string ?? "") \(st["path"]?.string ?? "")"
                if let set = st["set"]?.object { await host.state.set(open: set["open"]?.bool, game: set["game"]?.bool) }
                if st["pairing"]?.bool == true { code = await core.startPairing().code; wrong = code == "000000" ? "111111" : "000000" }
                var headers: [String: String] = [:]
                switch st["auth"]?.string { case "valid": headers["authorization"] = "Bearer \(token)"
                case "bad": headers["authorization"] = "Bearer notatoken_notatoken_notatoken_1234"; default: break }
                if let h = st["host"]?.string { headers["host"] = h } else if !(cfg.allowedHosts.isEmpty) { headers["host"] = "127.0.0.1" }
                let body = st["body"]?.string.map { substitute($0, code: code, wrong: wrong) }
                let req = HubRequest(method: st["method"]?.string ?? "GET", path: st["path"]?.string ?? "/", headers: headers,
                                     body: Data((body ?? "").utf8), remoteAddress: "127.0.0.1")
                var last: (status: Int, json: JSONValue?, lines: [JSONValue], headers: [String: String]) = (0, nil, [], [:])
                for _ in 0..<Int(st["repeat"]?.number ?? 1) { last = await drain(await core.handle(req)) }
                count += 1
                let want = Int(st["status"]?.number ?? 0)
                if st["path"]?.string == "/" { XCTAssertEqual(last.status, 404, label); continue }   // Node serves a static page; the Mac hub has none
                if st["path"]?.string == "/api/chat", st["method"]?.string == "GET" { XCTAssertEqual(last.status, 404, label); continue }
                XCTAssertEqual(last.status, want, label)
                if let ra = st["retryAfter"]?.string { XCTAssertEqual(last.headers["retry-after"], ra, label) }
                if let nd = st["ndjson"]?.array { XCTAssertEqual(last.lines, nd, label) }
                else if var j = st["json"] {
                    if st["path"]?.string == "/api/pair", want == 200 {
                        XCTAssertEqual(last.json?["token"]?.string?.count, 43)
                        XCTAssertEqual(last.json?["id"]?.string?.count, 16)
                        token = last.json?["token"]?.string ?? token
                        j = last.json ?? j
                    }
                    XCTAssertEqual(last.json, j, label)
                }
            }
        }
        XCTAssertGreaterThan(count, 40)
    }

    func testNodeClassifyLimiterHashNameVectors() throws {
        let root = try JSONValue.parse(Data(HubVectors.json.utf8))
        for c in root["classify"]?.array ?? [] {
            let addr = c["addr"]?.string ?? "", lan = c["lanMode"]?.bool ?? false
            let bound = (c["bound"]?.array ?? []).compactMap { $0.string }
            XCTAssertEqual(HubAddress.classify(addr, bound: bound, lanMode: lan, httpsRequiredForTailnet: true).rawValue, c["want"]?.string, "\(addr) lan=\(lan)")
        }
        var lim = HubRateLimiter(max: 3, windowMs: 1000)
        for e in root["limiter"]?.array ?? [] {
            let r = lim.take(e["key"]?.string ?? "", nowMs: Int(e["t"]?.number ?? 0))
            XCTAssertEqual(r.ok, e["ok"]?.bool, "t=\(e["t"]?.number ?? 0)")
            XCTAssertEqual(r.retryAfterMs, Int(e["retryAfterMs"]?.number ?? 0))
        }
        for h in root["hashes"]?.array ?? [] { XCTAssertEqual(HubDeviceStore.hash(h["token"]?.string ?? ""), h["sha256"]?.string) }
        for n in root["names"]?.array ?? [] { XCTAssertEqual(HubDeviceStore.cleanName(n["input"]?.string), n["want"]?.string, "\(n["input"] ?? .null)") }
    }

    // MARK: rules

    func testBindsTailscaleOnlyAndRefusesWithoutIt() throws {
        let me = TailscaleDevice(name: "mini", dnsName: "mini.ts.net", ip: "100.100.1.1")
        XCTAssertEqual(try HubAddress.bindAddresses(status: TailscaleStatus(running: true, selfDevice: me, peers: []), lanMode: false, lanAddresses: ["192.168.1.5"]), ["100.100.1.1"])
        XCTAssertEqual(try HubAddress.bindAddresses(status: TailscaleStatus(running: true, selfDevice: me, peers: []), lanMode: true, lanAddresses: ["192.168.1.5", "8.8.8.8", "0.0.0.0"]), ["100.100.1.1", "192.168.1.5"])
        XCTAssertThrowsError(try HubAddress.bindAddresses(status: TailscaleStatus(running: false, selfDevice: me, peers: []), lanMode: false, lanAddresses: []))
        XCTAssertThrowsError(try HubAddress.bindAddresses(status: TailscaleStatus(running: true, selfDevice: nil, peers: []), lanMode: false, lanAddresses: []))
        let bad = TailscaleDevice(name: "x", dnsName: "", ip: "0.0.0.0")
        XCTAssertThrowsError(try HubAddress.bindAddresses(status: TailscaleStatus(running: true, selfDevice: bad, peers: []), lanMode: false, lanAddresses: []))
    }

    func testUnknownSourcesAreDropped() async {
        let (core, _) = makeCore()
        let r = await core.handle(HubRequest(method: "GET", path: "/api/status", remoteAddress: "8.8.8.8"))
        guard case .drop = r else { return XCTFail("expected drop") }
    }

    func testGameModeCutsAStreamMidAnswer() async {
        var cfg = HubConfig(); cfg.legacyCodePairing = true
        let (core, host) = makeCore(config: cfg, model: FakeHubModel(tokens: ["a", "b", "c", "d"], delayNs: 30_000_000))
        let token = await pairLegacy(core)
        let resp = await core.handle(authed("POST", "/api/chat", token: token, body: jsonBody(#"{"messages":[{"role":"user","content":"hi"}]}"#)))
        Task { try? await Task.sleep(nanoseconds: 50_000_000); await host.state.set(game: true) }
        let r = await drain(resp)
        XCTAssertEqual(r.lines.last, .object(["error": .string("game_mode")]))
        XCTAssertFalse(r.lines.contains(.object(["done": .bool(true)])))
        let active = await core.activeStreams
        XCTAssertEqual(active, 0)
    }

    func testTwoStreamsAtOnceThenBusy() async {
        var cfg = HubConfig(); cfg.legacyCodePairing = true
        let (core, _) = makeCore(config: cfg, model: FakeHubModel(tokens: ["a", "b"], delayNs: 80_000_000))
        let token = await pairLegacy(core)
        let body = jsonBody(#"{"messages":[{"role":"user","content":"hi"}]}"#)
        let r1 = await core.handle(authed("POST", "/api/chat", token: token, body: body))
        let r2 = await core.handle(authed("POST", "/api/chat", token: token, body: body))
        let r3 = await drain(await core.handle(authed("POST", "/api/chat", token: token, body: body)))
        XCTAssertEqual(r3.status, 429)
        XCTAssertEqual(r3.json?["error"]?.string, "busy")
        _ = await drain(r1); _ = await drain(r2)
        let after = await drain(await core.handle(authed("POST", "/api/chat", token: token, body: body)))
        XCTAssertEqual(after.lines.last, .object(["done": .bool(true)]))
    }

    func testLegacyPairingIsOffByDefault() async {
        let (core, _) = makeCore()
        let code = await core.startPairing().code
        let r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair", body: obj(["code": .string(code)]))))
        XCTAssertEqual(r.status, 404)
    }

    func testCapabilitiesAdvertiseAndStayUpInGameMode() async {
        var cfg = HubConfig(); cfg.legacyCodePairing = true
        let (core, host) = makeCore(config: cfg)
        let token = await pairLegacy(core)
        var caps = await drain(await core.handle(authed("GET", "/api/caps", token: token)))
        XCTAssertEqual(caps.status, 200)
        XCTAssertEqual(caps.json?["role"]?.string, "hub")
        XCTAssertEqual(caps.json?["brain"]?["serving"]?.bool, true)
        XCTAssertEqual(caps.json?["brain"]?["models"]?.array?.first?.string, "mock")
        XCTAssertEqual(caps.json?["features"]?.array?.compactMap { $0.string }, ["brain", "memory"])
        await host.state.set(game: true)
        caps = await drain(await core.handle(authed("GET", "/api/caps", token: token)))
        XCTAssertEqual(caps.status, 200)
        XCTAssertEqual(caps.json?["brain"]?["serving"]?.bool, false)
        XCTAssertEqual(caps.json?["game_mode"]?.bool, true)
        await host.state.set(open: false)
        caps = await drain(await core.handle(authed("GET", "/api/caps", token: token)))
        XCTAssertEqual(caps.status, 503)
    }

    func testHubControl() async {
        var cfg = HubConfig(); cfg.legacyCodePairing = true
        let (core, host) = makeCore(config: cfg)
        let token = await pairLegacy(core)
        func call(_ m: String, _ p: String, _ body: [String: JSONValue] = [:], _ q: [String: String] = [:]) async -> (status: Int, json: JSONValue?, lines: [JSONValue], headers: [String: String]) {
            await drain(await core.handle(authed(m, p, token: token, body: m == "POST" ? obj(body) : Data(), query: q)))
        }
        await host.state.set(game: true)   // control must still work while Game Mode is on
        var r = await call("GET", "/api/control/targets")
        XCTAssertEqual(r.json?["targets"]?.array?.count, 2)
        r = await call("GET", "/api/control/stats", [:], ["target": "pc"])
        XCTAssertEqual(r.json?["stats"]?["cpu"]?.number, 12)
        r = await call("GET", "/api/control/stats", [:], ["target": "../etc"])
        XCTAssertEqual(r.status, 400)
        r = await call("GET", "/api/control/stats", [:], ["target": "nope"])
        XCTAssertEqual(r.status, 404)
        r = await call("POST", "/api/control/game_mode", ["target": .string("pc"), "active": .bool(true)])
        XCTAssertEqual(r.status, 200)
        r = await call("GET", "/api/control/game_mode", [:], ["target": "pc"])
        XCTAssertEqual(r.json?["active"]?.bool, true)
        r = await call("POST", "/api/control/game_mode", ["target": .string("pc")])
        XCTAssertEqual(r.status, 400)
        r = await call("POST", "/api/control/open_app", ["target": .string("pc"), "app": .string("pc-manager")])
        XCTAssertEqual(r.status, 200)
        r = await call("POST", "/api/control/open_app", ["target": .string("hub"), "app": .string("pc-manager")])
        XCTAssertEqual(r.json?["error"]?.string, "app_not_allowed")
        r = await call("POST", "/api/control/open_app", ["target": .string("pc"), "app": .string("rm -rf")])
        XCTAssertEqual(r.status, 400)
        r = await call("GET", "/api/control/nothing")
        XCTAssertEqual(r.status, 404)
        let opened = await host.state.opened
        XCTAssertEqual(opened, ["pc:pc-manager"])
        // not paired: no control at all
        let anon = await drain(await core.handle(HubRequest(method: "GET", path: "/api/control/targets")))
        XCTAssertEqual(anon.status, 401)
        for _ in 0..<HubLimits.controlPerMinute { _ = await call("GET", "/api/control/targets") }
        r = await call("GET", "/api/control/targets")
        XCTAssertEqual(r.status, 429)
    }

    // MARK: commit-then-reveal pairing and Tailscale identity

    /// What the phone does.
    func safePair(_ core: HubCore, addr: String, name: String = "iPhone", typeHubDigits: Bool = true, hubTypes: String? = nil) async -> (status: Int, token: String?) {
        let shownBox = HubBox<String>()
        await core.openPairing(onCode: { shownBox.value = $0 }, approve: { _ in hubTypes ?? shownBox.value })
        let eph = SyncCrypto.Ephemeral(), nI = SyncCrypto.randomBytes(16)
        func post(_ path: String, _ b: [String: JSONValue]) async -> (Int, JSONValue?) {
            let r = await drain(await core.handle(HubRequest(method: "POST", path: path, headers: ["host": "127.0.0.1"], body: obj(b), remoteAddress: addr)))
            return (r.status, r.json)
        }
        let (s1, j1) = await post("/api/pair/commit", ["c": .string(SyncCrypto.sha256(eph.pub, nI).base64EncodedString())])
        guard s1 == 200, let sid = j1?["sid"]?.string, let ephR = Data(base64Encoded: j1?["eph"]?.string ?? ""), let nR = Data(base64Encoded: j1?["n"]?.string ?? "") else { return (s1, nil) }
        let (s2, _) = await post("/api/pair/reveal", ["sid": .string(sid), "eph": .string(eph.pub.base64EncodedString()), "n": .string(nI.base64EncodedString())])
        guard s2 == 200 else { return (s2, nil) }
        let t = eph.pub + nI + ephR + nR
        let sas = SyncCrypto.sas(transcript: t)
        XCTAssertEqual(shownBox.value, sas)       // both sides show the same digits
        let (s3, j3) = await post("/api/pair/confirm", ["sid": .string(sid), "code": .string(typeHubDigits ? sas : "000000"), "name": .string(name)])
        guard s3 == 200, j3?["id"]?.string != nil else { return (s3, nil) }
        let secret = try! SyncCrypto.dh(eph.privateKey, ephR)
        return (200, HubDeviceStore.base64url(SyncCrypto.hkdf(secret, salt: t, info: Data("hariai-pairkey".utf8))))
    }

    func testCommitRevealPairingThenChat() async {
        let (core, _) = makeCore()
        let (status, token) = await safePair(core, addr: "127.0.0.1")
        XCTAssertEqual(status, 200)
        let r = await drain(await core.handle(authed("GET", "/api/status", token: token ?? "x")))
        XCTAssertEqual(r.json?["device"]?.string, "iPhone")
    }

    func testPairingFailsOnWrongDigitsOrHubSideDecline() async {
        let (core, _) = makeCore()
        var r = await safePair(core, addr: "127.0.0.1", typeHubDigits: false)
        XCTAssertEqual(r.status, 403)
        r = await safePair(core, addr: "127.0.0.1", hubTypes: "123456")   // hub person typed something else
        XCTAssertEqual(r.status, 403)
        XCTAssertNil(r.token)
        XCTAssertTrue(core.devices.list().isEmpty)
    }

    func testPairingNeedsOpenWindowAndAllowsOneAttempt() async {
        let (core, _) = makeCore()
        let eph = SyncCrypto.Ephemeral(), nI = SyncCrypto.randomBytes(16)
        let body = obj(["c": .string(SyncCrypto.sha256(eph.pub, nI).base64EncodedString())])
        var r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: body)))
        XCTAssertEqual(r.status, 403)
        await core.openPairing(onCode: { _ in }, approve: { _ in nil })
        r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: body)))
        XCTAssertEqual(r.status, 200)
        r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: body)))
        XCTAssertEqual(r.status, 403)
        // a reveal that does not match the commitment is refused
        await core.openPairing(onCode: { _ in }, approve: { _ in nil })
        r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: body)))
        let sid = r.json?["sid"]?.string ?? ""
        let other = SyncCrypto.Ephemeral()
        r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/reveal", body: obj(["sid": .string(sid), "eph": .string(other.pub.base64EncodedString()), "n": .string(nI.base64EncodedString())]))))
        XCTAssertEqual(r.status, 403)
    }

    func testControlActionsAreAudited() async {
        var cfg = HubConfig(); cfg.legacyCodePairing = true
        let (core, host) = makeCore(config: cfg)
        let token = await pairLegacy(core)
        func call(_ m: String, _ p: String, _ body: [String: JSONValue] = [:], _ q: [String: String] = [:]) async -> Int {
            await drain(await core.handle(authed(m, p, token: token, body: m == "POST" ? obj(body) : Data(), query: q))).status
        }
        _ = await call("GET", "/api/control/stats", [:], ["target": "pc"])
        _ = await call("GET", "/api/control/stats", [:], ["target": "nope"])
        _ = await call("POST", "/api/control/game_mode", ["target": .string("pc"), "active": .bool(true)])
        _ = await call("POST", "/api/control/open_app", ["target": .string("pc"), "app": .string("pc-manager")])
        _ = await call("POST", "/api/control/open_app", ["target": .string("pc"), "app": .string("calc")])   // not on the list
        _ = await call("GET", "/api/control/targets")                                                          // read-only: not audited
        let audits = await host.state.audits
        XCTAssertEqual(audits, ["system_stats|pc|ok", "system_stats|nope|error", "game_mode|on|ok", "open_app|pc-manager|ok", "open_app|calc|denied"])
    }

    func testBadCommitFromAStrangerDoesNotBurnThePairingWindow() async {
        let (core, _) = makeCore()
        await core.openPairing(onCode: { _ in }, approve: { _ in nil })
        // a stranger sends garbage (wrong length) first
        var r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: obj(["c": .string("AAAA")]), remoteAddress: "100.100.9.9")))
        XCTAssertEqual(r.status, 403)
        // the person at the keyboard still gets their attempt
        let eph = SyncCrypto.Ephemeral(), nI = SyncCrypto.randomBytes(16)
        let good = obj(["c": .string(SyncCrypto.sha256(eph.pub, nI).base64EncodedString())])
        r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: good, remoteAddress: "100.100.1.2")))
        XCTAssertEqual(r.status, 200)
    }

    func testOneNoisyAddressDoesNotUseUpTheGlobalPairingBudget() async {
        var cfg = HubConfig(); cfg.pairPerMinute = 3
        let (core, _) = makeCore(config: cfg)
        let junk = obj(["c": .string("AAAA")])
        var statuses: [Int] = []
        for _ in 0..<8 { statuses.append(await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: junk, remoteAddress: "100.100.9.9"))).status) }
        XCTAssertEqual(statuses.filter { $0 == 429 }.count, 5, "the noisy address is limited after 3")
        // another address still has its own budget (the global bucket was only charged 3 times, not 8)
        let r = await drain(await core.handle(HubRequest(method: "POST", path: "/api/pair/commit", body: junk, remoteAddress: "100.100.1.2")))
        XCTAssertNotEqual(r.status, 429)
    }

    func testZeroRateLimitDoesNotTrap() {
        var l = HubRateLimiter(max: 0)
        XCTAssertFalse(l.take("a", nowMs: 1000).ok)
    }

    func testTailnetPeerMustMatchPairedNode() async {
        let phoneIP = "100.100.1.2", attackerIP = "100.100.9.9", macIP = "100.100.1.1"
        let whois = HubFakeWhois(nodes: [phoneIP: TailscaleNode(id: "nPHONE", name: "iphone"), attackerIP: TailscaleNode(id: "nOTHER", name: "laptop")])
        let (core, _) = makeCore(whois: whois)
        await core.setBound([macIP], port: 47822); await core.addAllowedHost("127.0.0.1")
        let (status, tokenOpt) = await safePair(core, addr: phoneIP)
        XCTAssertEqual(status, 200)
        let token = tokenOpt ?? ""
        XCTAssertEqual(core.devices.list().first?.node, "nPHONE")
        var r = await drain(await core.handle(authed("GET", "/api/status", token: token, addr: phoneIP)))
        XCTAssertEqual(r.status, 200)
        // the right token from another tailnet node is refused
        r = await drain(await core.handle(authed("GET", "/api/status", token: token, addr: attackerIP)))
        XCTAssertEqual(r.status, 403)
        XCTAssertEqual(r.json?["error"]?.string, "peer_mismatch")
        // Tailscale cannot say who it is: refused
        r = await drain(await core.handle(authed("GET", "/api/status", token: token, addr: "100.100.7.7")))
        XCTAssertEqual(r.status, 403)
    }

    func testTailnetPairingNeedsWhois() async {
        let (core, _) = makeCore(whois: nil)
        let r = await safePair(core, addr: "100.100.1.2")
        XCTAssertEqual(r.status, 403)
    }

    func testWhoisParser() throws {
        let j = try JSONValue.parse(Data(#"{"Node":{"StableID":"nABC","ComputedName":"iphone","Name":"iphone.ts.net."},"UserProfile":{"LoginName":"a@b.c"}}"#.utf8))
        XCTAssertEqual(TailscaleWhoisParser.parse(j), TailscaleNode(id: "nABC", name: "iphone", login: "a@b.c"))
        XCTAssertNil(TailscaleWhoisParser.parse(.object([:])))
    }

    // MARK: HTTP, store, router

    func testHTTPParseAndRoundTrip() async {
        let raw = "POST /api/pair HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}"
        guard case .request(let req) = HubHTTP.parse(Data(raw.utf8), remoteAddress: "127.0.0.1") else { return XCTFail() }
        XCTAssertEqual(req.method, "POST"); XCTAssertEqual(req.path, "/api/pair"); XCTAssertEqual(req.body, Data("{}".utf8))
        guard case .needMore = HubHTTP.parse(Data("POST /a HTTP/1.1\r\nContent-Length: 5\r\n\r\nab".utf8), remoteAddress: "x") else { return XCTFail() }
        guard case .needMore = HubHTTP.parse(Data("GET /a HT".utf8), remoteAddress: "x") else { return XCTFail() }
        guard case .reject(let s, _) = HubHTTP.parse(Data("POST /a HTTP/1.1\r\nContent-Length: 70000\r\n\r\n".utf8), remoteAddress: "x") else { return XCTFail() }
        XCTAssertEqual(s, 413)
        guard case .reject(let s2, _) = HubHTTP.parse(Data("POST /a HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n".utf8), remoteAddress: "x") else { return XCTFail() }
        XCTAssertEqual(s2, 411)
        guard case .reject(let s3, _) = HubHTTP.parse(Data(String(repeating: "a", count: 9000).utf8), remoteAddress: "x") else { return XCTFail() }
        XCTAssertEqual(s3, 431)
        guard case .request(let q) = HubHTTP.parse(Data("GET /api/control/stats?target=pc%2D1&x HTTP/1.1\r\n\r\n".utf8), remoteAddress: "x") else { return XCTFail() }
        XCTAssertEqual(q.query["target"], "pc-1"); XCTAssertEqual(q.path, "/api/control/stats")
        let out = String(decoding: HubHTTP.serialize(status: 429, body: HubJSON.error(.rateLimited), headers: ["retry-after": "60"]), as: UTF8.self)
        XCTAssertTrue(out.hasPrefix("HTTP/1.1 429 Too Many Requests\r\n"))
        XCTAssertTrue(out.contains("retry-after: 60\r\n"))
        XCTAssertTrue(out.hasSuffix("{\"error\":\"rate_limited\"}"))
        let streamHead = String(decoding: HubHTTP.streamHead(), as: UTF8.self)
        XCTAssertTrue(streamHead.contains("application/x-ndjson"))
    }

    func testDeviceStorePersistsInNodeFormat() throws {
        let dir = tempDir("hubstore"); let file = dir.appendingPathComponent("brain/devices.json")
        let s = HubDeviceStore(fileURL: file)
        let d = s.add(name: "My phone", nowMs: 7)
        let text = try String(contentsOf: file)
        XCTAssertTrue(text.contains(HubDeviceStore.hash(d.token)))
        XCTAssertFalse(text.contains(d.token))
        let again = HubDeviceStore(fileURL: file)
        XCTAssertEqual(again.verify(d.token)?.name, "My phone")
        XCTAssertNil(again.verify("short"))
        XCTAssertTrue(again.remove(d.id))
        XCTAssertNil(HubDeviceStore(fileURL: file).verify(d.token))
    }

    func testRouterModelUsesCloudThenLocalAndNeverHome() async throws {
        let cloud = FakeBrain(id: "claude-cli", kind: .cloud, outcomes: [.fail(BrainError.unavailable("not logged in"))])
        let local = FakeBrain(id: "ollama", outcomes: [.tokens(["from ", "local"])])
        let router = HubRouterFactory.make(cloud: cloud, local: local, localEnabled: true)
        let hasHome = await router.hasBrain(.home)
        XCTAssertFalse(hasHome)
        let model = RouterHubModel(router: router, name: "claude")
        let text = try await collect(model.stream(messages: [.user("hi")], deviceID: "d")).joined()
        XCTAssertEqual(text, "from local")      // cloud failed before any text, so local answered cleanly
        // local disabled: no local brain at all
        let noLocal = HubRouterFactory.make(cloud: cloud, local: local, localEnabled: false)
        let hasLocal = await noLocal.hasBrain(.local)
        XCTAssertFalse(hasLocal)
        // a failure after text cannot be continued
        let flaky = FakeBrain(id: "c", kind: .cloud, outcomes: [.partialThenFail(["par"], BrainError.timeout)])
        let m2 = RouterHubModel(router: HubRouterFactory.make(cloud: flaky, local: local, localEnabled: true))
        do { _ = try await collect(m2.stream(messages: [.user("hi")], deviceID: "d")); XCTFail("expected failure") }
        catch { XCTAssertEqual(error as? HubModelError, .restartedAfterOutput) }
    }
}

final class HubBox<T>: @unchecked Sendable {
    private let lock = NSLock(); private var v: T?
    var value: T? { get { lock.lock(); defer { lock.unlock() }; return v } set { lock.lock(); v = newValue; lock.unlock() } }
}
