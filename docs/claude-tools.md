# The AI brain and HariAI's tools

When your brain is the AI brain (through your own signed-in `claude` command), it can use the same PC tools as the local AI. Same names, same limits, same rate caps, same Actions list, same Undo.

## What the AI brain can do

- **Read-only tools** (system stats, find files, read notes, front app, list devices, Game Mode status) run straight away.
- **Tools that change things** (add a note, remember, open an app or file, move to Recycle Bin, turn Game Mode on, send a file) show a card: "Let the AI brain do this?" Nothing happens until you press **Allow**. Closing the card, Escape, or no answer within a minute counts as **no**, and Claude is told it was refused.
- Everything that runs is written to the Actions list as `cloud`, and can be undone there.
- The AI brain gets **no shell, no raw file write, no web fetch, no built-in tools**. Only what is already in HariAI's tool list.

## Text from another device

If the question came from your phone or another paired device, the AI brain may only use read-only tools. A changing tool still shows the card on this PC, marked as coming from another device, and only your yes on this PC lets it run. (Sending a file and remembering a fact always ask in that case.)

## Game Mode

While Game Mode is on, every tool is refused, with no card. Same as the local AI.

## How it works

1. HariAI keeps a small local bridge open on `127.0.0.1` (this PC only).
2. For each question it makes a one-time token and a temporary config file, then starts `claude -p` with only that config.
3. The `claude` command starts our tiny MCP server (`services/claude-tools/stdio.js`). It only passes messages to the bridge. The token decides if the question is "this PC" or "another device", so the AI brain cannot change that.
4. The bridge hands the call to the gate (`gate.js`), which asks you if needed, then calls the normal toolbox. The toolbox checks the input, size limits, rate cap, Game Mode and safe folders, and writes the undo journal.
5. When the `claude` command ends, the token and the config file are deleted.

## Flags used (checked with `claude --help`)

`--strict-mcp-config --mcp-config <file>` (only our server), `--allowedTools mcp__hariai__<name>,...` (only our tools), `--tools ""` (no built-in tools), `--setting-sources ""` (none of your `claude` settings, hooks or allow-lists), `--disable-slash-commands`. No `--settings`, and never an API key.

## For developers

- `services/claude-tools/index.js`: `createClaudeTools({ toolbox, confirm, dir })`, then `forRequest({ origin })` gives `{ args, cleanup }`.
- The only change in the AI brain is the block marked `S15 INTEGRATION POINT` in `electron/brains.js`. `chat({ origin })` takes `'local'` (default) or `'remote'`. The hub fallback passes `'remote'`.
- The card is `ui/toolask.js` (events `tool:ask` and `tool:answer`).
- Tests: `services/claude-tools/test/` use a fake `claude` that speaks MCP.
