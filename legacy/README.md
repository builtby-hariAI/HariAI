# HariAI

A local, private AI for a Windows gaming PC. Chat, voice, a second brain in Obsidian and life tracking, all running
on your own machine through [Ollama](https://ollama.com). No accounts, no cloud, no telemetry.

HariAI works on its own, or as an add-on to **PC Manager** (the dashboard / Game Mode / sensors app, separate repo).

## Features

- **Local AI chat** through Ollama (Smart chat, Fast chat, Vision, Code helper, Reasoning, notes search embeddings).
  Model names are config values; the defaults are community "abliterated" builds sized to your graphics card.
- **Voice orb, push to talk**: speech to text with Whisper (faster-whisper large-v3-turbo), answers spoken with Kokoro TTS.
  The voice service listens on 127.0.0.1 only and starts on demand.
- **Voice Studio** (Gradio, 127.0.0.1:7861): text to speech, voice clone (F5-TTS), transcription.
- **AI Studio** (ComfyUI, 127.0.0.1:8188): ready workflows for photos, anime, FLUX, text/image to video and songs.
- **Second brain**: the "AILife" Obsidian vault template (`vault\`) with skills, a wiki the AI maintains, standing facts,
  daily and weekly notes. The AI cites the notes it used.
- **Memory, "Learned today"**: facts the AI picked up are queued for you to review; nothing is saved silently.
- **Life importers** (`app\AILife\Life-Importers`): Apple Health export, bank CSV, Spotify history and the iPhone
  health push, merged into daily notes without overwriting anything you typed. Standard-library Python, offline.
- **Weekly note**: a Sunday "your week" recap written by the local AI from your own numbers.
- **Health Shortcut** (in development, `health-shortcut\`): an iPhone Shortcut sends steps, sleep and weight at night.
- **Personality**: talks like a friend who roasts you a little, never mean. Your name is a config value (default "Hari").

## House rules (built in)

- The AI **never turns on by itself**. It wakes only when you tap the orb, send a message or start it yourself.
  Background jobs that need it (weekly note, memory step) leave a "pending" marker and run after you wake it.
- **Nothing starts at sign-in.** The installer even removes Ollama's own startup shortcut.
- **Gaming comes first.** PC Manager's Game Mode stops the AI; the background jobs skip while a game runs.
- **Local only.** Every server binds to `127.0.0.1` (config refuses any other host). The one exception is the
  optional phone server in `health-shortcut\`, which answers paired phones on a Private home network only.
- **No accounts, no API keys.** Downloads come from no-login sources (Ollama, GitHub releases, Hugging Face).

## Requirements

- Windows 10 or 11, Windows PowerShell 5.1 (built in).
- For images, video, songs and voice: an NVIDIA GPU with 4 GB+ VRAM (12 GB+ for the full set). Without one, the chat
  still runs on the CPU with small models.
- Disk: from about 10 GB (cpu tier) to about 100 GB (full tier). The installer shows the estimate and asks first.
- Optional: [Obsidian](https://obsidian.md) for the vault, VS Code with the Continue extension.

## Install

### Standalone

```powershell
# 1. (optional) settings: copy and edit
copy config.example.json config.json

# 2. local AI suite: Ollama, ComfyUI, Voice Studio (+ models). Plan first:
installer\Install-AISuite.cmd -WhatIf
installer\Install-AISuite.cmd

# already have Ollama / ComfyUI? reuse them, nothing is re-downloaded:
installer\Install-AISuite.cmd -UseExisting

# 3. vault, launcher, voice service, importers (no downloads)
installer\Install-HariAI.cmd                       # add -RegisterWeeklyTask for the Sunday note
```

Remove: `installer\Uninstall-HariAI.cmd` (tasks and shortcuts only; your notes and models stay).

### As a PC Manager add-on

PC Manager's installer calls `Install-AISuite.ps1` and copies `app\AILife` plus `vault\` (as `payload\AILife\Vault`)
with the same template tokens. `Install-AISuite.ps1` looks for `payload\AI` next to itself first, then `app\AI` in
this repo, so the same script works in both layouts.

## Configuration

`config.json` (git-ignored; start from `config.example.json`). Empty values mean "default".

| Key | Default | What |
|---|---|---|
| `ownerName` | `Hari` | Your name: the AI talks to you by it, Whisper gets it as a hint. |
| `aiName` | `HariAI` | Name of the AI and of the vault folder. |
| `wakeWord` | `Hey Hari` | Reserved for the planned wake word (today the orb is push to talk). |
| `developerDir` / `aiRoot` | `%USERPROFILE%\Developer` / `<developerDir>\AI` | Where the vault and the AI files go. |
| `useExisting` | `false` | Same as `-UseExisting`: reuse installed Ollama / ComfyUI, skip their downloads. |
| `existingRoots` | `[]` | Folders to look in for an existing install, e.g. `["G:\\AI"]` (`<root>\ComfyUI`, `<root>\Ollama`). |
| `ollama.url` / `.exe` / `.modelsDir` | `http://127.0.0.1:11434` / auto / auto | Local Ollama. |
| `models.chat`, `vision`, `fast`, `tiny`, `code`, `reasoning`, `embed` | tier default | Ollama model per slot. |
| `comfyui.path` / `.url` | `<aiRoot>\ComfyUI` / `http://127.0.0.1:8188` | ComfyUI portable folder and local URL. |
| `voice.dir` | `<aiRoot>\Voice` | Voice Studio / Whisper / Kokoro folder used by the launchers. |

`Install-AISuite.ps1` writes the resolved values to `<aiRoot>\Launchers\hariai-config.json` for the launchers.
Text files with `{{AI_NAME}}`, `{{OWNER_PLAIN}}`, `{{CHAT_MODEL}}` ... are filled in from the config while installing.

## Layout

```
installer\        Install-AISuite (models + apps), Install-HariAI (vault + launcher + importers), Uninstall-HariAI
app\AI\           launchers, ComfyUI workflows, Voice Studio, Continue rules, Ollama app settings helper
app\AILife\       "Start AI" launcher, pending-AI runner, voice service (orb), life importers, weekly note
vault\            the Obsidian vault template (second brain)
health-shortcut\  iPhone health push add-on (in development)
docs\             roadmap, third-party notices
```

## Privacy

Everything stays on the PC. Your notes, imports, logs, tokens, phone keys and models are never part of this repo
(see `.gitignore`). The Smart Second Brain Obsidian plugin is a third-party plugin and is not bundled; `00 Start Here`
in the vault explains how to add it and point it at your local Ollama.

## Tests

```
powershell -ExecutionPolicy Bypass -File tests\Run-Tests.ps1
```

Runs everything locally: Python unit tests (made-up data only), PowerShell parse check, PSScriptAnalyzer, phone-server
function tests and a secrets scan (uses gitleaks only if it is already installed). Nothing runs on GitHub.

## License

MIT, see [LICENSE](LICENSE). Downloaded components keep their own licenses: see [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).
