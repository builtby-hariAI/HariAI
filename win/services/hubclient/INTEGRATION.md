<!-- Built by Hari - MIT License -->
# hubclient: merge notes

Client a PC uses when its setup profile says `role: "connected"` (device-roles: satellite). Files: `index.js` (facade), `client.js` (HTTP + NDJSON stream, timeouts, retry), `discover.js` (record + Tailscale status + whois), `router.js` (policy), `availability.js` (per-feature), `record.js`, `secrets.js`, `whois.js`, `errors.js`. Node built-ins only. Branch `feat/win-hub-client` (from `feat/win-integration`). Touches nothing outside `win/services/hubclient/`.

## Wire into the host (not done here)
1. `package.json` test script: add `services/hubclient/test/hubclient.test.js`.
2. Create once: `createHubClient({ dataDir, profile: () => setupProfile, localBrain, gameMode, deviceName, secrets })`.
   - `profile`: the `@hari/setup` v2 profile (uses `role`, `hub`, `transports`, `brain.localModelEnabled`, `gameMode.behavior`, `sync`).
   - `localBrain`: the PC's own model `{name, stream({messages, signal})}`, or null. Only used when `brain.localModelEnabled`.
   - `gameMode`: PC Manager's Game Mode or the full-screen check.
   - `secrets`: pass an Electron `safeStorage` (DPAPI) store `{get,set,delete}`; the default is an owner-only file.
3. Chat send handler: `const h = client.ask(messages, { userInitiated: true }); for await (const ev of h.events) ...; Stop button -> h.cancel()`. Events: `route`, `token`, `done`, `cancelled`, `interrupted`, `card`. Show the `via` ("answered by your Mac" or "by this PC"). Cards: `mac_offline` ("Mac is offline"), `mac_busy`, `mac_not_serving`, `pair_needed`, `add_tailscale`, `hub_identity_changed`, `paused_game_mode`; the card ids that exist in device-roles use the same names. Locale strings are still needed.
4. Settings, Devices: `pair({ code, hub: { tailscaleName | lanAddress, port } })`, `probe()` (state `online|offline|busy|not_serving|unpaired|no_tailscale|unverified`), `unpair()`. Probe only on demand.
5. UI gating: `availability({ hubState, cache })` gives memory, notes, assistant, game_mode, pc_manager, local_tools. Memory and notes read from the sync cache; they come from the hub via `services/sync` (use its `roles.js` when `feat/win-sync-roles` lands).

## Rules kept
- Loopback in tests only; no Ollama (mock models); no push; nothing starts by itself (no timers, no polling, `ask` throws unless `userInitiated === true`).
- Hub first. Hub offline, busy, not serving or failing before the first word: the PC's own brain only if enabled and Game Mode allows it, else the "Mac is offline" card. A stream that breaks after words is not replayed anywhere (`interrupted` with the partial text).
- Game Mode on this PC (decided by the lead): `pause` and `light` hold only the PC's LOCAL AI (and voice processing on the PC). Hub chat and the AI brain (cloud) stay allowed, since they do not use this GPU. Local AI is blocked unless `gameMode.behavior` is `ignore`.
- Fallback order comes from the profile's brain list: hub first, then `brain.primary`/`brain.fallback` (Hari's preset: home -> `claude-cli`), then `local` only if `localModelEnabled`. A brain the profile does not list is never used (tested). `claude-cli` reuses `electron/brains.js` ClaudeCliBrain (logged-in `claude -p`, `shell:false`, empty app-data cwd via `ensureEmptyCwd`, no API key); wrap it with `claudeFallback(brain, {timeoutMs})` from `claude-fallback.js` and pass it as `claudeBrain`. `own-key` is not offered by this router.
- Discovery refuses a hub whose whois node id or login differs from the record made at pairing (`identity_mismatch`), and one it cannot verify.

## Findings for the other branches
- The Node brain server (`services/brain`) has no `/api/caps`; the client falls back to `/api/status` (`caps.source === 'status'`). The Swift hub serves `/api/caps` (spec `caps-r` plus `control`). Add it to the Node server if the PC should also act as a hub with caps.
- Node brain 421 `https_required` for tailnet sources unless LAN mode: set `scheme: 'https'` in the record (client then uses the `tailscale serve` DNS name). The Swift hub defaults to allowing plain HTTP on the tailnet.
- Hub HTTP has no `use_persona`, no `system` and no model choice; those exist only on the sync-session transport (not implemented here).
- `/api/caps` on the Node server is being added elsewhere; the `/api/status` fallback stays.
