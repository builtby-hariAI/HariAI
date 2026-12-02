# Contributing to HariAI

Thanks for helping. Built by Hari - MIT License.

By contributing you agree your work is released under
the [MIT License](LICENSE).

## Before you start

- Read the [README](README.md) and
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- Check [docs/STATUS.md](docs/STATUS.md) and
  [docs/ROADMAP.md](docs/ROADMAP.md) for what is open.
- For a big change, open an issue first.
- Security problems: do **not** open an issue.
  See [SECURITY.md](SECURITY.md).

## Setup

### Windows app (`win/`)

- Node 20 or newer. No npm dependencies to install.

```sh
git clone https://github.com/builtby-hariAI/HariAI.git
cd HariAI/win
npm test
```

Run one file: `node --test <file>`.
Run one package: `cd win/ai/core && npm test`.

Tests use mocks (a mock Ollama server, fake
whisper / kokoro / say scripts). No model download needed.

### Legacy edition (`legacy/`)

- Windows PowerShell 5.1 or PowerShell 7 (`pwsh`).
- Python 3.12 for the life importers and their tests.

```powershell
pwsh legacy/tests/Run-Tests.ps1
# or: powershell -ExecutionPolicy Bypass -File legacy\tests\Run-Tests.ps1
```

Runs Python unit tests, a PowerShell parse check,
PSScriptAnalyzer, phone-server tests and a secrets scan.
Flags: `-NoInstall`, `-SkipPython`, `-SkipSecrets`.

### Apple app (`apple/`)

No code yet. See [apple/README.md](apple/README.md).

## Folder map

| Folder | What goes there |
|---|---|
| `win/ai/core` | Agent engine |
| `win/ai/voice` | Voice engine |
| `win/services/local-api` | Loopback HTTP API |
| `win/services/sync` | Device sync |
| `win/ui`, `win/locales` | Setup wizard, UI strings |
| `apple/` | SwiftUI app (planned) |
| `legacy/` | PowerShell edition (reference only) |
| `docs/` | Roadmap, status, notes |
| `docs/guide/` | Plain-English user guides |

New work goes in `win/` and `apple/`, not `legacy/`.

## Branch and PR flow

1. Branch from `main`. Name it by type, for example
   `docs/friend-guides`, `fix/...`, `feat/...`.
2. Keep commits small. Prefix the subject:
   `docs:`, `chore:`, `fix:`, `feat:`.
3. Run the tests for what you touched, locally.
   **Nothing runs on GitHub** (no CI).
4. Open a PR into `main` and fill in the template.
5. Paste your test output in the PR.
6. The owner reviews and merges.

## Style

- **Header**: every source file starts with
  `Built by Hari - MIT License` as a comment.
- **Node**: plain JS, `'use strict'`, no dependencies,
  tests with `node:test`.
- **User text**: strings live in `win/locales/en.json`,
  not in code.
- **Names**: new code uses `HariAI-*` names.
  Do not rename the old `HarisGift-*` / `HG*` names:
  see [docs/LEGACY-NAMES.md](docs/LEGACY-NAMES.md).
- **Guides**: short sentences, plain English, no jargon.
  Mark an unconfirmed app path with `(check)`.
- **Docs**: update `docs/STATUS.md` when an item changes.

## House rules (do not break)

- The AI never turns on by itself.
- Nothing starts at sign-in.
- Gaming comes first: Game Mode pauses the AI.
- Servers bind to `127.0.0.1` only. Sync binds to the
  Tailscale IP; LAN mode stays opt-in and off by default.
- No accounts. No telemetry.

## Never commit

- `config.json`, `hariai-config.json`, tokens, keys
  (`keys.json`, `health-keys.json`, `token.dat`).
- Logs, notes, memory, imports, personal data.
- Models and big binaries (`*.gguf`, `*.onnx`, `*.safetensors`, ...).
- Voice recordings (`*.wav`, `*.mp3`, ...).
  Never publish a real person's voice.

Most of these are in [`.gitignore`](.gitignore).
Test data must be made up.
