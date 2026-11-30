# Third-party components

HariAI's own code is MIT (see LICENSE). The installer downloads the components below from their publishers at
install time; none of them is stored in this repo. Each keeps its own license: read the linked page before use,
especially for the model weights (some are non-commercial or carry use restrictions).

| Component | Source | License (check the source) |
|---|---|---|
| Ollama | github.com/ollama/ollama, ollama.com | MIT |
| ComfyUI (portable) | github.com/comfyanonymous/ComfyUI | GPL-3.0 |
| uv | github.com/astral-sh/uv | MIT or Apache-2.0 |
| kokoro-onnx + Kokoro voices | github.com/thewh1teagle/kokoro-onnx, hexgrad/Kokoro-82M | MIT (code), Apache-2.0 (model) |
| faster-whisper large-v3-turbo (CTranslate2) | huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo | MIT (Whisper) |
| F5-TTS + Vocos vocoder | huggingface.co/SWivid/F5-TTS, charactr/vocos-mel-24khz | see model cards (F5-TTS weights: CC-BY-NC-4.0) |
| Juggernaut XL v9 | huggingface.co/RunDiffusion/Juggernaut-XL-v9 | see model card |
| Illustrious XL v0.1 | huggingface.co/OnomaAIResearch/Illustrious-xl-early-release-v0 | see model card |
| FLUX.1 schnell (fp8 repackage) | huggingface.co/Comfy-Org/flux1-schnell | Apache-2.0 |
| Wan 2.2 TI2V 5B + UMT5 + VAE | huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged | see model card |
| ACE-Step v1 3.5B | huggingface.co/Comfy-Org/ACE-Step_ComfyUI_repackaged | see model card |
| Real-ESRGAN x4plus | huggingface.co/Comfy-Org/Real-ESRGAN_repackaged | BSD-3-Clause |
| Chat models (huihui_ai "abliterated" Qwen3, Qwen2.5-VL, Qwen2.5-Coder, DeepSeek-R1 distill) | ollama.com/huihui_ai | see each model page (community builds of the original models) |
| nomic-embed-text | ollama.com/library/nomic-embed-text | Apache-2.0 |
| Python packages for Voice Studio (torch, gradio, f5-tts, ...) | pypi.org, download.pytorch.org | see `app\AI\Voice\voice-requirements.txt` and each package |
| Smart Second Brain (Obsidian plugin, optional, installed by the user) | Obsidian Community plugins | see the plugin's repository |

"Abliterated" models are third-party builds with the refusal behaviour removed. Pick the models you want in
`config.json` ("models"); the installer never pulls a model you did not configure or that the tier default does not list.

## HariAI for Windows: voice, notices and licence rules (30 Nov 2026)

- **Natural voice (kokoro-js) is never bundled.** `kokoro-js` pulls `phonemizer`, which embeds eSpeak NG (GPL-3). The "Natural voice" button in Settings > AI first shows
  "This optional voice uses eSpeak NG, GPL-3. It runs as a separate program on your PC.", then installs `kokoro-js` with npm into `<appData>/voice` on the user's PC. It runs as its own
  child process (`kokoro-worker.mjs`). If the install fails the Windows voice keeps working. `electron-builder.yml` excludes any `node_modules` under our own folders, and
  `win/scripts/third-party-notices.js` fails the build if kokoro-js, phonemizer, eSpeak, F5-TTS or a wake-word model is in the bundled tree.
- **Build-time gate and notices.** `npm run dist:win` / `dist:win:dir` first run `win/scripts/third-party-notices.js`: it fails on GPL, AGPL, non-commercial (NC), UNLICENSED or unknown
  licences among the bundled npm packages, and writes `win/legal/THIRD-PARTY-NOTICES.txt` (generated, not committed, shipped in the app, shown in Settings > About > Licenses).
  Optional downloads (whisper.cpp, Whisper models, Kokoro model, kokoro-js, eSpeak NG) are listed in their own section as "not in the installer".
- **sherpa-onnx TTS and espeak-ng (answer, not adopted yet).** sherpa-onnx itself is Apache-2.0, but its released Kokoro (and VITS/Piper) TTS packs, for example `kokoro-en-v0_19`,
  ship an `espeak-ng-data` folder and the config takes a `dataDir` pointing at it, so today they DO need espeak-ng data (GPL-3). The sherpa-onnx project has an open issue to remove the
  espeak-ng / piper-phonemize dependency to stay Apache-2.0 clean (k2-fsa/sherpa-onnx #3731). Switching engines would not remove the licence question until a pack without
  espeak-ng-data is released and checked. Decision: keep kokoro-js as an on-demand, separate-process install; re-check sherpa-onnx packs (read LICENSE/NOTICE, list the pack files) before any switch.
- **Kept out of the app:** non-commercial models (F5-TTS weights, CC-BY-NC-4.0) and wake-word models (openWakeWord pretrained models, CC BY-NC-SA). Wake word is push-to-talk only for now.
