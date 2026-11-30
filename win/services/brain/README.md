<!-- Built by Hari - MIT License -->
# HariAI home brain + phone page

A paired device (a friend's phone, or a paired HariAI client) asks THIS machine's local model and gets the answer streamed back. Local only: no cloud, no accounts, no third-party requests.

## Rules (enforced in `index.js`, covered by tests)
- Exists only while HariAI is open (host calls `start()` / `stop()`); refuses with `app_closed` otherwise.
- Refused with `game_mode` while Game Mode is on, before and in the middle of a stream.
- Binds to the Tailscale IP only (`tailscale status --json`), plus the private LAN IP only when `lanMode` is on. Wildcard (`0.0.0.0`, `::`) is refused. If Tailscale is not running it does not start.
- Every `/api` call needs a device token. Tokens come from pairing: HariAI shows a 6-digit code (`startPairing()`, 2 minutes, one use, 5 wrong tries burn it); the phone types it. Only a SHA-256 of the token is stored (`<dataDir>/brain/devices.json`, owner-only). `unpair(id)` revokes.
- Rate limit 20 chats/min per device, 2 streams at once, 64 KB bodies, Host header allowlist, strict CSP.
- The model is injected: `{ name, stream({messages, signal, deviceId}) -> async iterable of strings }`.

## Wire format
`POST /api/pair {code, name}` -> `{token}`. `POST /api/chat` with `Authorization: Bearer <token>` and `{messages:[{role,content}]}` -> NDJSON lines `{token}` ... `{done:true}` or `{error:code}`.

## Phone setup (HTTPS is required for the phone microphone)
1. Install Tailscale on the PC and the phone, sign in to the same tailnet. Enable HTTPS certificates once in the Tailscale admin console (DNS page).
2. In HariAI: Settings, Devices, turn on Home brain.
3. Run `node win/services/brain/serve-helper.js` (it only reads status). It prints the exact command, e.g. `tailscale serve --bg --https=443 http://100.x.y.z:47822`, and the HTTPS address. Run that command once.
4. On the phone open the HTTPS address, choose "Pair a phone" in HariAI, type the code. Then Share > Add to Home Screen to install it.
5. Turn off: `tailscale serve --https=443 off`, or just close HariAI.

No Tailscale (friends): turn on LAN mode; the phone page is then plain HTTP on the home network, so typing works but the browser may block the microphone.

## Host integration needs (not done here, files are out of scope)
- Settings UI: "Home brain" switch, "Pair a phone" (show code), paired-devices list with Unpair, LAN mode switch.
- Wire `gameMode` to PC Manager's Game Mode API, `appOpen` to app lifecycle, `model` to the local model runner.
- Add `services/brain/test/brain.test.js` to the `npm test` script; locale strings for the UI above.

Tests: `node --test services/brain/test/brain.test.js`

## Pairing and peer identity
- Pairing is commit-then-reveal: `srv.openPairing({ onCode, approve })`; the phone calls `POST /api/pair/commit {c}`, `/api/pair/reveal {sid,eph,n}`, `/api/pair/confirm {sid,code,name}`. Both screens show the same 6 digits and the person confirms on both. One attempt per window. The device token is derived from the key exchange (never sent) and stored hashed. Same exchange as the Swift hub (`HubPairing.swift`).
- The plain 6-digit `POST /api/pair` (`startPairing()`) answers 404 unless `legacyCodePairing: true`.
- A request from a tailnet peer must come from the Tailscale node recorded at pairing (`tailscale whois --json <ip>`), else `403 peer_mismatch`. Devices paired before this have no node and must re-pair. Loopback (the `tailscale serve` path) skips the check. `requirePeerIdentity: false` turns it off.
- `test/fixtures/` holds the Swift hub vectors and their generator; the test regenerates the vectors from this server and asserts equality.
