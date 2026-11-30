# Legacy names that stay on purpose

HariAI was split out of the older "Hari's Gift" build. These internal names are still shared with PC Manager (and
with copies of the old app that may still be installed), so renaming them on one side would make two copies run at
once or break pairing. **Do not rename them here until PC Manager's migration does it for both sides.**

| Name | Kind | Where | Why it stays |
|---|---|---|---|
| `Local\HarisGiftLifeWrite` | named mutex | `notes.py`, `life-server-snippet.ps1` | One lock for every writer of life data, including the PC Manager helper. |
| `Local\HarisGift-LifeAuto` | named mutex | `life-server-snippet.ps1` | One auto-import monitor per session. |
| `Local\HarisGift-Phone` | named mutex | `phone-server.ps1` | An old and a new phone server never run together. |
| `Local\HarisGiftPendingAI` | named mutex | `Run-PendingAI.ps1` | One pending-AI runner at a time. |
| `HarisGift-Weekly`, `HarisGift-Memory`, `HarisGift-Phone` | scheduled task names | `Register-WeeklyTask.ps1`, `Forget-Phones.ps1`, `Uninstall-HariAI.ps1` | Only used to find and remove tasks from older installs. |
| `harisGift.life.*` | browser localStorage keys | `life.js` | Shared with PC Manager's page; renaming drops users' cached view state. |
| `hg-health-push` (`kind`) | file format tag | `phone-server.ps1`, `healthpush.py`, `cli.py` | Wire format between the phone server and the importer; both sides must change together. |
| `X-HG-Token`, `X-HG-Phone-Key`, `X-HG-Health-Key`, `X-HG-Audio-Seconds`, `X-HG-Ms` | HTTP headers | phone server, voice service, pages | The Health Shortcut on phones already carries `X-HG-Health-Key`. |
| `HG*` function prefixes (`Get-HGLife...`), `HG_AI_ASSUME_UNLOADED` | code names | PowerShell snippets | Internal; the snippet is shared with PC Manager. |
| `gift-modules\` | folder name | `health-shortcut/gift-modules`, PC Manager `Tools\gift-modules` | Where PC Manager installs the Life page files. |

New code should use `HariAI-*` names. The current task names are `HariAI-Weekly`, `HariAI-Phone`, `HariAI-Memory`.

## For the port to the new PC Manager

- **`HariAI-Memory` is registered by PC Manager today**, not by this repo (nothing here calls
  `Register-ScheduledTask` for it). Its script (`aichat-memory.ps1`) and its pending marker
  (`state\pending-memory.json`) also live in PC Manager; `Run-PendingAI.ps1` only runs them. When PC Manager is
  rewritten, either move the registration into HariAI's installer (opt-in, no logon trigger) or keep it in
  PC Manager and keep the task name. `Uninstall-HariAI.ps1` already removes it by name.
- `HariAI-Phone` is registered by PC Manager's `Pair-Phone.ps1` (with a logon trigger today; should become
  start-on-demand).
- The mutex names above must be created identically by the Node rewrite (or replaced on both sides in one release).
