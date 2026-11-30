<!-- Built by Hari - MIT License -->
# HariAI voice engine (`@hariai/voice`)

Push to talk in, spoken reply out. A Node package (no dependencies) for the Electron main process. Windows and macOS.

Rules it enforces (from `hari-app-kit/docs/DESIGN.md`):

- Spoken replies only follow a spoken question (`speak()` throws `NOT_ARMED` otherwise; the voice-test button passes `userInitiated: true`).
- Never starts by itself: nothing runs until the first `startListening()` / `speak()`. Nothing at sign-in.
- Unloads after idle (default 5 min): child processes are killed, RAM returns to zero.
- Game Mode on = recording cancelled, in-flight transcription aborted, children killed, new calls throw `GAME_MODE`. Turning it off does not restart anything.
- Mic is opened only between push-to-talk start and stop. No audio or text is written anywhere except short-lived temp files that are deleted straight after use.

## What exists already (HariAI legacy, Windows only)

`AILife/Voice/voice_service.py` is a Python HTTP service on 127.0.0.1:48779 (faster-whisper large-v3-turbo on CUDA + Kokoro ONNX on CPU, 15 min idle exit), started by a PowerShell helper from `Voice Studio`'s venv. That venv is a multi-GB torch/gradio stack (`AI/Voice/voice-requirements.txt`). It cannot ship in a light cross-platform installer, so this package replaces it with small native pieces.

## Design choices

| Piece | Choice | Why |
|---|---|---|
| STT | whisper.cpp `whisper-cli`, one child process per utterance | No Python, tiny binary (9 MB on Windows), Metal on Apple Silicon, CUDA or CPU on Windows. Per-utterance spawn means zero idle RAM; the cost is a 0.3 to 1 s model load per phrase for `base.en`. A long-lived `whisper-server` can be added later if that feels slow. |
| TTS | Kokoro-82M via `kokoro-js` (onnxruntime-node), run in a worker child (`src/kokoro-worker.mjs`) | Reuses the same Kokoro voices the legacy service used, no Python. The 8-bit `q8f16` file is 86 MB (vs 326 MB fp32); kokoro-js 1.2.1 rejects the dtype name `q8f16`, so the worker asks for `q8` (the 92 MB `model_quantized.onnx`). Worker is killed on unload. The Python service was rejected: torch/venv size and a second runtime to install. |
| Fallback | SAPI (`System.Speech` via PowerShell) on Windows, `say` on macOS | Works with nothing installed. Used when Kokoro is missing, fails to start, or fails to speak. Text is passed via env/argv, never interpolated into a shell string. |
| Mic | Renderer `getUserMedia` + AudioWorklet (`src/mic-capture.js`), 16 kHz mono PCM16 chunks sent to main over IPC | Same code on both OSes, no native audio module. |
| Downloads | `src/models.js`: HTTPS with redirects, `.part` file, SHA-256 check, atomic rename | Everything lands in `<appData>/voice/{models,bin,tmp}`. |

## Usage (main process)

```js
const { VoiceEngine } = require('./ai/voice/src');
const voice = new VoiceEngine({
  appData: app.getPath('userData'),
  whisperModelName: 'base.en',
  kokoro: { args: [path.join(__dirname, 'ai/voice/src/kokoro-worker.mjs')],
            env: { HARI_VOICE_MODULES: '<appData>/voice/node_modules' } },   // null = OS speech only
  idleMs: 5 * 60 * 1000,
  defaultVoice: 'af_heart',
});
voice.on('level', (l) => orbWindow.send('voice:level', l));   // 0..1 for the orb
ipcMain.handle('voice:start',  () => voice.startListening());
ipcMain.on('voice:audio',      (_e, chunk) => voice.pushAudio(Buffer.from(chunk)));
ipcMain.handle('voice:stop',   () => voice.stopListening());   // -> transcript, arms one spoken reply
ipcMain.handle('voice:cancel', () => voice.cancelListening());
ipcMain.handle('voice:speak',  (_e, text, o) => voice.speak(text, o)); // -> {wav, engine}; renderer plays the WAV
gameMode.on('change', (on) => voice.setGameMode(on));
```

Also: `status()`, `listVoices()`, `setVoice(id)`, `finishReply()` (call when the answer to a spoken question is done so later typed chats stay silent), `shutdown()`.

Setup wizard helpers: `models.ensureWhisperModel(dirs, name, {onProgress})` and `models.ensureWhisperBinary(dirs, asset, {onProgress})`. Kokoro is installed by running `npm i kokoro-js` into `<appData>/voice` (from a button in Settings; first synthesis downloads the model through kokoro-js's own cache).

## Sizes, RAM

URLs and SHA-256 are in `data/manifest.json` (HEAD-checked 2026-11-30; hashes are the Hugging Face LFS oids and the GitHub release digests). RAM figures for Whisper are from the whisper.cpp README; Kokoro RAM is an estimate, not measured here.

| Item | Download | RAM while running |
|---|---|---|
| whisper.cpp Windows x64 CPU zip | 9 MB | n/a |
| whisper.cpp Windows x64 CUDA 12.4 zip | 736 MB (bundles CUDA runtime DLLs) | n/a |
| whisper.cpp macOS universal (Metal) | bundled in app, about 3 MB | n/a |
| Whisper `tiny.en` | 78 MB | about 0.3 GB |
| Whisper `base.en` (default) | 148 MB | about 0.4 GB |
| Whisper `small.en` | 488 MB | about 0.9 GB |
| Whisper `large-v3-turbo-q5_0` | 574 MB | about 1.5 GB (estimate) |
| Kokoro-82M `q8f16` ONNX | 86 MB | about 0.3 to 0.5 GB (estimate) |
| Kokoro voices | about 0.5 MB each, 55 voices | negligible |
| Idle (unloaded) | | 0 MB beyond the Electron main process |

## Licenses

| Component | License | Verified |
|---|---|---|
| whisper.cpp | MIT | GitHub license API: MIT |
| Whisper model weights (OpenAI) | MIT | Hugging Face `ggerganov/whisper.cpp` card: mit |
| Kokoro-82M weights | Apache-2.0 | Hugging Face `onnx-community/Kokoro-82M-v1.0-ONNX` card: apache-2.0 |
| hexgrad/kokoro | Apache-2.0 | GitHub license API: Apache-2.0 |
| kokoro-js (npm 1.2.1) | Apache-2.0 | npm metadata |
| onnxruntime-node | MIT | not re-checked here; confirm when bundling |
| CUDA runtime DLLs in the CUDA zip | NVIDIA EULA | Redistribution terms must be checked before bundling instead of downloading |

Credit all of them in About and the licenses file. eSpeak-NG (used by Kokoro phonemizers) is GPL-3.0 when linked natively; `kokoro-js` uses the pure-JS `phonemizer` package, so check its license in the THIRD-PARTY list before release.

## Platform matrix

| | Windows 10/11 x64 | Windows arm64 | macOS Apple Silicon | macOS Intel |
|---|---|---|---|---|
| whisper.cpp | downloaded zip (CPU) or CUDA zip | downloaded CPU zip | bundled universal binary, Metal | same binary, CPU |
| Kokoro | kokoro-js, CPU | kokoro-js, CPU | kokoro-js, CPU | kokoro-js, CPU |
| OS fallback | SAPI | SAPI | `say` | `say` |
| Mic | getUserMedia | getUserMedia | getUserMedia (needs mic permission, `NSMicrophoneUsageDescription`) | same |
| Game Mode | pauses voice | pauses voice | no Game Mode in v1 | same |

macOS caveat: upstream whisper.cpp publishes no macOS CLI binary (only an xcframework), so the release build must compile `whisper-cli` for arm64 and x86_64 (`-DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON`), `lipo` them, and ship the result in app resources. Whisper's newest release tag `v1.9.6` has no binary assets; `b5907` is the newest tag that does, so that is the pinned one.

## Not verified here

- Real run on Windows 11 (30 Nov 2026): whisper.cpp b5907 + tiny.en transcribed a SAPI clip correctly; Kokoro via kokoro-js 1.2.1 synthesized speech (cache 89 MB, node_modules 411 MB). Mic capture and playback in a real Electron window are not yet run.
- SAPI and `say` commands are covered by command-shape tests only.
- Pin and test `kokoro-js` on a real machine before release; the worker is the only place that touches its API.

## Tests

```
cd ai/voice
npm test        # node:test, 35 tests, fake whisper/kokoro/say scripts, local HTTP server for downloads
```
