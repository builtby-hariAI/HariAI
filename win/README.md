# HariAI for Windows (`win/`)

Electron + Node. Built by Hari - MIT License.

| Folder | What it is |
|---|---|
| `ai/core` | Agent engine: Ollama brain, tools with undo, memory, persona, model picker |
| `ai/voice` | Push-to-talk, whisper.cpp speech to text, Kokoro / OS speech out |
| `services/local-api` | Loopback HTTP API (token, notes, memory). The generic server base moves to the shared kit later (TODO) |
| `services/sync` | Device sync over Tailscale: pairing, end-to-end encryption, notes + memory + settings merge |
| `ui`, `locales` | Model setup wizard and the shared UI helpers it needs (`t.js`, `core.js`, `ui.css`); strings in `locales/en.json` |

The Electron shell (`electron/`) is still to come. On a friend's PC this app is the **hub** (see the root README).

Tests: `npm test` in this folder (Node 20+, no dependencies), or `node --test <files>`.
