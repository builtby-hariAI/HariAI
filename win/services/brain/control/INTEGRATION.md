<!-- Built by Hari - MIT License -->
# Hub control (phone controls a Windows hub PC)

Windows twin of the Swift Mac hub (`HomeHub/HubCore.swift` @ cf15864). Files: `index.js` (core), `pairing.js`, `devices.js`, `whois.js`, `pcmanager.js`. Tests: `node --test services/brain/control/test/control.test.js`.

## Wire (same as Swift)
- `GET /api/caps` -> `{spec,role:"hub",app_version,brain:{serving,models,busy},game_mode,features,control:{version:1,endpoints},limits}`.
- `GET /api/control/targets` -> `{targets:[{id:"hub",name,kind:"hub",online,apps:[...]}]}`; `apps` = Start Menu names (plain ASCII, no shells or system tools).
- `GET /api/control/stats?target=hub` -> `{target,stats:<PC Manager /v1/system_stats>}`.
- `GET /api/control/game_mode?target=hub` -> `{target,active,since?}`; `POST` `{target?,active:bool}` -> `{ok,target,active}` (PC Manager `/v1/game_mode`).
- `POST /api/control/open_app` `{target:"hub",app}` -> `{ok,target,app}`; `403 app_not_allowed` unless `app` is exactly in `targets[].apps`.
- Pairing: `POST /api/pair/commit {c}` -> `{sid,eph,n}`; `/reveal {sid,eph,n}` -> `{ok}`; `/confirm {sid,code,name}` -> `{id}`. The token is derived (HKDF "hariai-pairkey" over the transcript), never sent. `POST /api/pair` (plain code) is `404` unless `legacyCodePairing`.
- Errors: `401 not_paired`, `403 peer_mismatch|app_not_allowed|bad_code|pairing_closed|control_off`, `400 bad_request|bad_json`, `404 unknown_target|not_found`, `413 too_large`, `429 rate_limited` (+retry-after), `502 target_unreachable` (PC Manager absent), `503 app_closed`.
- Rules: bearer per device (hash only; `rotateToken(id)`, `unpair(id)` revokes); tailnet peers checked with `tailscale whois` against the node stored at pairing; 30 control calls/min/device; 64 KB; refused when HariAI is closed; caps and control still answer in Game Mode (the phone must be able to end it); stats/game_mode/open_app each append one line to `actionsLog` (`system_stats`, `game_mode`, `open_app`; `target` = hub/on/off/app name; result ok|error|denied).

## Host wiring (the brain `index.js` and Settings are not edited here)
```js
const { createHubControl } = require('./control');
const hc = createHubControl({ dataDir, appOpen, gameMode, bound: () => brain.hosts, actionsLog: '<data>/actions.log', modelName: () => model.name });
// in the brain's api(), right after the appOpen refusal and BEFORE its own auth:  if (await hc.serve(req, res)) return;
// the brain should then use hc.devices (ControlDevices, a DeviceStore subclass, same devices.json) for /api/status and /api/chat auth.
// Settings > Devices > Pair: hc.openPairing({ onCode: showDigits, approve: askHubPersonToTypePhoneDigits }); hc.closePairing().
```
`hc.handle(req)` is transport neutral (`{method,path,query,headers,body,remoteAddress}` -> `{status,json,headers?}` or `null`).

## Differences to resolve
- iOS `HTTPHubControl.swift` (read only) uses `GET stats` returning a flat `{cpuTempC,gpuTempC,cpuLoad,ramUsed,gameMode,apps}`, `POST game-mode {on}` -> `{gameMode}`, `POST open-app {name}`. The Swift hub (followed here, as asked) uses `game_mode` / `open_app` with underscores, `{target,stats}`, `{active}`, `{target,app}`. The iOS client needs adapting to the Swift/Node shapes (or the hub adds aliases).
- Kit spec section F (proposal) differs from both: `{active}`/`{app}` without `target`, `503 unavailable` and `409 not_available` when PC Manager is absent (here `502 target_unreachable`, as Swift), `403 control_off` with default off (here a hook `allowControl`, default on, as Swift), separate `control` scope.
- Not logged: `caps` and `targets` (read-only, not tools.json names).
- Only target is `hub` (this PC); the Swift hub also lists paired PCs.
- Brain `index.js` still has the legacy `/api/pair` and the old `DeviceStore`; the wiring above is needed before the phone can use commit-reveal. `gen-hub-vectors.js` vectors cover only the legacy/brain behaviour (generated from the unchanged brain server, which still passes); the control routes are covered by the new test file.
