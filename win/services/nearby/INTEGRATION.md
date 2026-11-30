<!-- Built by Hari - MIT License -->
# Nearby share: what the merge train needs to do

New files only (nothing existing was edited): `win/services/nearby/` (vendored kit in `kit/`, adapter `index.js`, `VENDORED.json`, tests), `win/ui/nearby.js`, `nearby.css`, `nearby.locale.json`, `win/ui/test/nearby.test.js`.

## Rules this implements
- Files land in `Downloads\Nearby`; every incoming offer asks (Accept / Decline). No arrival notification, only a quiet "Received" list in the panel.
- Listener runs only while HariAI is open AND the user switched Nearby on (stored in `<userData>\nearby.json`, off by default).
- Binds private LAN + Tailscale addresses only: never 0.0.0.0, never a global address, never a Windows "Public" network (fails closed to Tailscale only if the profile cannot be read).
- Security: HTTPS only, mutual TLS bound to the certificate fingerprint, PIN for unknown devices (random per run, shown in the panel), one session per peer, Mark-of-the-Web on saved files.
- Agent `send_file`: `service.send()` shows a confirm card (files + device) and sends nothing without a yes (timeout = no). Fixes SECURITY-REVIEW-2 N7.

## Edits to make (not done here)
1. `win/package.json` test script: add
   `services/nearby/test/nearby.test.js services/nearby/test/agent.test.js services/nearby/kit/test/protocol.test.js services/nearby/kit/test/safe-name.test.js services/nearby/kit/test/server.test.js services/nearby/kit/test/transfer.test.js services/nearby/kit/test/security.test.js services/nearby/kit/test/interfaces.test.js services/nearby/kit/test/tailscale.test.js ui/test/nearby.test.js`
   (the nearby tests take about 90 s together: each device makes a 2048-bit certificate).
2. `win/locales/en.json`: merge every key of `win/ui/nearby.locale.json` (all start with `nearby.`; `ui/test/nearby.test.js` fails if a key clashes with different text).
3. `win/electron/shell.js`: replace `nearby = createNearbyStub()` with
   `nearby = createNearbyService({ userDataDir: dataDir })` (from `../services/nearby`); delete `electron/nearby.js` and its test in `electron/test/integration.test.js`.
   - After the window is ready: `await nearby.autoStart()`. On quit (with `closing = true`): `nearby.shutdown()`.
   - Forward `nearby.on((e) => send('nearby:event', e))`. Never forward to other windows.
   - Add `api.nearby = { state, setEnabled, refresh, addAddress, answer, cancel, onEvent, pickFiles, send }` where `send(paths, peerId)` = `nearby.sendFromUi(paths, peerId)` (the user's own Send click is the confirmation) and `pickFiles()` = `dialog.showOpenDialog({properties:['openFile','multiSelections']})` mapped to `{path,name,size}` (stat each, files only). `answer(id, value)` must accept only: boolean / array of ids for incoming, boolean for send, digits string or null for pin (the service re-validates).
   - Add the channels to `electron/preload.js` and `electron/protocol.js` allow-lists.
4. `win/ui/app.html` + `app.js`: `<link rel="stylesheet" href="nearby.css">`, a "Nearby" entry in the nav, and `mount(el, { api, onClose })` from `./nearby.js` (same pattern as `actions.js`). If a question arrives (`ask` event) while the panel is closed, open the Nearby panel first: the card is the only place to answer it.
5. Windows Firewall: the first time the listener starts, Windows asks to allow HariAI on the network. Tell the user to allow Private networks only (Public stays blocked by design).
6. `electron-builder.yml`: nothing to change, the kit is plain Node (no native modules). `services/nearby/kit` ships with the app.

## Known limits
- The receiver cannot cancel a transfer that is already running (the kit has no hook for it); the sender can, and the panel's Decline covers the offer stage.
- No "always trust this device": every offer asks and unknown devices need the PIN, as Hari decided.
- Taildrop (Tailscale file send) is on when `tailscale` is installed; incoming Taildrop polling is off (`taildropPollMs` 0).
- `win/vendor/hari-app-kit/KIT-VERSION.json` lists only `updater`; `services/nearby/VENDORED.json` records the nearby commit separately so the two do not fight.
- When the kit commits the HTTPS-only fix (SECURITY-REVIEW-2 N6), re-vendor `kit/` from that commit and remove `localFixes` from `VENDORED.json`.
