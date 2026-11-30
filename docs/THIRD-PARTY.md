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
