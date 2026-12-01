<!-- Built by Hari - MIT License -->
# Adopting @builtbyhari/persist at merge time

Paths are from the current branches (read-only look): HariAI = `G:\Developer\Projects\_wt\hariai-int\win`, PC Manager = `G:\Developer\Projects\_wt\pcm-shell`. Line numbers are as of this look and will drift. Order: lock first, then the settings files, then the journals.

## Both apps: one-time wiring

1. In the main process startup, `acquireLock(path.join(userData, '.lock'), { waitMs: 0 })`. On `LockedError` show "already running" and quit (this complements Electron's single-instance lock for helpers and CLIs that touch the same data). Release on quit.
2. Adapt the existing sealer to the persist interface so every call below can pass `{ sealer }`:
   - HariAI `electron/atrest.js` `Sealer` (magic `HARIENC1:` + base64 of safeStorage output, plain files still readable). Add `asPersistSealer()` returning `{ seal: (buf) => MAGIC + base64(crypt.encrypt(text)) when active else buf, open: (buf) => strip MAGIC and decrypt, or pass plain bytes through }`. Keep `read/write/seal/io` as thin wrappers over `readWithRecovery/atomicWrite` so callers do not change.
   - PC Manager has no sealer today; it does not need one (its settings hold no secrets).

## HariAI

| Data | Where today | Switch to | Notes |
|---|---|---|---|
| memory.md | `ai/core/src/memory.js` line 26, default `io.write = fs.writeFileSync`; at rest via `electron/atrest.js` `Sealer.write` (temp + rename, no fsync, no `.bak`) | `Sealer.write` becomes `atomicWrite(file, text, { sealer, mode: 0o600 })`; `Sealer.read` becomes `readWithRecovery(file, { sealer })` and returns `data.toString()` | One change in `atrest.js` fixes memory.md, chat history and profile together. The `.bak` is a one-step undo for memory.md. Do not add `.bak` to sync. |
| memory.md appends from the local API | `services/local-api/memory.js` `appendMemory` (line 44, `fs.appendFileSync`) | Read-modify-write through `withLock` + `atomicWrite`, or keep memory.md writes behind the same `Sealer` so one writer owns it | Today an append can interleave with the app's own write. |
| chat history | `electron/shell.js` lines 43 to 46, `chat-history.json` through `sealer.write` | Covered by the `Sealer` change above. Also pass `validate: JSON.parse` on read so a torn file falls back to `.bak` instead of resetting to `[]` | The bare `catch { /* none yet */ }` currently hides corruption: log `recovered` instead. |
| profile | `electron/shell.js` `profileFile` via `Sealer` | Same as above | |
| persona | `ai/persona/src/store.js` lines 27 to 34 (`personality.md` temp + rename, `personality.meta.json` and `.gitignore` plain `writeFileSync`) | `atomicWrite` for all three; drop `FILE + '.tmp'` from the `.gitignore` list and add `.bak` | persona already syncs only on opt-in, keep that. |
| actions.log | `ai/core/src/actions.js` line 68 `fs.appendFileSync(this.logPath, ...)`; retention rewrite at lines 112 to 115 | `this.log = new Journal(logPath, { retentionDays: 30, maxBytes })`; `append` becomes `await log.append(entry)`; `readJsonl(this.logPath)` becomes `log.readAll().entries` | The existing 30-day purge (`purge(days)`) maps to `retentionDays: 30`; keep its entry-level filter for the active file or rely on daily rotation. Needs a one-time migration: existing plain JSONL lines have no CRC, so `Journal.readAll` would count them corrupt. Run a migrate step that re-encodes old lines (`encodeLine`) once, or read legacy lines in a tolerant legacy mode. Note the Apple side also writes this file: keep the plain-JSONL format as an export, or have Apple adopt the same line format. |
| actions journal (undo) | `ai/core/src/actions.js` `_saveJournal` lines 125 to 128 (temp + rename) | `atomicWrite(this.journalPath, rows.map(JSON.stringify).join('\n') + '\n')`, read with `readWithRecovery` | This is a rewrite-whole-file store, so atomic write, not `Journal`. |
| settings | HariAI `electron/settings.js` (key file write at line 78 plain `writeFileSync`, settings save at lines 56 to 59 temp + rename) | `atomicWrite` / `writeJson` with `readJson` on load | Same pattern as PC Manager settings below. The API key file at line 78 is already encrypted: pass the `sealer`. |
| logs | `electron/update/logs.js` (collects `userData/logs`) and kit `win/vendor/hari-app-kit/packages/updater/src/logger.js` | The updater logger switches to `Journal` (it is kit code: do it in packages/updater when merging, not here) | Keeps 30-day rule in one place. |
| sync stores | `services/sync/store.js` `_save` line 31 (`peers.json`, plain write, mode 0600) and `setBase` line 48 (`base-<id>.json`); `services/sync/settings-sync.js`, `services/sync/memory-merge.js` | `peers.json`, `base-*.json`: `writeJson` with `{ mode: 0o600 }` and `readJson`. A torn `base-<id>.json` currently resets silently to `{}` (line 47) and would cause a full re-merge; with `.bak` it rolls back one step instead | `forgetAll` / `removePeer` must also unlink the `.bak` files so unpairing leaves nothing behind. |

## PC Manager

| Data | Where today | Switch to | Notes |
|---|---|---|---|
| settings | `electron/settings.js` `save()` lines 53 to 59 (temp + rename, no fsync, no `.bak`); load swallows parse errors | `writeJson(file, cur)`; load with `readJson(file)` and log `recovered` | This is the reference adoption: smallest change, highest value. Windows `EBUSY` on rename from AV is the real-world failure this fixes. |
| Game Mode engine state | `electron/api/gamemode.js` line 116 `writeState` (plain `writeFileSync` of `gamemode-engine.json`) and `readState` (swallows errors, returns null) | `writeJson` / `readJson` | This file is what lets Game Mode restore the user's settings after a crash, so a torn file here means settings are never restored. Highest priority in PC Manager. `clearState` also unlinks `.bak`. |
| Game Mode extras state | `gamemode-state.json` written by `installer/payload/GameMode/GameModeExtras.ps1` (PowerShell) | Not adoptable from Node. Have PowerShell write temp then `[IO.File]::Replace(tmp, target, bak)`, which is the same atomic + `.bak` contract, and read the `.bak` on parse failure | Same `.bak` naming so the Node side can use `readWithRecovery`. |
| Game Mode log | `installer/payload/GameMode/GameMode.ps1` line 137 (`Add-Content` plain text log) | Leave as is (PowerShell, plain text). Surface it through the Node log collector; apply the 30-day rule there | Not a CRC journal. |
| journal (timeline) | `electron/api/journal.js` | Read-only assembler of other sources (installs, updates, crashes, Game Mode). No change; it benefits when its sources are crash-safe | Do not confuse with `Journal`. |
| crash log | `electron/api/crashlog.js` | Read-only. No change | |
| logs | `electron/update/logs.js`, `vendor/hari-app-kit/packages/updater/src/logger.js` | Same as HariAI: updater logger moves to `Journal` in the kit | |
| records / benchmarks | `electron/api/storage.js` lines 98 to 104 (CSV rewrite) | `atomicWrite` for the rewrite; append-only CSV can stay | |
| first run / handoff | `electron/firstrun/index.js`, `electron/firstrun/ai-handoff.js`, `electron/api/report.js` (`writeFileSync`) | `atomicWrite` where the file is re-read later (first-run state); one-shot report exports can stay | |

## Merge checklist

- [ ] Add the workspace dependency `"@builtbyhari/persist": "*"` to each app (the kit is vendored under `vendor/hari-app-kit`, so re-vendor after this branch merges).
- [ ] Replace one call site per commit, in the order above; run the app's own tests after each.
- [ ] Keep every temp file out of git and out of sync: ignore `*.tmp` and `*.bak` in sync allowlists and the app's `.gitignore`.
- [ ] Add a startup log line when `readWithRecovery` reports `recovered: true`, and surface "a setting may have rolled back" in Settings once.
- [ ] Do not log secrets: the `.bak` of a sealed file is also sealed, but `mainError` messages can echo content; log `err.code` only.
