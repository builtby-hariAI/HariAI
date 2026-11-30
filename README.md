# HariAI

A private, local-first AI assistant. Built by Hari - MIT License.

HariAI is one assistant with two native parts, sharing formats and protocols (not code):

| Part | Tech | Status |
|---|---|---|
| [`win/`](win/) | Windows 10/11: Electron + Node. Agent engine, voice, notes + memory, device sync, model setup wizard | Building blocks in place; Electron shell to come |
| [`apple/`](apple/) | Mac, iPhone, iPad, dock screen: SwiftUI + a `HariAICore` Swift package | Planned (placeholder README only) |

The assistant's name is a setting (default "HariAI").

## Device roles

- **Hub**: the device that holds the sensitive data (memory, notes, personality profile, history) and serves the "home brain" (the local model). The hub is the owner's **Mac** if they have one; for friends it is their **PC**, whatever it is.
- **Satellites**: every other paired device. They cache only what they need, and unpairing wipes that cache.
- **Plug and play, partial setups**: any device works on its own. When another paired device appears (over Tailscale, or LAN mode if turned on), it joins as a satellite. Anything missing (no model, no Tailscale, no voice) shows an "add this" card, never an error.

## Legacy

[`legacy/`](legacy/) is the original PowerShell edition (installer, vault template, phone server, Python importers) with its own README and local tests. It is kept for reference and migration; new work goes in `win/` and `apple/`.

## Tests

- Windows part: `cd win && npm test` (Node 20+).
- Legacy: `pwsh legacy/tests/Run-Tests.ps1`.

Nothing runs on GitHub; each machine builds and tests locally. See [`docs/`](docs/) for notes and the roadmap.
