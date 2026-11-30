# Health Shortcut security review (read-only)

Scope: phone-server.ps1 (health code 109-176, route 519-530, status 569-572, key route 602-608), phone.html (card 204-212, wiring 499-508), Forget-Phones.ps1, healthpush.py, cli.py. Backup at Backups\2026-11-30\health-push\ predates the feature; the diff is health-only additions (Forget-Phones.ps1 adds lines 6-8). phone-server.ps1 was edited at 12:33:51 during the review; the ConvertTo-HealthNum block (129-132) is new. This report reflects the current version.

## Findings, ranked

1. MEDIUM - Health key survives unpairing other than Forget-Phones.
   phone-server.ps1:113, 120-122 validate and accept the key from health-keys.json regardless of phone state. Only Forget-Phones.ps1:7-8 clears it. Pair-Phone.ps1 and any manual deletion of keys.json leave the Shortcut key valid after re-pairing.
   Fix: clear health-keys.json whenever keys.json is emptied or re-paired, or tie the key to the pairing.

2. LOW-MEDIUM - Weight range mismatch with importer.
   phone-server.ps1:150 allows weight_kg up to 320, and 161 converts to up to 705.5 lb. healthpush.py:47 rejects weight_lb above 700. The server saves the file, the importer raises, cli.py:172 catches it, and the file stays in Imports.
   Fix: cap weight_kg at 317.5 or check the converted value.

3. LOW - Unicode digits cause 500, not 400.
   phone-server.ps1:129, 131, 133 use \d, which in .NET matches non-ASCII digits (confirmed: PowerShell -match on an Arabic-Indic digit is true). [double]::Parse then throws at 130, 132 or 135. The outer catch (near the end of the request loop) returns 500 and logs. The server does not crash.
   Fix: use [0-9] in all three patterns.

4. LOW - Minute and hour units accepted for every field.
   phone-server.ps1:131-132 accepts "450 min" for any field, so steps "450 min" becomes 7.5 and then 8 steps.
   Fix: apply the minute/hour parsing only to sleep_hours.

5. LOW - Date prefix truncation.
   phone-server.ps1:143 truncates to 10 characters before parsing, so "2026-11-30 anything" is accepted.
   Fix: require the exact length of 10.

6. LOW - Forget-Phones stop logic.
   Forget-Phones.ps1:12 stops only powershell.exe processes. A server started under pwsh is not stopped; it exits on its own within 60 s (phone-server.ps1:481) because no phones are paired. health-last.json (phone-server.ps1:174) is not cleared; it holds only the last push time and date, not values.

7. INFO - Non-constant-time key compare.
   phone-server.ps1:122 uses -eq. Negligible for a 256-bit random key.

8. INFO - Key creation throttle is global.
   phone-server.ps1:603 allows one key creation per 10 s for all clients. Phone key is required, so acceptable.

9. INFO - Health values persist on disk.
   Push files are kept in Imports and then Done (cli.py moves processed files to Done/). Privacy note only.

10. INFO - No tests for the health route.
    Test-Phone.ps1 has no health coverage (grep found none).

## Checks that pass

- Health key can only push: phone-server.ps1:521 is the only check for X-HG-Health-Key. The phone-key path (542-543) reads only X-HG-Phone-Key, so the health key cannot reach other routes.
- No client paths: Save-HealthPush (166-176) uses a fixed folder and a timestamp name. The date is validated as content only (143-147).
- Body limit: Read-Body (443-450) is bounded and the push route uses 2048 bytes (526).
- Parsing: fields are whitelisted (139), types checked (153-155), ranges enforced (156). Only numbers and a validated date reach the file.
- Ranges: steps 0-200000, sleep 0-24, weight_lb 50-700, weight_kg 23-320 (150). See finding 2 for the mismatch.
- Brute force: wrong health keys call Add-Failure (191) and Test-Blocked (198) at 522-523 (10 per minute, 10-minute block). A valid key passes before the block check, consistent with the phone key.
- Rate limit: Test-Budget (381-389) allows 30 writes per minute per IP, checked at 525 after the key check.
- Storage: only the SHA-256 hash is stored (117). The key is not written to logs (Write-Log at 523 and 527 records only the IP).
- Shown once: the key appears only in the key-route response (608). phone.html writes it to input .value (507), does not use localStorage, and it is gone after reload.
- XSS: hsState uses textContent (499). hsUrl and hsKey use .value (507). The health code has no innerHTML.
- Empty or bad hash: fails closed. Read-HealthKeyInfo (113) returns null unless the hash is 64 hex characters, so Test-HealthKey (122) is false and status reports set=false.
- Forget clears the key: Forget-Phones.ps1:7-8 writes an empty hash when the file exists.
- Exit with no phone paired: phone-server.ps1:107 exits at startup and 481 breaks the loop within 60 s. The health key is not counted as paired, which is correct.
- Importer agreement: kind, v=1, date length and ranges match healthpush.py (14-47) except the weight_kg bound (finding 2). The file name health-push-*.json is picked up by cli.py:45. Temp files end in .tmp-PID and are not picked up mid-write.
