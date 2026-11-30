# Built by Hari - MIT License
# Forget-Phones.ps1 - unpairs every phone: clears keys.json, stops and disables the HariAI-Phone task
# (and the legacy HarisGift-Phone task from older installs).
$ErrorActionPreference = 'Continue'
$KeysFile = Join-Path $PSScriptRoot 'keys.json'
function Save-PhoneKeysAtomic([string]$path, [string]$text) { $tmp = "$path.tmp-$PID"; [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($true))); if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [IO.File]::Move($tmp, $path) } }   # atomic: temp file + replace
Save-PhoneKeysAtomic $KeysFile '{ "keys": [], "pairing": [] }'
# the Health Shortcut key goes too (it is only valid while a phone is paired)
$hkf = Join-Path $PSScriptRoot 'health-keys.json'
if (Test-Path -LiteralPath $hkf) { Save-PhoneKeysAtomic $hkf '{ "hash": "", "created": "" }' }
foreach ($tn in @('HariAI-Phone', 'HarisGift-Phone')) {   # current name, then the legacy name
    $t = Get-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue
    if ($t) { Stop-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue; Disable-ScheduledTask -TaskName $tn | Out-Null }
}
# stop a server that was started another way
Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" | Where-Object { $_.CommandLine -like '*phone-server*.ps1*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
[ordered]@{ ok = $true; message = 'All phones forgotten. Phone access is off until you pair again.' } | ConvertTo-Json -Compress
