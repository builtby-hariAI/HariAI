<!-- Built by Hari - MIT License -->
# ai/core: the HariAI agent engine

Self-contained Node 20+ package (plain JS, no dependencies) that the Electron main process imports.

```js
const { createEngine, pickModel } = require('./ai/core');
const engine = createEngine({
  dataDir, userName: 'Sam', model: pickModel({ ramGB, vramGB, gpuVendor, os }).model,
  stats: { get: () => dashboardSensors },          // system_stats provider
  gameMode: { isOn: () => bool, set: (on) => {} }, // isOn must be synchronous
});
for await (const ev of engine.chat('open spotify')) { /* token | tool_start | tool_end | done | error */ }
await engine.undo(3);
```

- **Brain** (`src/ollama.js`): Ollama `/api/chat` streaming with tools, `think:false`, `keep_alive`. Refuses any non-local host. A cloud brain later just implements the same `chat()` async iterable.
- **Agent** (`src/agent.js`): max 5 tool rounds, then one tool-less wrap-up call. Inputs validated with JSON Schema-lite (`src/schema.js`).
- **Tools** (`src/tools.js`): `system_stats add_note read_notes remember open_app open_file find_files move_to_trash frontmost_app game_mode list_devices send_file`. OS work sits behind `src/platform/{win,mac}.js` (injectable). Paths go through `src/safepath.js`: default roots are Documents/Downloads/Desktop/Pictures/Music/Videos (never the whole home), no system dirs, no AppData/.ssh-style folders, no UNC/device paths, no links. Limits: 8 KB of arguments, 45 s per tool, 30 changes/min, 5000 entries per trashed folder, 10 files / 2 GB each for send_file. No shell, no permanent delete, no launching executables/scripts.
- **Game Mode** (`src/pcmanager.js`): read from PC Manager's local API through `%LOCALAPPDATA%BuiltByHariPC-Managerapi.json` (loopback + bearer token); without it the tool answers `unavailable`. **Nearby share**: pass `nearby: {listPeers(), send(files, peer)}` to `createEngine`; `send_file` only goes to a paired device from `listPeers`, otherwise `unavailable`.
- **Permission = full auto + undo**: every call is appended to `actions.log` (format in hari-app-kit `docs/CONVENTIONS.md`, no contents or prompts). Undo data (paths and sizes only) is in `actions.undo.jsonl`. `engine.undo(n, ids?)` restores from the Recycle Bin by original path (never overwrites), removes exactly the appended note text and the memory line (even after later edits elsewhere in the file). `engine.undoList()` = last 20 undoable actions with descriptions; `engine.actions()` feeds the actions panel (`win/ui/actions.js`). Dry-run flag logs without acting. Game Mode on pauses the agent and denies all tools (only a user undo can turn it off).
- **Memory** (`src/memory.js`): `- fact (source: local, date: YYYY-MM-DD)`, newest first, deduped, conflicts keep both, secrets refused. **Notes**: a plain Markdown folder.
- **Picker** (`src/picker.js`, `data/models.json`): RAM/VRAM/vendor/OS to a tier, Standard or Uncensored (huihui_ai abliterated) variant. All tags checked on ollama.com on 2026-11-30; unverified entries carry `verified:false`.
- **Persona** (`data/persona.md`): friendly, light roasts, never mean; `{{name}}` from config.

## Known gaps
- `open_app` undo is not available on Windows (cannot tell if it was already running); macOS quits it if it was not running. The mac adapter is not exercised on Windows.
- Tool calling on abliterated community models depends on their template; test after download.

Run tests: `npm test` (node:test, mock Ollama server, no model needed).
