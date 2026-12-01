<!-- Built by Hari - MIT License -->
# Model manager: merge notes (R15)

Only `win/ai/models/` was added. Nothing under `ai/core`, `ui/`, `electron/` or `package.json` was edited. These are the edits the merge needs.

## 1. Test list (`win/package.json`, `scripts.test`)
`package-tests.test.js` expects an explicit list. Add:
`ai/models/test/downloads.test.js ai/models/test/hardware-catalog.test.js ai/models/test/policy.test.js`

## 2. Wire `api.ai` (electron/aisetup.js + main.js IPC)
`createModelManager({runtime, gameMode, journalPath})` returns the methods `ui/wizard.js` and `ui/core.js` already call:

| UI call | Manager | Notes |
|---|---|---|
| `api.ai.checkSystem()` | `checkSystem()` | superset of aisetup's shape: `{gpu:{name,vramGb}|null, gpuVendor, ramGb, diskFreeGb, ollama:{found,path}}` plus `vramGb, diskFreeBytes, modelsDir, onBattery`. Disk is measured on the **models drive** (`OLLAMA_MODELS`), not the home folder. |
| `api.ai.catalog()` | `catalog()` | same row shape as `modelCatalog()`; `verified` now comes from `data/verified.json` (HEAD check) |
| `api.ai.recommend(flavor)` | `recommend(flavor, profile='fast')` | returns `{modelId, reason, ...}`; profiles `fast` (default 4B), `bigger`, `battery`, `auto` |
| `api.ai.download(id)` | `download(id)` | promise resolves `{state:'done'|'paused'}`, rejects on final error |
| `api.ai.cancel()` | `cancel(id?, {discard?})` | keeps partial data, state `paused` |
| `api.ai.onProgress(cb)` | `onProgress(cb)` | `{modelId,state,received,total,percent,status,error,code}`; states match core.js (`downloading/paused/waiting/done/error`) |

Replace `aisetup.pullModel`, `modelCatalog`, `recommend`, `checkSystem` with these. `quickTest` stays in aisetup.
New IPC to add for Settings: `ai.installed()`, `ai.uninstall(id, {confirm:true})` (UI must show its own confirm dialog first), `ai.pending()` (unfinished downloads after a restart, show Resume), `ai.recommend(flavor, profile)`.

Construct with: `runtime` = the existing `OllamaRuntime` (it already implements start-on-demand, stop-only-if-ours, idle timer); `gameMode` = `engine.gameMode` (needs a synchronous `isOn()`); `journalPath` = `<userData>/model-downloads.json`; set `process.env.OLLAMA_MODELS` for the spawned Ollama (Hari's PC: `G:\Developer\LocalAI-Ollama\models`) so the disk check and Ollama agree. Pass `activeModel: () => settings.aiModelId` so the active model cannot be uninstalled.

## 3. Rules enforced here (verified by tests)
- Ollama starts only inside `download()`/`uninstall()` (a button press). `checkSystem/catalog/recommend/installed/pending` never start or even probe it. `lifecycle.ensureUp()` without `{userAction:true}` rejects `not_user_action`.
- Idle policy: keep-alive 10 min (`createLifecycle` calls `runtime.setIdleMs(600000)`; chat requests should send `keep_alive: '10m'`. Core's `OllamaBrain` default is `'5m'`, change in `engine.js` at merge). Pulls hold `runtime.acquire()` so the idle timer cannot stop Ollama mid-download.
- Game Mode: a pull that meets Game Mode stops (state `waiting`, UI string `ai.download.gameMode` exists) and carries on by itself once it ends. Ollama is not even started while it is on.
- Restart never auto-resumes: unfinished jobs load as `paused`; pressing Resume calls `download(id)` again and Ollama only fetches the missing bytes.
- Delete is never silent: `uninstall` needs `{confirm:true}` and refuses the active or downloading model.

## 4. Catalog / data
Tags are unchanged from `ai/core/data/models.json`. All 10 (5 tiers x Standard/Uncensored) were verified on 2026-11-30 by HTTP HEAD against `registry.ollama.ai/v2/<ns>/<name>/manifests/<tag>` (200 = exists; `ollama.com` pages answer HEAD with 405 so the registry is the usable check). Re-run `node tools/verify-tags.js` (HEAD only, no download) to refresh `data/verified.json`. Anything absent from that file shows as unverified. Sizes in `catalog.js` are approximate and only drive the disk precheck.

## 5. Known gaps
- AMD/Intel VRAM is unknown from WMI (AdapterRAM caps at 4 GB), so those GPUs are treated as CPU for recommendations.
- Digest check: Ollama verifies each layer's sha256 itself; we additionally require `/api/show` + `/api/tags` to confirm the model, and enforce an optional pinned digest (`expectedDigests`). No digests are pinned yet because Ollama gives none in advance without a manifest fetch (the registry HEAD returns `Docker-Content-Digest`; pin from there if wanted).
- Locale strings for new error codes (`disk_space`, `disk_full`, `not_found`, `digest_mismatch`, `verify_failed`, `in_use`) are English messages from the manager; route through `ui/t.js` at merge if localised text is wanted.
