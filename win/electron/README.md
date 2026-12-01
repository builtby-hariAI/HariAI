<!-- Built by Hari - MIT License -->
# electron/: the HariAI window (main process)

`npm install` then `npm start` in `win/`. `npm test` runs every test (node:test, no model or Electron needed).

| File | Job |
|---|---|
| `main.js` | One sandboxed window (context isolation, show when ready, throttling on, no permissions), `hari://app/` file protocol with a strict CSP, single instance, software rendering for low RAM. Nothing at sign-in. |
| `preload.js` / `routes.js` | The only bridge: a fixed list of channels. A test keeps them identical. |
| `shell.js` | The controller. Wires `ai/core` `createEngine` with injected providers (fetch, spawn, PC Manager link, clipboard, key storage), so tests use mocks. |
| `runtime.js` | Starts Ollama only on a user action (send, Wake, wizard download or test); unloads after idle; stops it again if HariAI started it. |
| `brains.js` | Local Ollama (default), or optional AI brain: the user's logged-in `claude -p` CLI (no key) or their own key. The AI brain is off until the user turns it on. |
| `pcm.js` | Reads PC Manager's local API (Game Mode) through its discovery file when present; otherwise quietly "none". |
| `aisetup.js` | Wizard back end: system check, catalogue, recommendation, model pull, quick test. |
| `settings.js` | Settings file and the encrypted AI key (Electron safeStorage, never in settings.json). |

Env for testing: `HARIAI_USER_DATA` (data folder), `HARIAI_OLLAMA_HOST` (a local address only), `HARIAI_GPU=1` (hardware rendering).
The UI is in `ui/` (`app.*`, `chat.*`, `wizard.js`) on the vendored kit theme in `vendor/hari-app-kit/`.
