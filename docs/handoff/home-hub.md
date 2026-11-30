<!-- Built by Hari - MIT License -->
# Home hub server (Mac mini answers the gaming PC and the iPhone)

Code: `apple/Packages/HariAICore/Sources/HariAICore/HomeHub/`. Tests: `Tests/HariAICoreTests/HubTests.swift` (+ `HubVectors.swift`, generated).
Windows: `swift build` passes, `swift test` 96 tests, 0 failures (78 earlier + 18 hub). Not compiled on Windows: `HubListener.swift` (`#if canImport(Network)`), `CLITailscaleWhois` and `HubRouterFactory.macDefault` (`#if os(macOS)`).

## What it does
- **HubCore** (portable actor, no sockets): paired devices only, per-device token rate limits (20 chats/min, 30 control calls/min, pairing 10/min), 2 streams at once, request validation, NDJSON streaming, refusals checked before the call and for every token (`app_closed`, `game_mode`), capabilities, hub control. Same limits, error names and order of checks as the Node server `win/services/brain`; 48 request/response vectors generated from the real Node server must match (`gen-hub-vectors.js`, run `node gen-hub-vectors.js <win/services/brain> > HubVectors.swift`).
- **HubListener** (Mac only): NWListener bound to the Mac's Tailscale address only (private LAN addresses only with LAN mode; never a wildcard; Tailscale not running = hub does not start). One HTTP request per connection, `HubHTTP` parses it (64 KB body, 8 KB headers).
- **Brain behind it**: `RouterHubModel` over `BrainRouter` built by `HubRouterFactory` (cloud = logged-in `claude -p`, local only when `localEnabled`, never `.home`). If the first brain fails before any text, the next answers cleanly; after text it ends with `model_error`.
- **Pairing (safe, default)**: commit-then-reveal, same exchange as the sync protocol. `openPairing(onCode:approve:)`, then phone calls `POST /api/pair/commit {c}`, `/api/pair/reveal {sid,eph,n}`, `/api/pair/confirm {sid,code,name}`. Both screens show the same 6 digits, both people type them; one attempt per window; the device token is derived from the key exchange (never sent). The Node server's plain code `/api/pair` exists only with `legacyCodePairing = true` (used by the vector tests); the Node brain server should move to the commit-reveal flow.
- **Tailscale identity**: for a request from a tailnet peer, `TailscaleWhois` (`tailscale whois --json <ip>`) must name the same node the device paired from, else `403 peer_mismatch`; if whois cannot answer, refused. Devices paired before this (no node recorded) must re-pair. Loopback and the Mac's own address skip the check (this is the `tailscale serve` path, where Tailscale identity headers would be the next step).
- **Endpoints** (Bearer token): `GET /api/status`, `GET /api/caps` (spec `caps-r` plus `control` and `limits`), `POST /api/chat`. Hub control (spec proposal, not in the kit spec yet): `GET /api/control/targets`, `GET /api/control/stats?target=`, `GET|POST /api/control/game_mode`, `POST /api/control/open_app {target,app}`. Targets are `hub` and paired PCs; `open_app` only starts apps the target lists; the model never calls control (rule 5 of home-brain.md holds). Caps and control still answer during Game Mode (so the phone can end it); chat and status are refused.
- Add the hub-control endpoints and `GET /api/caps` to the kit spec (home-brain.md / local-api.md) before freezing.

## Mac build steps
1. `cd apple/Packages/HariAICore && swift build && swift test` (expect 96 + the trash test).
2. In the app: implement `HubHost` (app open, Game Mode, `features`, targets, stats, game mode, open app via the paired PC's local API / sync session), build `HubCore(host:model:devices:whois:)` with `HubDeviceStore(fileURL: <AppSupport>/brain/devices.json)`, `RouterHubModel(router: HubRouterFactory.macDefault(localEnabled: false))` and `CLITailscaleWhois()`, then `HubListener(core:).start()` when Settings "Devices" is on and HariAI is open; `stop()` when it closes. Call `core.addAllowedHost("<mac>.<tailnet>.ts.net")` for the Host check.
3. Sandbox entitlements if the app is sandboxed: `com.apple.security.network.server`, `com.apple.security.network.client`.

## Permission prompts to expect
- macOS firewall: "Do you want the application HariAI to accept incoming network connections?" on first start. Allow.
- Claude login: the `claude` CLI must already be logged in as Hari (no key is stored). If it is not, the hub answers `model_error` and the router tries the local model only if enabled.
- No Local Network prompt on the Mac for this; the iPhone app gets one the first time it reaches the hub (Settings > Privacy > Local Network).
- Tailscale must be running on the Mac, the PC and the iPhone, same tailnet.

## Privacy note
Once `tailscale serve` HTTPS is used, machine names appear in public certificate transparency logs. Rename the tailnet machines to neutral names (no real name, no employer) before turning HTTPS on.

## 5-minute test (iPhone and PC ask the Mac)
1. Mac: open HariAI, turn on Devices. Confirm `lsof -iTCP:47822 -sTCP:LISTEN` shows only the 100.x address (and nothing on `*`).
2. Mac: Settings > Devices > Pair a device. It shows 6 digits.
3. PC (HariAI, Home brain): choose the Mac, type the digits the Mac shows; confirm the same digits appear on the PC and type them on the Mac. Repeat on the iPhone.
4. On each: ask "What is the capital of France?" Badge says Home, answer streams; check `actions.log` on the Mac shows nothing for prompts (they are not logged).
5. Mac: turn on Game Mode. Ask again from the phone: "paused" card. Phone: Game Mode control on the PC works while the Mac is paused. Turn it off.
6. Quit HariAI on the Mac: phone shows "open HariAI on your other device". Mac Terminal: `curl http://<mac tailscale ip>:47822/api/status` returns 401 (no token), never an answer.
7. Wrong digits at pairing: pairing is refused and no device is added.
