# Health Shortcut (iPhone health push) - in development

An add-on that lets an iPhone Shortcut send steps, sleep hours and (optionally) weight to the PC every night over the
home Wi-Fi. The phone server writes one small JSON file per push into the notes inbox, the Life importers read it and
fill in that day's note. A number typed by hand is never overwritten; if sleep is sent twice for a day the bigger value is kept.

Status: works at function level (see `qa\`), not yet tested live end to end. Not installed by `Install-AISuite.ps1`;
the phone server ships with PC Manager. See the roadmap for the planned encrypted phone link / Tailscale option.

Flow: iPhone Shortcut -> POST /api/health/push (phone server, port 48778) -> `health-push-<stamp>.json` in
`<vault>\00 Inbox\Imports` -> Life importer (`app\AILife\Life-Importers`: `cli.py` + `healthpush.py`) -> daily note
properties -> PC Manager's Life page shows it as "Phone health".

## Privacy and network

- The phone server is the one part that listens on the LAN (a phone cannot reach 127.0.0.1). It answers only while
  every connected network profile is **Private**, only to paired phones, and the health key can do nothing but push.
- It runs only after a phone is paired (scheduled task `HariAI-Phone`, legacy name `HarisGift-Phone`).
  `Forget-Phones.ps1` unpairs everything and disables the task. Known gap: PC Manager's `Pair-Phone.ps1` currently
  registers that task with a logon trigger, which breaks the "nothing starts at sign-in" rule; it should become
  start-on-demand (see the roadmap).
- No accounts, no cloud. Keys are stored only as SHA-256 hashes. Never commit `keys.json`, `health-keys.json`,
  `health-last.json`, `token.dat`, `voice-token.dat` or `phone.log` (they are in `.gitignore`).

## Files

Paths on an installed PC are relative to the Developer folder (`%USERPROFILE%\Developer` by default).

| File here | Installed path (under Developer) | What it does |
|---|---|---|
| app\phone\phone-server.ps1 | Start Here\app\phone\phone-server.ps1 | Phone web server: Shortcut-only key (hash in health-keys.json), `ConvertTo-HealthPush` (validation), `Save-HealthPush` (writes the inbox file and health-last.json), routes /api/health/key, /api/health/status, /api/health/push. |
| app\phone\phone.html | Start Here\app\phone\phone.html | Phone page. "Health Shortcut" card (`id="hsCard"`) on the Log today tab: make a key, copy the address and key, see the last push. |
| app\phone\Forget-Phones.ps1 | Start Here\app\phone\Forget-Phones.ps1 | Unpairs every phone, clears the Shortcut key and its last-push record, disables the phone task. |
| gift-modules\life-server-snippet.ps1 | (PC Manager) Tools\gift-modules\ | Server side of the Life page. Recognises `health-push-*.json` as kind `health-push`. |
| gift-modules\life.js | (PC Manager) Tools\gift-modules\ | Life page UI. Shows the kind with the label "Phone health". |
| guide\Phone health Shortcut.md | `<vault>\03 Resources\` | Step by step guide for building the iPhone Shortcut and the 11 PM automation. |
| qa\ | - | Function-level test report and security review. |

The importer side (`healthpush.py`, `cli.py`) lives in `app\AILife\Life-Importers`.

Template tokens such as `{{AI_NAME}}` and `{{OWNER_PLAIN}}` are filled in by the installer from `config.json`.

## API

All on the phone server, `http://<pc-lan-address>:48778`. The PC network profile must be Private and the phone must be paired.

| Route | Auth | What |
|---|---|---|
| POST /api/health/key | phone key (header X-HG-Phone-Key, set by the phone page) | Makes a NEW Shortcut-only key; the old one stops working. Returns `{ok, key, url}`. The key starts with `hk_` and is shown once; only its SHA-256 is stored. 10 second cooldown (429). |
| GET /api/health/status | phone key | Returns `{set, created, lastPush}` for the card. |
| POST /api/health/push | header **X-HG-Health-Key** only | Saves one day of numbers. |

Push body (JSON, max 2048 bytes). Unknown fields give 400.

| Field | Meaning | Limits |
|---|---|---|
| date | optional, `YYYY-MM-DD` | today back to 7 days ago (inclusive); not in the future |
| steps | number | 0 to 200000, saved as a whole number |
| sleep_hours | number | 0 to 24, rounded to 0.1; 0 is dropped |
| weight_lb | number | 50 to 700 |
| weight_kg | number | 23 to 317, converted to lb; if both are sent, lb wins |

Numbers may be text: `"8,421"`, `"7.4 hr"`, `"450 min"` (sleep, converted to hours). At least one of steps,
sleep_hours or weight is needed, or the answer is 400 "Nothing to save".

Answers: 200 `{ok:true, message:"Saved for 2026-11-30: 8421 steps, 7.4 h sleep, 180 lb."}`; 400 `{error}`; 401 wrong
or old key; 405 not POST; 413 body too large; 429 too many wrong keys (IP block, 10 minutes) or too many requests.

Files written:
- `<vault>\00 Inbox\Imports\health-push-<yyyyMMdd-HHmmss>[-N].json` with `{kind:"hg-health-push", v:1, date, steps?, sleep_hours?, weight_lb?, receivedAt}` (UTF-8, no BOM).
- `Start Here\app\phone\health-keys.json` (`{hash, created}`) and `health-last.json` (`{at, date, fields}`). Both are private.

## How to test

Function-level test (no network, no admin), as in `qa\health-push-e2e.md`:
1. Use Windows PowerShell 5.1.
2. Parse `phone-server.ps1` with the PowerShell AST and extract only these functions: Get-Sha256Hex, New-HealthKey,
   Test-HealthKey, ConvertTo-HealthNum, ConvertTo-HealthPush, Save-HealthPush, Read-Json. Dot-source them, never run the whole script.
3. Point `$HealthKeysFile`, `$HealthLastFile`, `$ImportDir`, `$Root` at a temp folder.
4. Call them with good and bad inputs (text numbers, kg vs lb, date edges, unknown field, out of range, empty body).
5. Importer side: `python -I -c "..."` against `healthpush.parse(Path(...))` with sample files.

Live test: the phone server needs a URL ACL for its port (admin, once), the PC network set to Private and a paired phone.
Then make a key on the phone page and POST `{"steps":1234,"sleep_hours":7.2}` with header `X-HG-Health-Key`.

## Ideas next

- More metrics: resting heart rate, HRV, active energy, workouts.
- Morning sleep-only push (sleep is known after waking up).
- One-time import of past days from an Apple Health export (`health.py` already reads export.xml).
- Fix the open items in `qa\health-push-security.md` (weight range mismatch, Unicode digits, date prefix).
