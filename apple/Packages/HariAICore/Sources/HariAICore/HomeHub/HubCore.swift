// Built by Hari - MIT License
import Foundation

// MARK: - What the app plugs in

public struct HubTarget: Sendable, Equatable {
    public var id: String          // "hub" for this Mac, otherwise a paired device id such as "pc"
    public var name: String
    public var kind: String        // "hub" | "pc"
    public var online: Bool
    public var apps: [String]      // apps `open_app` may start on that target
    public init(id: String, name: String, kind: String, online: Bool, apps: [String] = []) {
        self.id = id; self.name = name; self.kind = kind; self.online = online; self.apps = apps
    }
}

public struct HubGameModeState: Sendable, Equatable {
    public var active: Bool
    public var since: String?
    public init(active: Bool, since: String? = nil) { self.active = active; self.since = since }
}

public enum HubControlError: Error, Sendable, Equatable { case unknownTarget, unreachable, unsupported, refused }

/// Answer of the host's dock handler (`/api/control/dock/...`). The Core adds auth, peer check, rate limit and audit.
public enum HubDockReply: Sendable, Equatable { case ok(JSONValue), badRequest, notFound }

/// The hub app implements this. The Core never touches the system itself.
public protocol HubHost: Sendable {
    /// False when HariAI is closing. A closed app answers nothing at all.
    func isAppOpen() async -> Bool
    /// This Mac's Game Mode (PC Manager's flag or the full-screen check). Chat is refused while it is on.
    func isGameMode() async -> Bool
    var appVersion: String { get }
    /// Role and display name for the unauthenticated `GET /api/hello` discovery hint. Default: standalone, no name.
    func helloInfo() async -> HubHelloInfo
    /// Advertised in the capabilities answer, for example "memory", "notes", "settings", "brain", "voice".
    func features() async -> [String]
    func controlTargets() async -> [HubTarget]
    func stats(target: String) async throws -> JSONValue
    func gameModeState(target: String) async throws -> HubGameModeState
    func setGameMode(target: String, active: Bool) async throws
    func openApp(target: String, app: String) async throws
    /// Dock settings and screen: `GET dock/state`, `POST dock/screen`, `POST dock/settings`. `route` is the part after `dock/`.
    /// Default: unsupported (501). The dock module implements it (DockControl in HariAIDock).
    func dockControl(method: String, route: String, body: JSONValue) async throws -> HubDockReply
    /// One line per `stats`, `game_mode` and `open_app` call (home-brain.md, same as the Node hub): the app appends it to
    /// actions.log. `action` is `system_stats`, `game_mode` or `open_app`; `target` is the target id, `on`/`off`, or the
    /// app name; `result` is `ok`, `error` or `denied`. Prompts and chat are never logged.
    func audit(action: String, target: String, result: String, deviceID: String) async
}

extension HubHost {
    public func helloInfo() async -> HubHelloInfo { HubHelloInfo() }
    public func audit(action: String, target: String, result: String, deviceID: String) async {}
    public func features() async -> [String] { ["brain"] }
    public func controlTargets() async -> [HubTarget] { [] }
    public func stats(target: String) async throws -> JSONValue { throw HubControlError.unsupported }
    public func gameModeState(target: String) async throws -> HubGameModeState { throw HubControlError.unsupported }
    public func setGameMode(target: String, active: Bool) async throws { throw HubControlError.unsupported }
    public func openApp(target: String, app: String) async throws { throw HubControlError.unsupported }
    public func dockControl(method: String, route: String, body: JSONValue) async throws -> HubDockReply { throw HubControlError.unsupported }
}

/// The brain behind the hub. In the app this is `RouterHubModel` (the router: Claude via `claude -p`, local model if enabled).
public protocol HubModel: Sendable {
    /// Shown in `/api/status` and the capabilities answer. nil if unknown.
    var name: String? { get }
    func stream(messages: [ChatMessage], deviceID: String) -> AsyncThrowingStream<String, Error>
}

// MARK: - Request and response (transport neutral)

public struct HubRequest: Sendable {
    public var method: String
    public var path: String
    public var query: [String: String]
    public var headers: [String: String]   // lower-case names
    public var body: Data
    public var remoteAddress: String

    public init(method: String, path: String, query: [String: String] = [:], headers: [String: String] = [:],
                body: Data = Data(), remoteAddress: String = "127.0.0.1") {
        self.method = method; self.path = path; self.query = query
        self.headers = Dictionary(uniqueKeysWithValues: headers.map { ($0.key.lowercased(), $0.value) })
        self.body = body; self.remoteAddress = remoteAddress
    }
}

public enum HubResponse: Sendable {
    case json(status: Int, body: JSONValue, headers: [String: String])
    /// NDJSON lines (each already ends with a newline). Ends after one `done` or `error` line.
    case stream(AsyncStream<String>)
    /// Close the connection without an answer (sources that must not even learn the hub exists).
    case drop

    static func json(_ status: Int, _ body: JSONValue, headers: [String: String] = [:]) -> HubResponse {
        .json(status: status, body: body, headers: headers)
    }
    static func error(_ status: Int, _ code: HubErrorCode, headers: [String: String] = [:]) -> HubResponse {
        .json(status: status, body: HubJSON.error(code), headers: headers)
    }
}

public struct HubConfig: Sendable {
    public var lanMode = false
    /// Host header allow-list (Tailscale name and bound addresses). Empty means no check.
    public var allowedHosts: [String] = []
    /// Tailnet peers must come through `tailscale serve` HTTPS (what the Node PC server wants for the browser page).
    /// The Mac hub serves native apps over the tailnet, which WireGuard already encrypts, so this is off by default.
    public var httpsRequiredForTailnet = false
    public var chatPerMinute = HubLimits.chatPerMinute
    public var pairPerMinute = HubLimits.pairPerMinute
    public var controlPerMinute = HubLimits.controlPerMinute
    public var maxStreams = HubLimits.maxStreams
    /// Over the tailnet, ask Tailscale who the peer is and require it to be the node the device paired from.
    public var requirePeerIdentity = true
    /// The plain 6-digit-code pairing of the Node server's `/api/pair`. Off: the hub pairs only by commit-then-reveal.
    public var legacyCodePairing = false
    public init() {}
}

// MARK: - The hub

/// All hub rules in one place, with no sockets: paired devices only, rate limits, refusals (HariAI closed, Game Mode),
/// request validation, token streaming, capabilities and hub control. The Network.framework listener (HubListener)
/// and the tests both call `handle`.
public actor HubCore {
    private let host: HubHost
    private let model: HubModel
    public nonisolated let devices: HubDeviceStore
    private let config: HubConfig
    private let clock: @Sendable () -> Int
    private let whois: TailscaleWhois?
    private let pairingSessions = HubPairing()

    private var chatLimiter: HubRateLimiter
    private var pairLimiter: HubRateLimiter
    private var pairGlobalLimiter: HubRateLimiter
    private var controlLimiter: HubRateLimiter
    private var helloLimiter = HubRateLimiter(max: HubHello.perMinute)
    private var pairing: (code: String, expires: Int, tries: Int)?
    private var streams = 0
    private var bound: [String] = []
    private var hosts: Set<String>

    public init(host: HubHost, model: HubModel, devices: HubDeviceStore = HubDeviceStore(), config: HubConfig = HubConfig(),
                whois: TailscaleWhois? = nil,
                clock: @escaping @Sendable () -> Int = { Int(Date().timeIntervalSince1970 * 1000) }) {
        self.whois = whois
        self.host = host; self.model = model; self.devices = devices; self.config = config; self.clock = clock
        chatLimiter = HubRateLimiter(max: config.chatPerMinute)
        pairLimiter = HubRateLimiter(max: config.pairPerMinute)
        pairGlobalLimiter = HubRateLimiter(max: config.pairPerMinute * 5)   // behind tailscale serve all phones share an address
        controlLimiter = HubRateLimiter(max: config.controlPerMinute)
        hosts = Set(config.allowedHosts.map { $0.lowercased() })
    }

    // MARK: pairing

    /// Shows a 6-digit code, valid 2 minutes, one use, burned after 5 wrong tries.
    public func startPairing(ttlMs: Int = HubLimits.pairingTTLms) -> (code: String, expiresAt: Int) {
        let code = String(format: "%06d", Int.random(in: 0..<1_000_000))
        pairing = (code, clock() + ttlMs, 0)
        return (code, clock() + ttlMs)
    }

    public func cancelPairing() { pairing = nil; Task { await pairingSessions.close() } }

    /// Safe pairing window (commit-then-reveal). `onCode` shows the 6 digits on the hub; `approve` returns the digits the
    /// person read off the phone (nil declines). One attempt per window.
    public func openPairing(ttlMs: Int = HubLimits.pairingTTLms, onCode: @escaping @Sendable (String) -> Void,
                            approve: @escaping @Sendable (String) async -> String?) async {
        await pairingSessions.open(onCode: onCode, approve: approve, expires: clock() + ttlMs)
    }
    public func unpair(_ id: String) -> Bool { devices.remove(id) }

    /// Called by the listener once it is bound, so addresses are allowed and recognised.
    public func setBound(_ addresses: [String], port: UInt16) {
        bound = addresses
        for a in addresses { hosts.insert(a.lowercased()); hosts.insert("\(a):\(port)".lowercased()) }
    }

    public func addAllowedHost(_ h: String) { hosts.insert(h.lowercased()) }

    private func tryPair(code: String?, name: String?) -> (id: String, token: String)? {
        guard var p = pairing else { return nil }
        if clock() > p.expires { pairing = nil; return nil }
        p.tries += 1
        let given = code ?? ""
        let ok = given.utf8.count == 6 && HubDeviceStore.constantTimeEqual(Array(given.utf8), Array(p.code.utf8))
        if !ok {
            pairing = p.tries >= HubLimits.pairingMaxTries ? nil : p
            return nil
        }
        pairing = nil   // one device per code
        return devices.add(name: name, nowMs: clock())
    }

    // MARK: refusals

    /// `gameModeApplies` is false for capabilities and hub control, so a phone can still turn Game Mode off.
    private func refusal(gameModeApplies: Bool = true) async -> HubErrorCode? {
        if !(await host.isAppOpen()) { return .appClosed }
        if gameModeApplies, await host.isGameMode() { return .gameMode }
        return nil
    }

    // MARK: entry point

    public func handle(_ req: HubRequest) async -> HubResponse {
        if req.path == "/api/hello" { return await hello(req) }
        switch HubAddress.classify(req.remoteAddress, bound: bound, lanMode: config.lanMode,
                                   httpsRequiredForTailnet: config.httpsRequiredForTailnet) {
        case .refuse: return .drop
        case .httpsRequired: return .error(421, .httpsRequired)
        case .serve, .lan: break
        }
        if !hosts.isEmpty {
            let raw = (req.headers["host"] ?? "").lowercased()
            let noPort = raw.replacingOccurrences(of: #":\d+$"#, with: "", options: .regularExpression)
            if !hosts.contains(raw) && !hosts.contains(noPort) { return .error(421, .badHost) }
        }
        guard req.path.hasPrefix("/api/") else { return .error(404, .notFound) }
        let a = HubAddress.stripV6(req.remoteAddress)
        let tailnetPeer = Tailscale.isTailscaleIP(a) && !bound.contains(a)
        return await api(req, tailnetPeer: tailnetPeer)
    }

    /// Unauthenticated discovery hint. Only a tailnet peer may ask (a LAN peer only with LAN mode on); everyone else gets nothing.
    private func hello(_ req: HubRequest) async -> HubResponse {
        let a = HubAddress.stripV6(req.remoteAddress)
        guard Tailscale.isTailscaleIP(a) || HubHostPolicy.isTailscaleIPv6(a) || (config.lanMode && Tailscale.isPrivateLAN(a)) else { return .drop }
        guard req.method == "GET" else { return .error(404, .notFound) }
        guard helloLimiter.take(a, nowMs: clock()).ok else { return .error(429, .rateLimited) }
        if let w = whois, Tailscale.isTailscaleIP(a), let node = await w.whois(ip: a) {
            await host.audit(action: "hello", target: "", result: "ok", deviceID: node.name)   // who asked, by Tailscale name
        }
        let pairingOpen = pairing.map { clock() <= $0.expires } ?? false
        let open = await pairingSessions.isOpen(now: clock()) || pairingOpen
        return .json(200, HubHello.reply(await host.helloInfo(), pairingOpen: open))
    }

    private func api(_ req: HubRequest, tailnetPeer: Bool) async -> HubResponse {
        let isControlish = req.path == "/api/caps" || req.path.hasPrefix("/api/control/")
        if let r = await refusal(gameModeApplies: !isControlish) { return .error(503, r) }

        if req.method == "POST", req.path.hasPrefix("/api/pair/") {
            return await safePair(req, tailnetPeer: tailnetPeer)
        }
        if req.path == "/api/pair" && req.method == "POST" {
            if !config.legacyCodePairing { return .error(404, .notFound) }
            // Behind `tailscale serve` every phone shares one address, so pairing attempts are also counted globally.
            if !pairAllowed(req) { return .error(429, .rateLimited) }
            let body: JSONValue
            switch Self.parseBody(req) { case .success(let v): body = v; case .failure(let e): return .error(400, e) }
            if let d = tryPair(code: body["code"]?.string, name: body["name"]?.string) {
                return .json(200, .object(["token": .string(d.token), "id": .string(d.id)]))
            }
            return .error(403, .badCode)
        }

        guard let auth = req.headers["authorization"], auth.hasPrefix("Bearer "),
              let dev = devices.verify(String(auth.dropFirst(7))) else { return .error(401, .notPaired) }
        // A tailnet peer must be the Tailscale node the device paired from (a stolen token alone is not enough).
        if tailnetPeer && config.requirePeerIdentity {
            guard let w = whois, let node = await w.whois(ip: HubAddress.stripV6(req.remoteAddress)),
                  let paired = dev.node, paired == node.id else { return .error(403, .peerMismatch) }
        }

        switch (req.method, req.path) {
        case ("GET", "/api/status"):
            return .json(200, .object(["ok": .bool(true), "device": .string(dev.name), "model": model.name.map { .string($0) } ?? .null]))
        case ("GET", "/api/caps"):
            return .json(200, await capabilities())
        case ("POST", "/api/chat"):
            return await chat(req, dev)
        default:
            if req.path.hasPrefix("/api/control/") { return await control(req, dev) }
            return .error(404, .notFound)
        }
    }

    // MARK: commit-then-reveal pairing

    /// The per-address bucket is checked first; the global bucket is charged only for requests that passed it, so one noisy
    /// device cannot use up everybody's pairing allowance.
    private func pairAllowed(_ req: HubRequest) -> Bool {
        guard pairLimiter.take(HubAddress.stripV6(req.remoteAddress), nowMs: clock()).ok else { return false }
        return pairGlobalLimiter.take("all", nowMs: clock()).ok
    }

    private func safePair(_ req: HubRequest, tailnetPeer: Bool) async -> HubResponse {
        if !pairAllowed(req) { return .error(429, .rateLimited) }
        let body: JSONValue
        switch Self.parseBody(req) { case .success(let v): body = v; case .failure(let e): return .error(e == .tooLarge ? 413 : 400, e) }
        func b64(_ k: String) -> Data? { body[k]?.string.flatMap { Data(base64Encoded: $0) } }
        switch req.path {
        case "/api/pair/commit":
            guard let c = b64("c") else { return .error(400, .badRequest) }
            guard let r = await pairingSessions.commit(c, now: clock()) else { return .error(403, .pairingClosed) }
            return .json(200, .object(["sid": .string(r.sid), "eph": .string(r.eph.base64EncodedString()), "n": .string(r.n.base64EncodedString())]))
        case "/api/pair/reveal":
            guard let sid = body["sid"]?.string, let e = b64("eph"), let n = b64("n") else { return .error(400, .badRequest) }
            guard await pairingSessions.reveal(sid: sid, ephI: e, nI: n, now: clock()) else { return .error(403, .badCode) }
            return .json(200, .object(["ok": .bool(true)]))
        case "/api/pair/confirm":
            guard let sid = body["sid"]?.string, let typed = body["code"]?.string else { return .error(400, .badRequest) }
            var node: String?
            if tailnetPeer {
                // Remember which Tailscale node this device is; refuse to pair a peer Tailscale cannot name.
                guard let w = whois, let n = await w.whois(ip: HubAddress.stripV6(req.remoteAddress)) else { return .error(403, .peerMismatch) }
                node = n.id
            }
            guard let token = await pairingSessions.confirm(sid: sid, typed: typed, now: clock()) else { return .error(403, .badCode) }
            let id = devices.addDerived(token: token, name: body["name"]?.string, node: node, nowMs: clock())
            return .json(200, .object(["id": .string(id)]))
        default:
            return .error(404, .notFound)
        }
    }

    // MARK: capabilities

    /// What the hub offers (`caps-r` in the spec, plus a `control` block). Safe to call while Game Mode is on:
    /// then `brain.serving` is false and `game_mode` is true.
    public func capabilities() async -> JSONValue {
        let open = await host.isAppOpen()
        let game = await host.isGameMode()
        let name = model.name
        let features = await host.features()
        return .object([
            "spec": .number(1), "role": .string("hub"), "app_version": .string(host.appVersion),
            "brain": .object(["serving": .bool(open && !game && name != nil),
                              "models": .array(name.map { [.string($0)] } ?? []),
                              "busy": .bool(streams >= config.maxStreams)]),
            "game_mode": .bool(game),
            "features": .array(features.map { .string($0) }),
            "control": .object(["version": .number(1),
                                "endpoints": .array(["targets", "stats", "game_mode", "open_app"].map { .string($0) })]),
            "limits": .object(["chat_per_minute": .number(Double(config.chatPerMinute)),
                               "max_messages": .number(Double(HubLimits.maxMessages)),
                               "max_text": .number(Double(HubLimits.maxText))]),
        ])
    }

    // MARK: chat

    private static func parseBody(_ req: HubRequest) -> Result<JSONValue, HubErrorCode> {
        if req.body.count > HubLimits.maxBody { return .failure(.tooLarge) }
        if req.body.isEmpty { return .success(.object([:])) }
        guard let v = try? JSONValue.parse(req.body) else { return .failure(.badJSON) }
        return .success(v)
    }

    private func chat(_ req: HubRequest, _ dev: HubDevice) async -> HubResponse {
        let lim = chatLimiter.take(dev.id, nowMs: clock())
        if !lim.ok { return .error(429, .rateLimited, headers: ["retry-after": String((lim.retryAfterMs + 999) / 1000)]) }
        if streams >= config.maxStreams { return .error(429, .busy, headers: ["retry-after": "5"]) }
        let body: JSONValue
        switch Self.parseBody(req) {
        case .success(let v): body = v
        case .failure(let e): return .error(e == .tooLarge ? 413 : 400, e)
        }
        guard let messages = HubValidation.messages(body["messages"]) else { return .error(400, .badMessages) }
        streams += 1
        let model = self.model
        let deviceID = dev.id
        return .stream(AsyncStream<String> { cont in
            let task = Task { [weak self] in
                await self?.pump(model, messages, deviceID, cont)
            }
            cont.onTermination = { _ in task.cancel() }
        })
    }

    private func endStream() { streams = max(0, streams - 1) }

    /// Streams tokens. Re-checks the refusals for every token, so Game Mode or a closing app cuts a stream at once.
    private func pump(_ model: HubModel, _ messages: [ChatMessage], _ deviceID: String,
                      _ out: AsyncStream<String>.Continuation) async {
        defer { out.finish() }
        do {
            for try await tok in model.stream(messages: messages, deviceID: deviceID) {
                if Task.isCancelled { endStream(); return }
                if let r = await refusal() { out.yield(HubFraming.error(r)); endStream(); return }
                out.yield(HubFraming.token(tok))
            }
            if !Task.isCancelled { out.yield(HubFraming.done) }
        } catch {
            if !Task.isCancelled { out.yield(HubFraming.error(.modelError)) }
        }
        endStream()
    }

    public var activeStreams: Int { streams }

    // MARK: hub control (spec proposal)

    private static func auditResult(_ e: Error) -> String { (e as? HubControlError) == .refused ? "denied" : "error" }

    /// Dock routes sit behind the same gate as every other control route (paired token, peer match, 30/min), and each is audited.
    private func dockRoute(_ req: HubRequest, route: String, body: JSONValue, dev: HubDevice) async -> HubResponse {
        let known: [String: String] = ["GET state": "dock_state", "POST screen": "dock_screen", "POST settings": "dock_settings"]
        guard let action = known["\(req.method) \(route)"] else { return .error(404, .notFound) }
        do {
            let reply = try await host.dockControl(method: req.method, route: route, body: body)
            switch reply {
            case .ok(let v):
                await host.audit(action: action, target: route, result: "ok", deviceID: dev.id)
                return .json(200, v)
            case .badRequest:
                await host.audit(action: action, target: route, result: "error", deviceID: dev.id)
                return .error(400, .badRequest)
            case .notFound:
                return .error(404, .notFound)
            }
        } catch let e as HubControlError {
            await host.audit(action: action, target: route, result: Self.auditResult(e), deviceID: dev.id)
            switch e {
            case .unknownTarget: return .error(404, .unknownTarget)
            case .unreachable: return .error(502, .targetUnreachable)
            case .unsupported: return .error(501, .unsupported)
            case .refused: return .error(403, .refused)
            }
        } catch {
            await host.audit(action: action, target: route, result: "error", deviceID: dev.id)
            return .error(500, .serverError)
        }
    }

    private func control(_ req: HubRequest, _ dev: HubDevice) async -> HubResponse {
        let lim = controlLimiter.take(dev.id, nowMs: clock())
        if !lim.ok { return .error(429, .rateLimited, headers: ["retry-after": String((lim.retryAfterMs + 999) / 1000)]) }
        let route = String(req.path.dropFirst("/api/control/".count))
        let body: JSONValue
        if req.method == "POST" {
            switch Self.parseBody(req) { case .success(let v): body = v; case .failure(let e): return .error(e == .tooLarge ? 413 : 400, e) }
        } else { body = .object([:]) }

        if route.hasPrefix("dock/") { return await dockRoute(req, route: String(route.dropFirst(5)), body: body, dev: dev) }
        do {
            switch (req.method, route) {
            case ("GET", "targets"):
                let t = await host.controlTargets()
                return .json(200, .object(["targets": .array(t.map {
                    .object(["id": .string($0.id), "name": .string($0.name), "kind": .string($0.kind),
                             "online": .bool($0.online), "apps": .array($0.apps.map { .string($0) })])
                })]))
            case ("GET", "stats"):
                let id = req.query["target"] ?? "hub"
                guard HubValidation.isSimpleName(id) else { return .error(400, .badRequest) }
                let s: JSONValue
                do { s = try await host.stats(target: id) }
                catch { await host.audit(action: "system_stats", target: id, result: Self.auditResult(error), deviceID: dev.id); throw error }
                await host.audit(action: "system_stats", target: id, result: "ok", deviceID: dev.id)
                return .json(200, .object(["target": .string(id), "stats": s]))
            case ("GET", "game_mode"):
                let id = req.query["target"] ?? "hub"
                guard HubValidation.isSimpleName(id) else { return .error(400, .badRequest) }
                let g = try await host.gameModeState(target: id)
                var o: [String: JSONValue] = ["target": .string(id), "active": .bool(g.active)]
                if let s = g.since { o["since"] = .string(s) }
                return .json(200, .object(o))
            case ("POST", "game_mode"):
                guard let id = body["target"]?.string ?? Optional("hub"), HubValidation.isSimpleName(id),
                      let active = body["active"]?.bool else { return .error(400, .badRequest) }
                do { try await host.setGameMode(target: id, active: active) }
                catch { await host.audit(action: "game_mode", target: active ? "on" : "off", result: Self.auditResult(error), deviceID: dev.id); throw error }
                await host.audit(action: "game_mode", target: active ? "on" : "off", result: "ok", deviceID: dev.id)
                return .json(200, .object(["ok": .bool(true), "target": .string(id), "active": .bool(active)]))
            case ("POST", "open_app"):
                guard let id = body["target"]?.string, HubValidation.isSimpleName(id),
                      let app = body["app"]?.string, HubValidation.isSimpleName(app) else { return .error(400, .badRequest) }
                // Only apps the target itself lists may be started; the phone cannot name arbitrary programs.
                let targets = await host.controlTargets()
                guard let t = targets.first(where: { $0.id == id }) else {
                    await host.audit(action: "open_app", target: app, result: "error", deviceID: dev.id)
                    return .error(404, .unknownTarget)
                }
                guard t.apps.contains(app) else {
                    await host.audit(action: "open_app", target: app, result: "denied", deviceID: dev.id)
                    return .error(403, .appNotAllowed)
                }
                do { try await host.openApp(target: id, app: app) }
                catch { await host.audit(action: "open_app", target: app, result: Self.auditResult(error), deviceID: dev.id); throw error }
                await host.audit(action: "open_app", target: app, result: "ok", deviceID: dev.id)
                return .json(200, .object(["ok": .bool(true), "target": .string(id), "app": .string(app)]))
            default:
                return .error(404, .notFound)
            }
        } catch let e as HubControlError {
            switch e {
            case .unknownTarget: return .error(404, .unknownTarget)
            case .unreachable: return .error(502, .targetUnreachable)
            case .unsupported: return .error(501, .unsupported)
            case .refused: return .error(403, .refused)
            }
        } catch {
            return .error(500, .serverError)
        }
    }
}
