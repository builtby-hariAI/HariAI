# Cleanup notes

Result of a read-through of every `.ps1`, `.py`, `.js`, `.html`, `.cmd`, `.vbs` in `legacy/app/`, `legacy/installer/`,
`legacy/health-shortcut/` and `legacy/vault/`. Line numbers are for the tree after this cleanup branch. Tests: `tests\Run-Tests.ps1`.

## Fixed in this pass

| Where | Problem | Fix |
|---|---|---|
| `health-shortcut/app/phone/phone.html` (id `learned`, `bqLearned`) | Two elements had `id="learned"` (a Brain Questions label and the Learned text box). `$('learned')` returned the label, so `.value.trim()` threw and the Log today form broke when typing. | Label renamed `bqLearned`. |
| `app/AILife/Life-Importers/weekly/Write-WeeklyNote.ps1:51-52,125` | Setting `ai.weekly.skipWhenGaming` was read but never used: the gaming check always ran. | The check now honours the setting (default on). |
| same, header comment | Said the task "also runs at logon". It has no logon trigger. | Comment corrected. Unused `$dayNames`, `$cpuAvg`, `$gpuAvg` removed. |
| `app/AILife/Launchers/Run-PendingAI.ps1:12-14,50-55` | Weekly marker and script were looked up under `<Developer>\AI`, ignoring a custom `aiRoot`; Ollama port hard-coded. | Paths come from the launcher's own folder; the Ollama port from `hariai-config.json` when present. |
| `app/AILife/Life-Importers/life_importers/notes.py:327` | `_recycle()` used `ctypes.windll`: an `AttributeError` (not caught) on macOS once more than 40 backups existed. | Raises `OSError` off Windows; old backups are kept, never deleted. |
| `life_importers/bank.py:192` | Dedupe key raised `KeyError` on a hand-edited transactions row missing a column. | Tolerant `.get()`. |
| `app/AILife/Voice/voice_service.py:3` | Docstring said idle exit after 15 min; the code default is 30 min (`--idle 1800`). | Docstring matches the code. |
| `app/AI/ollama-settings.py:10` | `KeyError` when `LOCALAPPDATA` is not set. | Clean "not found" message. |
| `health-shortcut/app/phone/phone-server.ps1:127-137,319,560,567` | `\d` matches non-ASCII digits in .NET, so such input threw (HTTP 500) instead of 400; the minute/hour unit words were accepted for every field ("450 min" steps became 8). Duplicate stray comment near the listener. | `[0-9]` patterns; unit words apply to `sleep_hours` only (security review items 3 and 4). |
| `health-shortcut/app/phone/Forget-Phones.ps1:15` | Did not stop a server running under `pwsh.exe`. | Also stops `pwsh.exe` (security review item 6). |
| `installer/Install-AISuite.ps1` | Unused `$DL`. | Removed. |
| every source file | No header. | `Built by Hari - MIT License` added (HTML: right after the doctype so it stays standards mode; `.cmd`: after `@echo off`; PowerShell files with comment help keep a blank line after it so `Get-Help` still works). |

## Left for review (risky or a design decision)

**Network and autostart**
1. `phone-server.ps1:465` listens on `http://+:48778/` (all interfaces). By design (a phone cannot reach 127.0.0.1); it only answers LAN addresses, only while every network is Private, only to paired phones, and exits when nothing is paired. Consider binding to the PC's private IPv4 only, and add a firewall rule scoped to the local subnet. `tests/test_repo_rules.py` allow-lists this one file.
2. `Pair-Phone.ps1` (in PC Manager, not in this repo) registers `HariAI-Phone` with a logon trigger: breaks "nothing at sign-in" (also in `README` and `ROADMAP`).
3. `life-server-snippet.ps1:803-861` starts a background runspace in the PC Manager helper that auto-imports files dropped in the Imports folder. Only while the helper runs, but it is an always-on loop; confirm that is wanted.
4. `Install-AISuite.ps1:74,91` stops every `ollama*` process in the fresh-install path (the `-UseExisting` path is careful). That also kills an Ollama the user is chatting with.
5. `Install-AISuite.ps1:12-19` sets persistent user environment variables (`OLLAMA_MODELS`, `HF_HOME`, ...). Backed up and documented, but it is a system-wide change.

**Missing or external files (dead references)**
6. `Pair-Phone.ps1`, `Setup-PhoneAccess.ps1`, `Test-Phone.ps1`, `voice-server-snippet.ps1`, `aichat-memory.ps1`, `life-os-spec.md` are referenced but live in PC Manager.
7. `Write-WeeklyNote.ps1:46` loads the life core out of `<Developer>\Developer - Hari\Tools\gift-modules\life-server-snippet.ps1`, `Run-PendingAI.ps1:13,15` and `voice_service.py:51`, `Write-WeeklyNote.ps1:21` use `Start Here\app\...`: personal/legacy PC Manager folder names. A standalone HariAI install (no PC Manager) cannot write the weekly note. Port: take these paths from config and ship the life core with HariAI.
8. `notes.py:322-323`: default backup folder is `<Developer>\Start Here\app\backups\life`; from a repo checkout `parents[3]` is `app\`. Override with `LIFE_BACKUP_ROOT`.
9. `cli.py:37`, `Write-WeeklyNote.ps1:20`: the vault folder is the template token `{{AI_NAME}}`; only correct after `Install-HariAI.ps1` filled it in. `voice_service.py:68` (`NAME_HINT`) is also a token.
10. `Start AI.ps1:15` and `Write-WeeklyNote.ps1:19`: vault = sibling of the AI root, ignores a custom `developerDir`.

**Hard-coded ports that ignore config:** 11434 (`Write-WeeklyNote.ps1:25`, `AI Chat (Ollama).cmd`, `phone-server.ps1:233`), 8188 and 7861 (`phone-server.ps1:233`), 48777 (helper), 48778, 48779. Only the launchers read `hariai-config.json`.

**Security review items still open** (`health-shortcut/qa/health-push-security.md`): 1 (the Shortcut key survives re-pairing; clear `health-keys.json` whenever `keys.json` changes), 5 (a date longer than 10 characters is truncated; kept because Shortcuts may send a full timestamp, decide and then require an exact length).

**Behaviour to confirm**
11. `voice_service.py:635-646`: if synthesis fails after the chunked headers were sent, `_dispatch` writes a normal 500 into the open chunked stream. Needs an in-stream error frame.
12. `voice_service.py:672` imports `msvcrt` (Windows only). Needed for the planned Mac orb.
13. `health.py:178`: steps use the largest single source per day, so a phone and a watch worn at different hours undercount. Safe choice, but a known limit.
14. `Install-AISuite.ps1:87-90`: ComfyUI `.7z` and uv `.zip` are checked by size only (open TODO in the file). Not fixable offline.
15. `Install-AISuite.ps1:112-125`: default chat models are community "abliterated" builds; the design asks for a Standard / Uncensored choice at setup, which the installer does not offer yet.
16. `voice-requirements.txt` pins `boto3`, `google-cloud-storage`, `wandb`, `bitsandbytes` (pulled in by dependencies of the voice stack). Large and unneeded at runtime; telemetry is switched off by env vars but trimming the list is better.
17. `Uninstall-HariAI.ps1:20-22` removes `HariAI-Memory` and the `HarisGift-*` tasks. `HariAI-Memory` is registered by PC Manager today (see `LEGACY-NAMES.md`).
18. `voice_studio.py:35` creates the output folder at import time; harmless but surprising for tests.
19. `Stop AI Studio` / `Stop Voice Studio` `.cmd` match processes by command line; they do not stop `voice_service.py` (it idles out).
20. `wiki-lint.ps1` uses `-Path` (wildcards) for folders; a vault path containing `[` would misbehave.

## PSScriptAnalyzer warnings left (not failures)
`Write-Log` shadows a name used by newer PowerShell modules (`Start AI.ps1`, `phone-server.ps1`); unapproved verbs `Redeem-PairCode`, `Plan-For`, `Clean-Name` (internal helpers; rename when next touched).
