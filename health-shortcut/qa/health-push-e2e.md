# Health Shortcut push - E2E report (30 Nov 2026)

## Verdict: PARTIAL PASS. No code bugs found in the functions. The HTTP route layer was NOT exercised live.

### Why no live HTTP test (environment, not code)
- The real phone task (HariAI-Phone, then named HarisGift-Phone) is Disabled and the mutex `Local\HarisGift-Phone` was free, so a test copy could start.
- The test copy (powershell.exe 5.1, -Port 48790, temp keys.json, temp Imports) exited with code 3 at phone-server.ps1:462. The listener raised "Access is denied" because there is no URL ACL for http://+:48790/. Per the rules I did not add one (admin).
- The PC's only LAN address is 192.168.x.x, and the connected network profile is currently Public. The server would have answered 503 even with an ACL (phone-server.ps1:488).
- Side effect: the failed start wrote one line ("listener start failed ... Access is denied") to the real phone.log (phone-server.ps1:28 hardcodes $Root\phone.log; there is no -LogPath). Harmless, but it means test runs touch the real log.
- No test server remains running. The temp folder was sent to the Recycle Bin. The real keys.json, health-keys.json and Imports were never touched.

### Function-level tests (PowerShell 5.1, functions extracted by AST from the real file, temp paths)
Tested: Get-Sha256Hex, New-HealthKey, Test-HealthKey, ConvertTo-HealthNum, ConvertTo-HealthPush, Save-HealthPush, Read-Json (functions at phone-server.ps1:60, 114-172).

| Case | Result |
|---|---|
| New-HealthKey | `hk_` + 43 chars, hash stored in health-keys.json (UTF-8 BOM, which Read-HealthKeyInfo handles) |
| 2nd key invalidates 1st | PASS (k1 False, k2 True) |
| Phone key / garbage / null as health key | PASS (all rejected) |
| good JSON steps 8421, sleep 7.4, weight_lb 180.2 | PASS |
| text numbers "8,421" and "7.4 hr" | PASS (8421, 7.4) |
| weight_kg 81.6 | PASS (179.9 lb) |
| weight_kg and weight_lb together | lb wins, kg ignored (OK) |
| date 3 days ago, and 7 days ago | PASS (7 days is accepted, inclusive) |
| date 10 days ago | 400 "within the last 7 days" |
| future date | 400 |
| bad date format | 400 |
| unknown field | 400 "Unknown field: foo" |
| steps 999999 / -5 / "abc" / true / [1] / {a:1} | 400 |
| `{}` | 400 "Nothing to save" |
| invalid JSON and `[1,2]` | 400 "Nothing was sent" |
| sleep_hours 0, or steps "" | 400 "Nothing to save" (sleep 0 is dropped, line 156) |
| steps 0 | saved as 0 |
| weight_lb 49 | 400 |
| Files | all valid JSON, UTF-8 without BOM, kind hg-health-push, v 1, date, receivedAt; same-second pushes get -1, -2 ... suffixes; no .tmp leftovers |
| health-last.json | {at,date,fields}, as the status route expects |

### Not tested live (read only, no bug seen)
- POST /api/health/key returns key and url (phone-server.ps1:598-604). It has a 10 s cooldown (:599), so a second key from the phone needs a wait.
- GET /api/health/status (:565-568), set=true and lastPush are built from health-keys.json and health-last.json.
- push with the health key on /api/health/status falls to the phone-key check and returns 401, since X-HG-Phone-Key is absent (:533-537).
- GET on push returns 405 before the key check (:516).
- wrong or phone key on push returns 401 (:517-520).
- A wrong health key calls Add-Failure and can trip the shared IP block (429) after repeated bad tries, so a Shortcut that is misconfigured will lock itself out for 10 minutes. By design, not a bug.

### Minor observations (low severity, not bugs per the spec)
1. phone-server.ps1:129 - the text-number parser takes the first number only: "7 h 30 min" saves sleep 7.0 (30 min lost), and EU-style "1.234,5" saves 1. Fine if the Shortcut sends plain numbers.
2. phone-server.ps1:164 - the file name uses seconds only (collisions are handled by the -N suffix, so fine).
3. phone-server.ps1:28 - the log path is fixed, so test copies write to the real phone.log.

### To finish the live test
Run from an Admin prompt once: `netsh http add urlacl url=http://+:48790/ user=<user>` (or use a port Setup-PhoneAccess.ps1 already covers), set the network to Private, then re-run with the same -KeysPath / -ImportPath temp args.
