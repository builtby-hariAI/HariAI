# Life importers ({{AI_NAME}})

Offline helpers behind PC Manager's life tracking. Python 3.12, standard library only, no network.
PC Manager runs them by itself; you never have to.

## What it does
- **Drop folder** `{{AI_NAME}}\00 Inbox\Imports\`: PC Manager notices new files, waits until they finish copying, then imports them and moves them to `Done\`.
  - Apple Health `export.zip` / `export.xml`: steps, sleep, weight, workouts into daily notes (last 90 days).
  - Bank or card CSV: `02 Areas\Money\Transactions\YYYY-MM.csv` (deduped) + `Months\YYYY-MM.md`.
  - Spotify streaming history JSON (or the zip): `music_minutes` per day.
  - Phone health pushes `health-push-YYYYMMDD-HHMMSS.json` (from the iPhone Shortcut): steps, sleep, weight per day; later pushes win, sleep keeps the longer value.
- Values you typed are never overwritten. Big or unclear bank files wait for your OK in PC Manager.
- Every file it changes is backed up first to `Start Here\app\backups\life\<file name>\` (newest 40 kept).

## By hand (optional)
```
cd %USERPROFILE%\Developer\AI\Life-Importers
uv run run_importers.py run          # import everything in the drop folder now
uv run run_importers.py plan         # just show what would change
uv run run_importers.py run --dry-run
```

## Weekly note
`weekly\Write-WeeklyNote.ps1` writes `05 Daily\Weekly\YYYY-Www.md` with the local AI (scheduled task `HariAI-Weekly`, legacy name `HarisGift-Weekly`; Sundays 19:00, retried hourly until Monday night; no logon trigger).
Try it without writing anything: `powershell -File weekly\Write-WeeklyNote.ps1 -DryRun -Force`.
After changing the time in Settings, run `weekly\Register-WeeklyTask.ps1` once.

Logs and state: `state\` (last-run.json, runs.jsonl, weekly.log).
