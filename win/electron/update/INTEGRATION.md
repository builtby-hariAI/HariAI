<!-- Built by Hari - MIT License -->
# Updater, release and adoption: what the merge agent must add

This branch (`feat/win-updater`) does not touch `win/package.json` or `win/locales/`. Add these when merging.

## package.json (exact versions, no ranges: the pin matters, see `electron-builder.yml`)

```json
"dependencies":    { "electron-updater": "6.8.11" },
"devDependencies": { "electron": "45.5.0", "electron-builder": "25.1.8" },
"scripts": {
  "dist:win:dir": "electron-builder --win --dir --publish never",
  "dist:win": "electron-builder --win nsis portable --publish never"
}
```

Append to the `test` script's file list:
`electron/update/test/*.test.js electron/adopt/test/*.test.js vendor/hari-app-kit/packages/updater/test/updater.test.js`
(`electron/test/*.test.js` is already there). Regenerate `package-lock.json` with `npm install`.
`scripts/build.ps1` runs `npm ci`, so the lock file must match.
Tested: electron 45.5.0 + electron-builder 25.1.8 + electron-updater 6.8.11 build NSIS + portable fine (unsigned).

## locales/en.json

Nothing is needed for updates: every `updates.*` key the kit UI uses already exists. Optional, if a "your old notes were
imported" card is added later: `adopt.done` ("Your old Hari's Gift notes and memory were imported. They are stored encrypted.")
and `adopt.waiting` ("Waiting for Windows secure storage before importing your old notes.").

## What this branch added

| Path | What |
|---|---|
| `vendor/hari-app-kit/packages/updater/` | signed-manifest kit updater (see below) |
| `electron/update/` | `index.js` wiring, `config.js` (owner `builtby-hariAI`, repo `HariAI`, daily), `logs.js` (30-day log clean) |
| `electron/adopt/` | first-run adoption of old Hari's Gift AI data |
| `electron/main.js`, `shell.js`, `preload.js`, `routes.js`, `ui/app.js` | wiring: updater start, `updates:changed` event, kit update badge in the header; Settings > channel (Stable/Beta) drives the updater |
| `electron-builder.yml` | appId `com.builtbyhari.hariai`, NSIS per-user + portable, GitHub publish, files limited to what runs |
| `scripts/` | kit `build.ps1 test.ps1 scan.ps1 ram-check.ps1 release.ps1` (vendored, set up for `win/`), fake-release test |

## Update signing: updates are OFF until Hari creates the key

The kit updater (kit main 2b0ba77, vendored with `scripts/vendor-into.ps1`; commit in `vendor/hari-app-kit/KIT-VERSION.json`) fails closed:
it needs `publicKey`, `owner` and `repo`. `electron/update/config.js` has `PUBLIC_KEY = ''`, so the app logs "updates are off" and never starts it.
To switch updates on:

1. `node scripts/gen-update-key.js <folder outside every git repo>`; back the private key up in two offline places.
2. Paste the printed public key into `PUBLIC_KEY` in `electron/update/config.js`, rebuild.
3. Release with `HARI_UPDATE_KEY_FILE` set to the private key file: `scripts/release.ps1 -Kind beta` signs `latest.yml` / `beta.yml` (writes `.sig` files, uploaded with the release).

The vendored kit `signature.test.js` needs the kit's `scripts/` folder, so only `updater.test.js` is in the `npm test` list.

## Behaviour (Hari's answers 30 Nov)

- Checks on launch and every 24 h, downloads quietly, shows the kit "Update ready" badge, installs when the app is next closed (so the next launch is new).
- Paused while Game Mode is on. Game Mode comes from PC Manager's local API through the existing `PcManagerLink` (polled every 15 s).
  The updater asks Game Mode first and only then starts, so a launch during Game Mode makes no update request. No PC Manager = not paused.
- Beta: Settings > Updates > channel (`settings.channel`). Packaged builds only (or `HARIAI_DEV=1`).
- Dev switches, all refused unless `HARIAI_DEV=1`: `HARIAI_DEV_UPDATE_URL` (http, 127.0.0.1/localhost only), `HARIAI_DEV_FAKE_INSTALL=1`
  (records the installer step instead of running it), `HARIAI_DEV_HANDOFF_DIR`. `HARIAI_NO_UPDATE_CHECK=1` = no network.

## Release

`scripts/release.ps1 -Kind beta|stable [-Version x.y.z]` from `win/`: test, scan, build, RAM gate (private working set under 200 MB), SHA-256 list,
then prints the `gh release create --draft` plan. **Dry run by default**; only `-Publish` runs `gh`. Beta files are named `beta*.yml`.
Local fake test: `scripts/update-fake-test.ps1 -OldUnpacked <0.1.0 win-unpacked> -NewDir <0.1.1 dist folder>` (never runs the real installer).

## Adoption (old Hari's Gift AI data)

PC Manager's first-launch migration (branch `feat/electron-shell`, `electron/firstrun/ai-handoff.js`) copies the old vault, importer state and voice settings to
`<PC Manager userData>\HariAI-handoff\` with the marker `HARIAI-HANDOFF.json` (`kind: "hariai-handoff"`, `version: 1`). HariAI looks in
`%APPDATA%\pc-manager\HariAI-handoff` and `%APPDATA%\PC Manager\HariAI-handoff` (the userData name is PC Manager's package name; adjust `candidateDirs` if that changes).

- Imports `vault/` notes (`.md`/`.txt`, no dot-folders) and the facts in any `memory.md` (kit line format).
- Stored **encrypted with Electron safeStorage (DPAPI)** in `<userData>/adopted/` (`vault/<hash>.enc` per note, `memory.enc`). With no secure storage nothing is written and it retries next launch. Originals are never changed.
- State: `adoption.json` (counts only). Runs once.
- **Open follow-up for the notes/memory layer:** `adopt.loadAdopted({dataDir, crypt})` returns `{notes, facts}` decrypted. `ai/core` `Notes`/`Memory` still read plain files, so
  the imported data is stored safely but not yet searchable by the assistant. Wire a read of `loadAdopted` into the engine (in memory only, never written back as plain text).
  Importer state and voice settings in the handoff are left alone (not needed yet).

## Known

- The packaged Setup is about 116 MB (Electron 45 baseline; PC Manager's 100 MB target is for PC Manager). Software rendering is the default (`electron/main.js`).
- Unsigned for v1: Windows shows SmartScreen once on first install; updates still work.

## Real-key fake-release test (30 Nov)

`scripts/update-fake-test.ps1 -OldUnpacked <0.1.0 win-unpacked> -NewDir <0.1.1 dist> -UseRealKey` with `$env:HARI_UPDATE_KEY_FILE` pointing at the real private key (path only, never printed or copied).
The app under test uses its built-in `PUBLIC_KEY` (no dev key override); the new `latest.yml` is signed with the real key by `scripts/sign-update.js`. Run it from a throwaway copy of `win/` with its own `node_modules`
(for example `_throwaway-int2`), never with another worktree's Electron.

## Licence rules

`npm run dist:win` runs `scripts/third-party-notices.js` first: it fails on GPL/AGPL/NC/UNLICENSED licences in the bundled tree and on kokoro-js, phonemizer, eSpeak, F5-TTS or wake-word files, and writes `legal/THIRD-PARTY-NOTICES.txt` (shown in Settings > About > Licenses). See `docs/THIRD-PARTY.md`.

## e2e scenarios (kit harness)

`scripts/e2e/hariai-face.js` (robot face on the orb) and `scripts/e2e/hariai-settings.js` (Settings > AI sections, licences): `cd <kit-e2e>/packages/e2e && node run.js <scenario>`.
