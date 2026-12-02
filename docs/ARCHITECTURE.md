# HariAI architecture

How the parts fit together. Built by Hari - MIT License.

For progress per part, see [STATUS.md](STATUS.md).

## The big picture

HariAI is one assistant with two native parts.
They share **formats and protocols, not code**.

| Part | Tech | State |
|---|---|---|
| `win/` | Electron + Node 20+ | building blocks in place, shell to come |
| `apple/` | SwiftUI + `HariAICore` package | planned, no code |
| `legacy/` | PowerShell + Python | original edition, kept for reference |

```mermaid
flowchart TD
    USER["You"]
    subgraph WIN["win/ (Electron + Node)"]
        SHELL["Electron shell (to come)"]
        WIZ["Setup wizard (ui/)"]
        CORE["Agent engine (ai/core)"]
        VOICE["Voice engine (ai/voice)"]
        API["Local API (services/local-api)"]
        SYNC["Device sync (services/sync)"]
    end
    OLLAMA["Ollama on 127.0.0.1"]
    FILES["memory.md, notes, actions.log"]
    OTHER["Other local apps"]
    PEERS["Your other devices"]
    USER --> SHELL
    SHELL --> WIZ
    SHELL --> CORE
    SHELL --> VOICE
    CORE --> OLLAMA
    CORE --> FILES
    API --> FILES
    OTHER -->|"token, loopback only"| API
    SYNC --> FILES
    SYNC <-->|"Tailscale, encrypted"| PEERS
```

## Folders

```
win/
  ai/core/             agent engine (brain, agent, tools, memory, picker, persona)
  ai/voice/            push to talk, whisper.cpp STT, Kokoro / OS speech
  services/local-api/  loopback HTTP API v1
  services/sync/       device sync over Tailscale
  ui/, locales/        setup wizard, UI helpers, strings (en.json)
apple/                 README only (planned SwiftUI app)
legacy/                PowerShell edition: installer, vault, phone server, importers, tests
docs/                  roadmap, status, notes, guide/ (plain-English user guides)
```

## Windows parts (`win/`)

Each part is plain JS with no npm dependencies.
The Electron main process will import them.

| Part | What it does | Details |
|---|---|---|
| `ai/core` | Agent engine | [README](../win/ai/core/README.md) |
| `ai/voice` | Voice in and out | [README](../win/ai/voice/README.md) |
| `services/local-api` | Read-mostly API for other apps | [README](../win/services/local-api/README.md) |
| `services/sync` | Sync between your devices | [README](../win/services/sync/README.md) |
| `ui` + `locales` | Model setup wizard | `win/ui/wizard.js` |

### Agent engine (`ai/core`)

- **Brain** (`src/ollama.js`): streams from Ollama `/api/chat`.
  Refuses any non-local host.
- **Agent** (`src/agent.js`): up to 5 tool rounds,
  then one wrap-up call with no tools.
- **Tools** (`src/tools.js`): `system_stats`, `add_note`,
  `read_notes`, `remember`, `open_app`, `open_file`,
  `find_files`, `move_to_trash`, `frontmost_app`, `game_mode`.
  No shell, no permanent delete.
- **Full auto + undo**: every call goes to `actions.log`;
  `engine.undo(n)` reverts.
- **Memory** (`src/memory.js`): one line per fact
  in `memory.md`, with source and date. Secrets refused.
- **Picker** (`src/picker.js`, `data/models.json`):
  RAM / VRAM / GPU / OS to a model tier,
  Standard or Uncensored.
- **Game Mode on**: the agent pauses and all tools are denied.

### One chat turn

```mermaid
sequenceDiagram
    participant U as User
    participant E as Engine (ai/core)
    participant B as Ollama brain
    participant T as Tools
    participant L as actions.log
    U->>E: chat(text)
    E->>E: system prompt from persona + memory
    loop up to 5 tool rounds
        E->>B: messages + tool list
        B-->>E: tokens and tool calls
        E->>T: run each tool call
        T->>L: log call + undo data
        T-->>E: result
    end
    E->>B: final call, no tools
    B-->>E: tokens
    E-->>U: token, tool_start, tool_end, done
```

### Voice (`ai/voice`)

- Mic opens only between push-to-talk start and stop.
- Speech to text: whisper.cpp `whisper-cli`,
  one child process per phrase.
- Speech out: Kokoro-82M via `kokoro-js` in a worker.
  Falls back to SAPI (Windows) or `say` (macOS).
- Spoken replies only follow a spoken question.
- Unloads after idle (default 5 min). Game Mode stops it.

### Local API (`services/local-api`)

- `127.0.0.1` only, bearer token per install.
- `GET /v1/memory`, `/v1/notes`, `/v1/system_stats`,
  `/v1/game_mode`. `POST /v1/memory` only if write is on.
- Port and token path are in `<dataDir>/local-api.json`.

## Devices: hub and satellites

From the root [README](../README.md#device-roles)
and [`services/sync`](../win/services/sync/README.md).

```mermaid
flowchart LR
    HUB["Hub: holds memory, notes, model"]
    SAT1["Satellite: laptop or PC"]
    SAT2["Satellite: iPhone or iPad"]
    HUB <-->|"paired, encrypted"| SAT1
    HUB <-->|"paired, encrypted"| SAT2
```

- **Hub**: the owner's Mac if they have one;
  for friends, their PC.
- **Satellites**: cache only what they need.
  Unpairing wipes that cache.
- **Sync is off by default.** Binds only to the
  Tailscale IP (port 47821). LAN mode is opt-in.
- **Pairing**: X25519 + a 6-digit code.
  Sessions use ChaCha20-Poly1305.
- **Merges**: `memory.md` union by fact;
  notes last-writer-wins with a conflict copy;
  settings by allowlist only.
- Never synced: logs, `actions.log`, tokens, models.

## Apple parts (`apple/`, planned)

From [`apple/README.md`](../apple/README.md):

- `Packages/HariAICore/`: all logic, no UI, nothing personal.
- `App/`: shared SwiftUI views. `Mac/`, `iOS/`: thin targets.
- Mac is the hub for its owner. iPhone / iPad are satellites.
- Config (name, persona, keys) comes from Keychain,
  never compiled in.

## Legacy edition (`legacy/`)

The original PowerShell edition. See [`legacy/README.md`](../legacy/README.md).

- Installers for Ollama, ComfyUI, Voice Studio and models.
- Obsidian vault template (second brain).
- Python life importers (Apple Health, bank CSV, Spotify).
- Phone server and iPhone Health Shortcut (in development).

New work goes in `win/` and `apple/`.
Some old names must stay for now:
see [LEGACY-NAMES.md](LEGACY-NAMES.md).

## House rules (every part)

From [`docs/ROADMAP.md`](ROADMAP.md) and [`legacy/README.md`](../legacy/README.md):

- The AI never turns on by itself.
- Nothing starts at sign-in.
- Gaming comes first (Game Mode pauses the AI).
- Servers bind to `127.0.0.1` only
  (sync binds to the Tailscale IP; LAN mode is opt-in;
  the legacy phone server answers paired phones on a
  Private home network).
- No accounts.

## Open questions

- Electron shell layout (`win/electron/`): TBD.
- Shared spec / fixtures "app kit" (`hari-app-kit`) is
  referenced but lives outside this repo.
