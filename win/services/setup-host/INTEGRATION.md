<!-- Built by Hari - MIT License -->
# Setup wizard: how to wire it in

New files only. The merge train owns `win/package.json`, `win/locales/en.json` and the existing modules, so nothing there was touched.

| Path | What it is |
|---|---|
| `win/services/setup-host/vendor/setup/` | The kit's `@builtbyhari/setup` source, copied unchanged. See `VENDORED.json` (kit `feat/kit-rc2`, commit 02f04d3). |
| `win/services/setup-host/host.js` | The host adapter: `createSetupHost(...)`. All wizard rules live here. |
| `win/services/setup-host/test/` | `host.test.js` (logic), `ui.test.js` (screens on a fake DOM), `mocks.js` (mock hub, models, credentials). |
| `win/ui/setup-wizard/` | `wizard.js` (screens, draws only), `wizard.css` (Hari Signature tokens + soft grid, all selectors `.sw-`), `wizard.locale.json`. |

## For the merge train

1. **Tests:** add `services/setup-host/test/host.test.js services/setup-host/test/ui.test.js` to the explicit list in `win/package.json` `test`. Run: `node --test services/setup-host/test/*.test.js` (25 tests, no network, no Ollama).
2. **Strings:** merge `ui/setup-wizard/wizard.locale.json` into `locales/en.json` (all keys start with `setup.`). The screens and the host fall back to that file, so nothing breaks before the merge.
3. **CSS:** link `ui/setup-wizard/wizard.css` next to the other panel styles.
4. **Mount:** `import { mount } from './setup-wizard/wizard.js'; mount(el, { api, onDone })`. `api.setup` must be the host (below), reached from the renderer through the preload bridge. The renderer only calls methods; no profile logic runs there.
5. **Build the host in the main process:**

```js
const { createSetupHost } = require('./services/setup-host/host');
const host = createSetupHost({
  hubClient,        // { discover() -> peers, pair({hubId, onCode, promptCode}) -> {pairKey, hub} }  wraps services/sync (openPairing / pairWith) + discovery
  models,           // { catalog() -> rows, recommend(flavor) -> {modelId} }  wraps electron/aisetup.js modelCatalog() + recommend()
  credentials,      // { set(ref, secret) }  OS credential store (the own key goes here, never into the profile)
  detect,           // async () -> caps for decide(): claudeCliLoggedIn, ramGb, gpu, tailscaleUp, lanAvailable, ...
  profilePath,      // e.g. <userData>/setup-profile.json (saved atomically with a .bak by the vendored store)
  device: { id, name },
});
```

IPC: expose `view, next, back, scan, chooseRole, chooseSimple, chooseHari, setTransports, setSync, setPersonality, setBrain, setKey, setPrivacy, setUpdates, selectHub, startPairing, submitCode, cancelPairing, pairLater, applyFix, exportBundle, importBundle`. `next()` on the review screen saves and returns `{ok, result:{profile, decisions, pendingPairing, conflicts}}`. Use `host.decide(profile, caps, peers)` (not the vendored `decide`) everywhere the app decides what to turn on.

## Lead decisions and where they are enforced

- **Mac mini is Hari's hub.** "Hari's setup" makes this PC a connected device, picks the one main device found, and still requires the 6-digit check.
- **Friends: this PC does everything.** The role screen's simple choice uses the kit's `friend` preset (this PC is the main device, local model, nothing shared). The model is the model manager's Standard recommendation.
- **Game Mode pause/light holds only the local AI.** The vendored engine pauses the whole assistant on `pause`; `decideForHost` runs it as `light` (blocks only the local model) and reports the real setting. Claude CLI, own key and the hub brain keep working.
- **Brain order comes from the profile**: hub, then the AI brain, local only if enabled. The kit profile has a primary and one fallback, so "hub, CLI, local" as three steps is not expressible yet; the screens offer main + back-up.
- **Personality sync is a separate opt-in** in every path (switch on the sync screen and the review screen). Presets never turn it on; the host forces it off unless the switch was used, and never for a standalone device.

## Known gaps (kit side, then drop the matching host code)

- The kit working tree (`kit-train2`) had uncommitted edits at vendoring time: personality not inferred from legacy `sync: true`, a hub's local model not offered under Game Mode, and an import confirm gate. The host does its own import gate (`importBundle`: role/hub/transports/sync changes need a signed bundle AND `confirm`) and Game Mode rule. When those land in a kit tag, re-vendor and keep the tests as the check.
- The host messages are English only (they come from `wizard.locale.json`); screens use `t()` first.
- Real pairing and discovery are behind `hubClient`; the tests use a mock hub. A live PC to Mac pairing has not been run.
- Not run in the Electron shell yet (fake-DOM test only). The 6-digit pairing uses the sync service's two-sided check: this PC shows its digits, the person types the main device's.
