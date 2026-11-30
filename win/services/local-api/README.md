<!-- Built by Hari - MIT License -->
# HariAI local API (v1)

Read-only-by-default HTTP API on `127.0.0.1`, so other apps on the same machine can read HariAI state. Stable and versioned: `/v1` will not change shape; additions only, breaking changes go to `/v2`.

## Security
- Binds to `127.0.0.1` only (random port, or a configured one). Non-loopback peers, a foreign `Host` header (DNS rebinding) and any `Origin` header (CORS is off) get `403`.
- Every request needs `Authorization: Bearer <token>`. The token is random, per install, stored in `<dataDir>/local-api.token` with owner-only permissions (`chmod 600`, or `icacls` on Windows).
- Request bodies are capped at 16 KB, headers at 8 KB. `POST /v1/memory` is disabled unless `allowWrite: true`.

## Discovery
On start the app writes `<dataDir>/local-api.json`:
```json
{ "apiVersion": 1, "host": "127.0.0.1", "port": 53124, "tokenPath": "<dataDir>/local-api.token", "pid": 1234 }
```
Read the port and token path from it; it is removed on clean shutdown (check `pid` if it might be stale).

## Endpoints
| Method + path | Returns |
|---|---|
| `GET /v1` | version info and endpoint list |
| `GET /v1/system_stats` | live stats object (schema: PC Manager `live.json` / `docs/MAC.md`; `schema: 1`). `503` if no provider |
| `GET /v1/memory` | `{count, entries:[{fact, source, date}]}` parsed from memory.md |
| `POST /v1/memory` | (only if write enabled) body `{"fact","source":"claude\|local\|owner","date?"}` appends one line; refuses secret-looking facts |
| `GET /v1/notes` | `{notes:[{path,size,modified}]}` (`.md`/`.txt`, no dotfiles or symlinks) |
| `GET /v1/notes?path=sub/a.md` | `{path, content}` (`404` for anything outside the notes folder) |
| `GET /v1/game_mode` | `{active:boolean, since:string\|null}` |

## Example
```sh
DATA="$APPDATA/HariAI"                 # your app data dir
PORT=$(node -p "require('$DATA/local-api.json').port")
TOKEN=$(cat "$DATA/local-api.token")
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT/v1/system_stats"
```

## Embedding (Electron main)
```js
const { createLocalApi } = require('./services/local-api');
const api = createLocalApi({ dataDir, memoryPath, notesDir, appVersion,
  getSystemStats: () => latestStats, getGameMode: () => ({ active, since }) });
await api.start();
```
Tests: `node --test services/local-api/test/api.test.js`
