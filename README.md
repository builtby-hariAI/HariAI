![HariAI project cover](docs/visuals/project-cover-202612.svg)

# HariAI

> **Built by Hari.** Released under the [MIT License](LICENSE).

**A private, local-first AI assistant (chat, voice, notes, memory)
that runs on your own computer, for its owner and friends who want
an AI helper with no account and no cloud.**

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Windows 10 | 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6)
![macOS | iOS: planned](https://img.shields.io/badge/macOS%20%7C%20iOS-planned-lightgrey)
![Node 20+](https://img.shields.io/badge/node-%3E%3D20-339933)
![Version 1.0.0](https://img.shields.io/badge/version-1.0.0-informational)

Built by Hari - MIT License.

## Quick links

| What | Where |
|---|---|
| User guides | [docs/guide/](docs/guide/README.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |
| Roadmap and progress | [docs/ROADMAP.md](docs/ROADMAP.md) · [docs/STATUS.md](docs/STATUS.md) |
| Architecture | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Windows app | [win/README.md](win/README.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Security | [SECURITY.md](SECURITY.md) |
| Issues | [GitHub issues](https://github.com/builtby-hariAI/HariAI/issues) |
| Releases | [GitHub releases](https://github.com/builtby-hariAI/HariAI/releases) |

## At a glance

```mermaid
flowchart TD
    USER["You: type or hold to talk"]
    subgraph WIN["win/ Windows app (Electron + Node)"]
        SHELL["Electron app"]
        WIZ["Setup wizard"]
        CORE["Agent engine (ai/core)"]
        VOICE["Voice engine (ai/voice)"]
        API["Local API"]
        SYNC["Device sync"]
    end
    OLLAMA["Ollama on 127.0.0.1"]
    DATA["Memory + notes (files)"]
    PEERS["Your other devices"]
    APPLE["apple/ SwiftUI app (planned)"]
    USER --> SHELL
    SHELL --> WIZ
    SHELL --> CORE
    SHELL --> VOICE
    CORE --> OLLAMA
    CORE --> DATA
    API --> DATA
    SYNC --> DATA
    SYNC <-->|"Tailscale, encrypted"| PEERS
    APPLE -.->|"same formats"| PEERS
```

More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## What it is

HariAI is one assistant with two native parts, sharing formats and protocols (not code):

| Part | Tech | Status |
|---|---|---|
| [`win/`](win/) | Windows 10/11: Electron + Node. Agent engine, voice, notes + memory, device sync, model setup wizard | 1.0.0 |
| [`apple/`](apple/) | Mac, iPhone, iPad, dock screen: SwiftUI + a `HariAICore` Swift package | Planned |

The assistant's name is a setting (default "HariAI").

## Device roles

- **Hub**: the device that holds the sensitive data (memory, notes, personality profile, history) and serves the "home brain" (the local model). The hub is the owner's **Mac** if they have one; for friends it is their **PC**, whatever it is.
- **Satellites**: every other paired device. They cache only what they need, and unpairing wipes that cache.
- **Plug and play, partial setups**: any device works on its own. When another paired device appears (over Tailscale, or LAN mode if turned on), it joins as a satellite. Anything missing (no model, no Tailscale, no voice) shows an "add this" card, never an error.

## How to use it

- **As a user**: install `HariAI-Setup-1.0.0.exe` from [Releases](https://github.com/builtby-hariAI/HariAI/releases).
  This PC becomes the hub and runs a local model. The plain-English guides are in [docs/guide/](docs/guide/README.md).
- **As a developer**: see [CONTRIBUTING.md](CONTRIBUTING.md) and [win/README.md](win/README.md).

## Legacy

[`legacy/`](legacy/) is the original PowerShell edition (installer, vault template, phone server, Python importers) with its own README and local tests. It is kept for reference and migration; new work goes in `win/` and `apple/`.

## Tests

- Windows part: `cd win && npm test` (Node 20+).
- Legacy: `pwsh legacy/tests/Run-Tests.ps1`.

Nothing runs on GitHub; each machine builds and tests locally. See [`docs/`](docs/) for notes and the roadmap.

## License

MIT, see [LICENSE](LICENSE).
Downloaded components keep their own licenses:
see [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).
