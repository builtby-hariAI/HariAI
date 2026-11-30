# HariAI status

Last updated: 2026-11-30 (main at `c82af86`)

Exact progress, item by item. Every status points to a file or commit.

**Legend:** ✅ done · 🟡 in progress · ⬜ not started

**How % is worked out:** ✅ = 1, 🟡 = 0.5, ⬜ = 0.
Area % = points / items, rounded.

## Summary

| Area | Items | Progress |
|---|---|---|
| [Windows app (`win/`)](#windows-app-win) | 6 | 🟡 75% |
| [Apple app (`apple/`)](#apple-app-apple) | 4 | ⬜ 0% |
| [User guides (`docs/guide/`)](#user-guides-docsguide) | 13 | 🟡 77% |
| [Roadmap: Next](#roadmap-next) | 4 | 🟡 25% |
| [Roadmap: Features](#roadmap-features) | 8 | ⬜ 0% |
| **All** | **35** | **🟡 44%** |

All: 11 done, 9 in progress, 15 not started.
(11 + 4.5) / 35 = 44%.

```mermaid
pie title All 35 items by status
    "Done" : 11
    "In progress" : 9
    "Not started" : 15
```

## Windows app (`win/`)

Source: [`win/README.md`](../win/README.md).
"Building blocks in place; Electron shell to come."

| Item | Status | Evidence |
|---|---|---|
| Agent engine | ✅ | `win/ai/core/`, tests in `win/ai/core/test/` |
| Voice engine | 🟡 | `win/ai/voice/`; README: not yet run against real Whisper / Kokoro (fake binaries in tests) |
| Local API (v1) | ✅ | `win/services/local-api/`, `test/api.test.js` |
| Device sync | ✅ | `win/services/sync/`, `test/sync.test.js`, `test/tailscale.test.js` |
| Model setup wizard | ✅ | `win/ui/wizard.js`, `win/locales/en.json`, `win/ui/test/locale.test.js` |
| Electron shell (`electron/`) | ⬜ | `win/README.md`: "still to come" |

4 ✅ + 1 🟡 + 1 ⬜ = 4.5 / 6 = **75%**

Tests: `cd win && npm test` ran 85 tests, 85 passed
(Node 22, 2026-11-30).

Known gaps (from [`win/ai/core/README.md`](../win/ai/core/README.md)):

- `open_app` undo is not available on Windows.
- The mac platform adapter is not exercised on Windows.
- Tool calling on abliterated models depends on their template.

## Apple app (`apple/`)

Source: [`apple/README.md`](../apple/README.md).
"Planned. No code yet."

| Item | Status | Evidence |
|---|---|---|
| `HariAICore` Swift package | ⬜ | planned layout only |
| Mac app (hub) | ⬜ | planned target |
| Dock screen (1280x720) | ⬜ | planned target |
| iPhone / iPad (satellite) | ⬜ | planned target |

0 / 4 = **0%**

## User guides (`docs/guide/`)

Source: [`docs/guide/README.md`](guide/README.md), commits `6ccc548`, `c82af86`.

✅ = written, no open `(check)` markers.
🟡 = written, has `(check)` markers for app paths not yet confirmed.

| Guide | Status | Open `(check)` |
|---|---|---|
| What HariAI is | 🟡 | 1 |
| Standard or Uncensored | ✅ | 0 |
| First model download | ✅ | 0 |
| Voice orb and hotkey | 🟡 | 1 |
| Memory | 🟡 | 2 |
| Personality profile | 🟡 | 2 |
| Devices and Tailscale | 🟡 | 4 |
| Phone page on iPhone | 🟡 | 1 |
| Nearby share | ✅ | 0 |
| Claude (optional) | ✅ | 0 |
| Game Mode | ✅ | 0 |
| Privacy | ✅ | 0 |
| Get help from Claude Code | ✅ | 0 |

7 ✅ + 6 🟡 = 10 / 13 = **77%**

Note: the guides describe the finished Windows app.
The Electron shell is not built yet, so the screens they
name do not exist in this repo yet.

## Roadmap: Next

Source: [`docs/ROADMAP.md`](ROADMAP.md).
The roadmap was written for the PowerShell edition
(now in `legacy/`). Evidence was checked in `legacy/` and `win/`.

| Item | Status | Evidence |
|---|---|---|
| Hook up to existing Ollama / ComfyUI | 🟡 | `-UseExisting` + `config.json` in 0.1.0 (`legacy/CHANGELOG.md`); model mapping from `/api/tags` and `extra_model_paths.yaml` detection not done |
| Tests | 🟡 | `legacy/tests/Run-Tests.ps1` (commit `00a41d7`); Pester tests for installers not done |
| Auto-update from GitHub Releases | ⬜ | no code; no releases yet |
| Faster page loading | ⬜ | no code found |

2 🟡 = 1 / 4 = **25%**

## Roadmap: Features

Source: [`docs/ROADMAP.md`](ROADMAP.md).

| Item | Status | Evidence |
|---|---|---|
| Wake word "Hey Hari" | ⬜ | `wakeWord` is reserved in `legacy/config.example.json`; orb is push to talk |
| Quick modes ("Bad day", "Car warning light") | ⬜ | no code found |
| "Export my brain" | ⬜ | no code found |
| Encrypted phone link | ⬜ | legacy phone server is plain HTTP; see note below |
| Tailscale option for the phone page | ⬜ | see note below |
| Phone task on demand | ⬜ | `Pair-Phone.ps1` (PC Manager) still uses a logon trigger |
| Health Shortcut: more metrics, fix open items | ⬜ | `legacy/health-shortcut/qa/health-push-security.md` items 1 and 5 open |
| Verified Smart Second Brain download | ⬜ | plugin still installed by hand (`legacy/vault/00 Start Here.md`) |

0 / 8 = **0%**

Note: `win/services/sync` already has encrypted pairing
(X25519, 6-digit code) and a Tailscale transport for
device sync. It is not the phone page these items mean.

## Other open lists

- 20 "left for review" items and open security items:
  [`docs/CLEANUP-NOTES.md`](CLEANUP-NOTES.md).
- Names that must not be renamed yet:
  [`docs/LEGACY-NAMES.md`](LEGACY-NAMES.md).
- Health Shortcut: "works at function level, not yet
  tested live end to end"
  ([`legacy/health-shortcut/README.md`](../legacy/health-shortcut/README.md)).

## Releases and versions

- Version in `win/package.json`: `0.1.0`.
- Legacy edition: `0.1.0 - 2026-11-30` plus "Unreleased"
  ([`legacy/CHANGELOG.md`](../legacy/CHANGELOG.md)).
- GitHub releases: none yet. Git tags: none yet.

## Updating this page

1. Change the row's status and evidence.
2. Recount the area % and the Summary table.
3. Update the pie numbers and "Last updated".
4. Update the Progress table in the root `README.md`.
