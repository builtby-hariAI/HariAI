# Built by Hari - MIT License
# phone-server.ps1 - HariAI / PC Manager phone companion (Windows PowerShell 5.1, HttpListener).
# Home Wi-Fi only: answers only while every connected network profile is Private (checked every 60 s).
# Pairing: Pair-Phone.ps1 adds a one-time pairing code (hash + 10 min expiry) to keys.json and shows a QR.
#   The phone opens /?p=<code>, the page swaps the code for a long random key (POST /api/pair) and keeps
#   that key in localStorage only. Every later request carries header X-HG-Phone-Key.
# Keys and codes are stored only as SHA-256 hashes. Read-only stats plus a short whitelist of safe actions.
# No file access, no paths from the client. Runs as the normal user (never elevated), task "HariAI-Phone" (legacy name: HarisGift-Phone).
# Life + {{AI_NAME}} (30 Nov): a short whitelist of the main helper's routes is proxied server side to
#   127.0.0.1:48777 with the helper token (read from app\token.dat here; the phone never sees it). Every proxied
#   body is checked and rebuilt here first (field whitelist, types, sizes), then the helper validates again.
#   GET  /api/life/today[?date=]   GET /api/life/version   POST /api/life/log
#   GET  /api/ai/status            POST /api/ai/start       POST /api/ai/chat {messages,mode,conv} | {op:'stop',id}
#   GET  /api/ai/chat/poll?id=&from=                        GET /api/ai/memory/today   POST /api/ai/memory/answer {i,q,text}
#   A helper 404 (add-on not loaded yet) becomes 503 { notReady:true } so the page can say "not switched on yet".
# Health Shortcut (30 Nov): an iPhone Shortcut posts today's steps / sleep / weight once a day.
#   POST /api/health/key     (phone key)  -> makes a NEW Shortcut-only key (the old one stops working), shown once
#   GET  /api/health/status  (phone key)  -> { set, created, lastPush }
#   POST /api/health/push    (header X-HG-Health-Key only) {date?, steps?, sleep_hours?, weight_lb?|weight_kg?}
#   The push writes ONE small file, health-push-<stamp>.json, into {{AI_NAME}}\00 Inbox\Imports (fixed folder,
#   fixed name pattern, nothing from the client used as a path). The Life importer merges it into their daily note
#   without overwriting anything they typed. The Shortcut key can do nothing else.
param([int]$Port = 48778, [int]$HelperPort = 48777, [string]$HelperTokenFile = '', [string]$KeysPath = '', [string]$SettingsPath = '', [string]$ImportPath = '')
$ErrorActionPreference = 'Continue'

$Root     = $PSScriptRoot
$AppDir   = Split-Path $Root -Parent
$KeysFile = if ($KeysPath) { $KeysPath } else { Join-Path $Root 'keys.json' }
$LogFile  = Join-Path $Root 'phone.log'
$PageFile = Join-Path $Root 'phone.html'
$IconFile = Join-Path $Root 'apple-touch-icon.png'
if (-not $HelperTokenFile) { $HelperTokenFile = Join-Path $AppDir 'token.dat' }
$DevDir   = Split-Path (Split-Path $AppDir -Parent) -Parent   # app -> Start Here -> Developer
$GmLog    = Join-Path $DevDir 'Game Mode\gamemode.log'
$LiveFile = Join-Path $AppDir 'telemetry\live.json'
$CrashIdx = Join-Path $AppDir 'telemetry\crashes\index.json'
$SessFile = Join-Path $AppDir 'telemetry\sessions.json'
$Launch   = Join-Path $DevDir 'AI\Launchers'
$GameMode = Join-Path $DevDir 'Game Mode\GameMode.ps1'

function Now { [datetime]::UtcNow }
function Write-Log([string]$m) {
    try {
        if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) { Move-Item $LogFile "$LogFile.1" -Force }
        Add-Content -Path $LogFile -Value ("{0} {1}" -f (Get-Date -Format 's'), $m) -Encoding UTF8
    } catch {}
}

# ---- never run elevated
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if ((New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Log 'refusing to run elevated'; exit 2
}

# ---- single instance
$created = $false
# internal mutex name kept from the legacy build, so an old and a new copy never run at the same time
$mutex = New-Object Threading.Mutex($true, 'Local\HarisGift-Phone', [ref]$created)
if (-not $created) { Write-Log 'another instance is running, exiting'; exit 0 }

# ---- keys.json: { keys: [ {hash, created} ], pairing: [ {hash, expiresUtc} ] }
function Get-Sha256Hex([string]$s) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($s)) | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
}
function Read-Keys {
    $o = [ordered]@{ keys = @(); pairing = @() }
    if (Test-Path $KeysFile) {
        try {
            $j = Get-Content $KeysFile -Raw | ConvertFrom-Json
            $o.keys = @($j.keys | Where-Object { "$($_.hash)" -match '^[0-9a-f]{64}$' })
            $o.pairing = @($j.pairing | Where-Object { "$($_.hash)" -match '^[0-9a-f]{64}$' -and [datetime]::Parse("$($_.expiresUtc)").ToUniversalTime() -gt (Now) })
        } catch {}
    }
    return $o
}
function Save-PhoneKeysAtomic([string]$path, [string]$text) { $tmp = "$path.tmp-$PID"; [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($true))); if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [IO.File]::Move($tmp, $path) } }   # atomic: temp file + replace
function Save-Keys($o) { Save-PhoneKeysAtomic $KeysFile (($o | ConvertTo-Json -Depth 4) | Out-String) }
$script:kc = $null; $script:kStamp = $null
function Get-KeysCached {
    $t = if (Test-Path $KeysFile) { (Get-Item $KeysFile).LastWriteTimeUtc } else { $null }
    if ($t -ne $script:kStamp -or -not $script:kc) { $script:kStamp = $t; $script:kc = Read-Keys }
    return $script:kc
}
function Test-Key([string]$k) {
    if ([string]::IsNullOrEmpty($k) -or $k.Length -gt 128) { return $false }
    $h = Get-Sha256Hex $k
    foreach ($x in (Get-KeysCached).keys) { if ("$($x.hash)" -eq $h) { return $true } }
    return $false
}
function Test-PairCode([string]$code) {
    if ([string]::IsNullOrEmpty($code) -or $code.Length -gt 64) { return $false }
    $h = Get-Sha256Hex $code
    foreach ($x in (Read-Keys).pairing) { if ("$($x.hash)" -eq $h) { return $true } }
    return $false
}
function Redeem-PairCode([string]$code) {
    if (-not (Test-PairCode $code)) { return $null }
    $h = Get-Sha256Hex $code
    $o = Read-Keys
    $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    $key = [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    $o.pairing = @($o.pairing | Where-Object { "$($_.hash)" -ne $h })
    $o.keys = @($o.keys) + [ordered]@{ hash = (Get-Sha256Hex $key); created = (Get-Date).ToString('s') }
    Save-Keys $o; $script:kc = $null
    return $key
}
function Test-AnythingPaired { $o = Get-KeysCached; return (@($o.keys).Count + @($o.pairing).Count) -gt 0 }
if (-not (Test-AnythingPaired)) { Write-Log 'no paired phone and no pairing code, not starting'; exit 0 }

# ---- Health Shortcut key: one extra key that can ONLY post /api/health/push (hash in health-keys.json, newest wins)
$HealthKeysFile = if ($KeysPath) { Join-Path (Split-Path $KeysPath -Parent) 'health-keys.json' } else { Join-Path $Root 'health-keys.json' }
$HealthLastFile = Join-Path (Split-Path $HealthKeysFile -Parent) 'health-last.json'
$ImportDir = if ($ImportPath) { $ImportPath } else { Join-Path $DevDir '{{AI_NAME}}\00 Inbox\Imports' }   # -ImportPath: tests only
function Read-HealthKeyInfo { if (Test-Path -LiteralPath $HealthKeysFile) { try { $j = Get-Content -LiteralPath $HealthKeysFile -Raw | ConvertFrom-Json; if ("$($j.hash)" -match '^[0-9a-f]{64}$') { return $j } } catch {} }; return $null }
function New-HealthKey {
    $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    $key = 'hk_' + [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    Save-PhoneKeysAtomic $HealthKeysFile (([ordered]@{ hash = (Get-Sha256Hex $key); created = (Get-Date).ToString('s') } | ConvertTo-Json) | Out-String)
    return $key
}
function Test-HealthKey([string]$k) {
    if ([string]::IsNullOrEmpty($k) -or $k.Length -gt 128) { return $false }
    if (@((Get-KeysCached).keys).Count -lt 1) { return $false }   # no paired phone: the Shortcut key is dead too
    $i = Read-HealthKeyInfo; return ($null -ne $i -and (Get-Sha256Hex $k) -eq "$($i.hash)")
}
# Shortcuts may send numbers as text ("8,421", "7.4 hr", "180 lb"): take the first number, invariant culture
function ConvertTo-HealthNum($v, [string]$k = '') {
    if ($null -eq $v) { return $null }
    if (Test-Num $v) { return [double]$v }
    if ($v -isnot [string] -or $v.Length -gt 40) { return 'bad' }
    $hm = [regex]::Match($v, '(?i)^\s*([0-9]+(?:\.[0-9]+)?)\s*h[a-z]*\s*,?\s*([0-9]+(?:\.[0-9]+)?)\s*m')   # "7 h 30 min", "7hr 30m" (sleep only)
    if ($k -eq 'sleep_hours' -and $hm.Success) { return [double]::Parse($hm.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture) + [double]::Parse($hm.Groups[2].Value, [Globalization.CultureInfo]::InvariantCulture) / 60 }
    $mo = [regex]::Match($v, '(?i)^\s*([0-9]+(?:\.[0-9]+)?)\s*min')   # "450 min" -> hours (only sleep is ever sent in minutes)
    if ($k -eq 'sleep_hours' -and $mo.Success) { return [double]::Parse($mo.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture) / 60 }
    $m = [regex]::Match(($v -replace '(?<=[0-9]),(?=[0-9]{3}\b)', ''), '-?[0-9]+(\.[0-9]+)?')
    if (-not $m.Success) { if ($v.Trim() -eq '') { return $null }; return 'bad' }
    return [double]::Parse($m.Value, [Globalization.CultureInfo]::InvariantCulture)
}
function ConvertTo-HealthPush($b) {
    if ($b -isnot [Management.Automation.PSCustomObject]) { return @{ ok = $false; error = 'Nothing was sent.' } }
    foreach ($p in $b.PSObject.Properties) { if ($p.Name -notin 'date', 'steps', 'sleep_hours', 'weight_lb', 'weight_kg') { return @{ ok = $false; error = "Unknown field: $($p.Name)" } } }
    $today = (Get-Date).Date
    $day = $today
    if ($b.date) {
        $ds = "$($b.date)".Trim(); if ($ds.Length -gt 10) { $ds = $ds.Substring(0, 10) }
        $pd = [datetime]::MinValue
        if (-not [datetime]::TryParseExact($ds, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, 'None', [ref]$pd)) { return @{ ok = $false; error = 'date must be YYYY-MM-DD' } }
        if ($pd -gt $today -or $pd -lt $today.AddDays(-7)) { return @{ ok = $false; error = 'date must be within the last 7 days' } }
        $day = $pd
    }
    $o = [ordered]@{ kind = 'hg-health-push'; v = 1; date = $day.ToString('yyyy-MM-dd') }
    $lim = @{ steps = @(0, 200000); sleep_hours = @(0, 24); weight_lb = @(50, 700); weight_kg = @(23, 317) }
    $vals = @{}
    foreach ($k in 'steps', 'sleep_hours', 'weight_lb', 'weight_kg') {
        $n = ConvertTo-HealthNum $b.$k $k
        if ($n -eq 'bad') { return @{ ok = $false; error = "$k must be a number" } }
        if ($null -eq $n) { continue }
        if ($n -lt $lim[$k][0] -or $n -gt $lim[$k][1]) { return @{ ok = $false; error = "$k is out of range" } }
        $vals[$k] = $n
    }
    if ($vals.ContainsKey('steps')) { $o.steps = [int][Math]::Round($vals.steps) }
    if ($vals.ContainsKey('sleep_hours') -and $vals.sleep_hours -gt 0) { $o.sleep_hours = [Math]::Round($vals.sleep_hours, 1) }
    if ($vals.ContainsKey('weight_lb')) { $o.weight_lb = [Math]::Round($vals.weight_lb, 1) } elseif ($vals.ContainsKey('weight_kg')) { $o.weight_lb = [Math]::Round($vals.weight_kg * 2.2046226218, 1) }
    if (-not ($o.Contains('steps') -or $o.Contains('sleep_hours') -or $o.Contains('weight_lb'))) { return @{ ok = $false; error = 'Nothing to save: send steps, sleep_hours or weight.' } }
    $o.receivedAt = (Get-Date).ToString('s')
    return @{ ok = $true; body = $o }
}
function Save-HealthPush($o) {
    if (-not (Test-Path -LiteralPath $ImportDir)) { New-Item -ItemType Directory -Force -Path $ImportDir | Out-Null }
    $name = 'health-push-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '.json'
    $path = Join-Path $ImportDir $name; $i = 1
    while (Test-Path -LiteralPath $path) { $path = Join-Path $ImportDir ($name -replace '\.json$', "-$i.json"); $i++ }
    $tmp = "$path.tmp-$PID"
    [IO.File]::WriteAllText($tmp, (($o | ConvertTo-Json) | Out-String), (New-Object Text.UTF8Encoding($false)))
    [IO.File]::Move($tmp, $path)
    try { [IO.File]::WriteAllText($HealthLastFile, (([ordered]@{ at = (Get-Date).ToString('s'); date = $o.date; fields = @($o.Keys | Where-Object { $_ -in 'steps', 'sleep_hours', 'weight_lb' }) } | ConvertTo-Json -Compress)), (New-Object Text.UTF8Encoding($false))) } catch {}
    return [IO.Path]::GetFileName($path)
}

# ---- network profile gate: every connected profile must be Private (or Domain)
$script:privateOk = $false
function Update-Profile {
    try {
        # Windows Network List Manager (COM, light): connected networks only; category 0 Public, 1 Private, 2 Domain
        if (-not $script:nlm) { $script:nlm = [Activator]::CreateInstance([Type]::GetTypeFromCLSID([guid]'DCB00C01-570F-4A9B-8D69-199FDBA5723B')) }
        $cats = @(foreach ($n in $script:nlm.GetNetworks(1)) { [int]$n.GetCategory() })
        $script:privateOk = ($cats.Count -gt 0) -and ($cats -notcontains 0) -and -not ($cats | Where-Object { $_ -notin 1, 2 } | Measure-Object).Count
    } catch { $script:privateOk = $false }
}

# ---- rate limit: 10 wrong keys per minute per IP -> that IP blocked 10 minutes (valid keys are never blocked)
$fails = @{}; $blocked = @{}
function Add-Failure([string]$ip) {
    $now = Now
    if (-not $fails.ContainsKey($ip)) { $fails[$ip] = New-Object Collections.Generic.List[datetime] }
    $l = $fails[$ip]; $l.Add($now); $cut = $now.AddMinutes(-1)
    $l.RemoveAll([Predicate[datetime]] { param($t) $t -lt $cut }) | Out-Null
    if ($l.Count -ge 10) { $blocked[$ip] = $now.AddMinutes(10); $l.Clear(); Write-Log "blocked $ip for 10 minutes" }
}
function Test-Blocked([string]$ip) {
    if ($blocked.ContainsKey($ip)) { if ($blocked[$ip] -gt (Now)) { return $true }; $blocked.Remove($ip) }
    return $false
}
function Test-LanAddress([Net.IPAddress]$a) {
    if ([Net.IPAddress]::IsLoopback($a)) { return $true }
    if ($a.IsIPv4MappedToIPv6) { $a = $a.MapToIPv4() }
    if ($a.AddressFamily -eq 'InterNetworkV6') { return $a.IsIPv6LinkLocal }
    $b = $a.GetAddressBytes()
    return ($b[0] -eq 10) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 169 -and $b[1] -eq 254)
}

# ---- data helpers
# uptime from the high resolution counter (counts from boot), no CIM needed
function Get-UptimeSec { [int]([Diagnostics.Stopwatch]::GetTimestamp() / [Diagnostics.Stopwatch]::Frequency) }
function Read-Json([string]$path) { if (Test-Path $path) { try { return (Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json) } catch {} }; return $null }
function Test-Port([int]$p) {
    $c = New-Object Net.Sockets.TcpClient
    try { $t = $c.ConnectAsync('127.0.0.1', $p); return ($t.Wait(300) -and $c.Connected) } catch { return $false } finally { $c.Close() }
}
function Get-Summary {
    $up = Get-UptimeSec
    $crash = $null
    $ci = Read-Json $CrashIdx
    if ($ci) { $arr = @($ci); if ($ci.PSObject.Properties['crashes']) { $arr = @($ci.crashes) }; if ($arr.Count) { $crash = $arr[-1] } }
    $today = (Get-Date).ToString('yyyy-MM-dd'); $sess = @()
    $sj = Read-Json $SessFile
    if ($sj) {
        $arr = @($sj); if ($sj.PSObject.Properties['sessions']) { $arr = @($sj.sessions) }
        $sess = @($arr | Where-Object { "$($_.start)$($_.date)".Contains($today) } | Select-Object -Last 20)
    }
    [ordered]@{
        uptimeSec = $up
        ai = [ordered]@{ chat = (Test-Port 11434); studio = (Test-Port 8188); voice = (Test-Port 7861) }
        lastCrash = $crash
        todaySessions = $sess
        gameMode = (Get-GameModeState $up)
        pcTime = (Get-Date).ToString('s')
        homeWifiOnly = $true
    }
}
# Game Mode is a one-shot "close apps" tool: on = it closed apps since the last boot and nothing was restored after
# (same rule as the main helper's components card, read straight from Game Mode's own log).
function Get-GameModeState([int]$upSec) {
    $inst = Test-Path -LiteralPath $GmLog
    $eng = $null; $res = $null
    if ($inst) {
        foreach ($l in @(Get-Content -LiteralPath $GmLog -Tail 400 -ErrorAction SilentlyContinue)) {
            if ($l -match '^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s+(ENGAGE done|restore)') { if ($Matches[3] -eq 'ENGAGE done') { $eng = "$($Matches[1])T$($Matches[2])" } else { $res = "$($Matches[1])T$($Matches[2])" } }
        }
    }
    $boot = (Get-Date).AddSeconds(-$upSec).ToString('s')
    $on = [bool]($eng -and $eng -gt $boot -and (-not $res -or $eng -gt $res))
    [ordered]@{ known = $inst; on = $on; lastOn = $eng }
}

# ---- main helper proxy (server side only; the helper token never leaves this process)
$script:helperTok = $null
function Get-HelperToken {
    if (-not $script:helperTok) { try { $t = ([IO.File]::ReadAllText($HelperTokenFile)).Trim(); if ($t -match '^[0-9a-f]{32}$') { $script:helperTok = $t } } catch {} }
    return $script:helperTok
}
function New-ErrText([string]$msg, [switch]$NotReady) { $o = [ordered]@{ error = $msg }; if ($NotReady) { $o.notReady = $true }; return ($o | ConvertTo-Json -Compress) }
# returns @{ code; text } ; never throws
function Invoke-Helper([string]$method, [string]$ep, [string]$json = $null, [int]$timeoutMs = 5000) {
    for ($try = 0; $try -lt 2; $try++) {
        $tok = Get-HelperToken
        if (-not $tok) { return @{ code = 502; text = (New-ErrText 'PC Manager on the PC is not set up yet.') } }
        $resp = $null
        try {
            $w = [Net.HttpWebRequest]::Create("http://127.0.0.1:$HelperPort/api/$ep")
            $w.Method = $method; $w.Timeout = $timeoutMs; $w.ReadWriteTimeout = $timeoutMs; $w.Proxy = $null; $w.KeepAlive = $false
            $w.Accept = 'application/json'; $w.Headers.Add('X-HG-Token', $tok)
            if ($method -eq 'POST') {
                $b = [Text.Encoding]::UTF8.GetBytes($(if ($json) { $json } else { '{}' }))
                $w.ContentType = 'application/json; charset=utf-8'; $w.ContentLength = $b.Length
                $s = $w.GetRequestStream(); try { $s.Write($b, 0, $b.Length) } finally { $s.Close() }
            }
            $resp = $w.GetResponse()
        } catch [Net.WebException] {
            $resp = $_.Exception.Response
            if (-not $resp) { return @{ code = 502; text = (New-ErrText 'PC Manager on the PC is not answering right now. It may be starting, try again in a moment.') } }
        } catch { return @{ code = 502; text = (New-ErrText 'PC Manager on the PC is not answering right now.') } }
        $code = 0; $txt = ''
        try { $code = [int]$resp.StatusCode; $sr = New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8); $txt = $sr.ReadToEnd(); $sr.Close() } catch {} finally { try { $resp.Close() } catch {} }
        if ($code -eq 403 -and $try -eq 0) { $script:helperTok = $null; continue }   # token rotated: re-read once
        if ($code -eq 404) { return @{ code = 503; text = (New-ErrText 'That part of PC Manager is not switched on yet on the PC.' -NotReady) } }
        if ($code -eq 403) { return @{ code = 502; text = (New-ErrText 'PC Manager on the PC said no. Restart PC Manager on the PC.') } }
        if (-not $txt) { $txt = '{}' }
        return @{ code = $code; text = $txt }
    }
}
function ToJson($o) { ConvertTo-Json -InputObject $o -Depth 8 -Compress }
# Phone AI chat + memory are OFF unless the owner turns on "Let my phone use {{AI_NAME}} chat" (settings.json ui 'phone.aiChat' = true)
$SettingsFile = if ($SettingsPath) { $SettingsPath } else { Join-Path $AppDir 'settings.json' }
function Test-PhoneAI { try { $s = Get-Content -LiteralPath $SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json; return ($s.ui.'phone.aiChat' -eq $true) } catch { return $false } }
# /api/live: only these fields reach the phone, never the raw live.json
function Get-LiveSafe {
    $d = Read-Json $LiveFile; if (-not $d) { return $null }
    $num = { param($v) if ($v -is [ValueType]) { $v } else { $null } }
    $c = $d.cpu; $g = $d.gpu; $r = $d.ram
    [ordered]@{
        cpu = [ordered]@{ packageTemp = (& $num $c.packageTemp); load = (& $num $c.load) }
        gpu = [ordered]@{ temp = (& $num $g.temp); load = (& $num $g.load); vramUsedMB = (& $num $g.vramUsedMB); vramTotalMB = (& $num $g.vramTotalMB); fans = @(@($g.fans) | Where-Object { $_ } | Select-Object -First 6 | ForEach-Object { [ordered]@{ name = "$($_.name)"; rpm = (& $num $_.rpm) } }) }
        ram = [ordered]@{ usedGB = (& $num $r.usedGB); totalGB = (& $num $r.totalGB) }
        motherboard = [ordered]@{ fans = @(@($d.motherboard.fans) | Where-Object { $_ } | Select-Object -First 8 | ForEach-Object { [ordered]@{ name = "$($_.name)"; rpm = (& $num $_.rpm) } }) }
        drives = @(@($d.drives) | Where-Object { $_ } | Select-Object -First 8 | ForEach-Object { [ordered]@{ letters = @(@($_.letters) | ForEach-Object { "$_" }); freeGB = (& $num $_.freeGB); temp = (& $num $_.temp) } })
    }
}

# ---- request checks for proxied writes (rebuilt from scratch; unknown fields are refused)
$LifeProps = @{ mood = 'int'; energy = 'int'; sleep_hours = 'num'; workout = 'text'; workout_minutes = 'int'; weight_lb = 'num'; steps = 'int'; work_win = 'text'; learned = 'text'; study_minutes = 'int' }
function Test-Num($v) { $v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal] }
function Test-HabitList($v) { if ($v -isnot [array] -or $v.Count -gt 30) { return $false }; foreach ($i in $v) { if ($i -isnot [string] -or $i -notmatch '^[a-z0-9][a-z0-9-]{0,39}$') { return $false } }; return $true }
# returns @{ ok; body | error }
function ConvertTo-LifeLog($b) {
    if ($b -isnot [Management.Automation.PSCustomObject]) { return @{ ok = $false; error = 'Nothing to log.' } }
    $o = [ordered]@{}
    foreach ($p in $b.PSObject.Properties) { if ($p.Name -notin 'date', 'set', 'habitsDone', 'append', 'ifVersion') { return @{ ok = $false; error = "Unknown field: $($p.Name)" } } }
    if ($null -ne $b.date) { if ($b.date -isnot [string] -or $b.date -notmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') { return @{ ok = $false; error = 'date must be YYYY-MM-DD' } }; $o.date = $b.date }
    if ($null -ne $b.set) {
        if ($b.set -isnot [Management.Automation.PSCustomObject]) { return @{ ok = $false; error = 'set must be an object' } }
        $s = [ordered]@{}
        foreach ($p in $b.set.PSObject.Properties) {
            $t = $LifeProps[$p.Name]; $v = $p.Value
            if (-not $t) { return @{ ok = $false; error = "Unknown property: $($p.Name)" } }
            if ($t -eq 'text') { if ($v -isnot [string] -or $v.Length -gt 300) { return @{ ok = $false; error = "$($p.Name) must be short text" } }; $v = ($v -replace '[\u2013\u2014]', '-') }
            elseif (-not (Test-Num $v)) { return @{ ok = $false; error = "$($p.Name) must be a number" } }
            $s[$p.Name] = $v
        }
        $o.set = $s
    }
    if ($null -ne $b.habitsDone) { if (-not (Test-HabitList $b.habitsDone)) { return @{ ok = $false; error = 'habitsDone must be a list of habit ids' } }; $o.habitsDone = @($b.habitsDone) }
    if ($null -ne $b.append) { if ($b.append -isnot [string] -or $b.append.Length -gt 500) { return @{ ok = $false; error = 'append must be text under 500 characters' } }; $o.append = ($b.append -replace '[\u2013\u2014]', '-') }
    if ($null -ne $b.ifVersion) { if ($b.ifVersion -isnot [string] -or $b.ifVersion -notmatch '^[A-Za-z0-9-]{1,64}$') { return @{ ok = $false; error = 'bad ifVersion' } }; $o.ifVersion = $b.ifVersion }
    if (-not $o.Contains('set') -and -not $o.Contains('habitsDone') -and -not $o.Contains('append')) { return @{ ok = $false; error = 'Nothing to log.' } }
    return @{ ok = $true; body = $o }
}
function ConvertTo-Chat($b) {
    if ($b -isnot [Management.Automation.PSCustomObject]) { return @{ ok = $false; error = 'Nothing was sent.' } }
    if ("$($b.op)" -eq 'stop') {
        if ("$($b.id)" -notmatch '^[0-9a-f]{16}$') { return @{ ok = $false; error = 'bad id' } }
        return @{ ok = $true; body = [ordered]@{ op = 'stop'; id = "$($b.id)" } }
    }
    if ($b.messages -isnot [array]) { return @{ ok = $false; error = 'messages must be a list' } }
    $msgs = New-Object Collections.ArrayList
    foreach ($m in @($b.messages | Select-Object -Last 16)) {
        if ($m -isnot [Management.Automation.PSCustomObject] -or "$($m.role)" -notin 'user', 'assistant' -or $m.content -isnot [string]) { return @{ ok = $false; error = 'bad message' } }
        $c = $m.content; if ($c.Length -gt 4000) { $c = $c.Substring(0, 4000) }
        [void]$msgs.Add([ordered]@{ role = "$($m.role)"; content = $c })
    }
    if (-not $msgs.Count -or $msgs[$msgs.Count - 1].role -ne 'user' -or -not $msgs[$msgs.Count - 1].content.Trim()) { return @{ ok = $false; error = 'Nothing to answer.' } }
    $o = [ordered]@{ messages = @($msgs.ToArray()); mode = $(if ("$($b.mode)" -eq 'log') { 'log' } else { 'chat' }) }
    if ("$($b.conv)" -match '^[a-z0-9]{6,32}$') { $o.conv = "$($b.conv)" }
    return @{ ok = $true; body = $o }
}
# the helper caps bodies at 4 KB: longer chats go up in parts (begin / part / end), like PC Manager's own chat page
function Send-ChatToHelper($o) {
    $json = ToJson $o
    if ([Text.Encoding]::UTF8.GetByteCount($json) -le 3800) { return (Invoke-Helper 'POST' 'ai/chat' $json 15000) }
    $r = Invoke-Helper 'POST' 'ai/chat' '{"op":"begin"}' 5000
    $id = $null; try { $id = ($r.text | ConvertFrom-Json).id } catch {}
    if ($r.code -ne 200 -or "$id" -notmatch '^[0-9a-z]{6,32}$') { return $r }
    $i = 0
    for ($at = 0; $at -lt $json.Length; $at += 800) {
        $part = $json.Substring($at, [Math]::Min(800, $json.Length - $at))
        $r = Invoke-Helper 'POST' 'ai/chat' (ToJson ([ordered]@{ op = 'part'; id = $id; i = $i; data = $part })) 5000
        if ($r.code -ne 200) { return $r }
        $i++; if ($i -ge 128) { return @{ code = 413; text = (New-ErrText 'That chat is too long. Start a new one.') } }
    }
    return (Invoke-Helper 'POST' 'ai/chat' (ToJson ([ordered]@{ op = 'end'; id = $id })) 15000)
}
function ConvertTo-Answer($b) {
    if ($b -isnot [Management.Automation.PSCustomObject]) { return @{ ok = $false; error = 'Nothing was sent.' } }
    $i = -1; if (-not [int]::TryParse("$($b.i)", [ref]$i) -or $i -lt 0 -or $i -gt 20) { return @{ ok = $false; error = 'bad question' } }
    if ($b.text -isnot [string] -or $b.text.Trim().Length -lt 1 -or $b.text.Length -gt 400) { return @{ ok = $false; error = 'Keep the answer under 400 characters.' } }
    $o = [ordered]@{ i = $i; text = ($b.text -replace '[\u2013\u2014]', '-') }
    if ($b.q -is [string] -and $b.q.Length -le 400) { $o.q = $b.q }
    return @{ ok = $true; body = $o }
}

# ---- per-IP request budget for paired phones: 400 requests and 30 writes a minute (polling stays well under)
$budget = @{}
function Test-Budget([string]$ip, [bool]$write) {
    $now = Now; $cut = $now.AddMinutes(-1)
    if (-not $budget.ContainsKey($ip)) { $budget[$ip] = @{ all = New-Object Collections.Generic.List[datetime]; w = New-Object Collections.Generic.List[datetime] } }
    $e = $budget[$ip]
    foreach ($l in $e.all, $e.w) { [void]$l.RemoveAll([Predicate[datetime]] { param($t) $t -lt $cut }) }
    if ($e.all.Count -ge 400 -or ($write -and $e.w.Count -ge 30)) { return $false }
    $e.all.Add($now); if ($write) { $e.w.Add($now) }
    return $true
}

# ---- child processes: always time out, then kill the whole tree
function Stop-Tree($p) { try { & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null } catch {} }
function Invoke-Cmd([string]$file, [int]$waitSec) {
    $path = Join-Path $Launch $file
    if (-not (Test-Path -LiteralPath $path)) { return "missing launcher: $file" }
    $psi = New-Object Diagnostics.ProcessStartInfo 'cmd.exe', ('/c "' + $path + '"')
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.WorkingDirectory = $Launch
    $p = [Diagnostics.Process]::Start($psi)
    if (-not $p.WaitForExit($waitSec * 1000)) { Stop-Tree $p; return "timed out: $file" }
    return "ok: $file"
}
$lastAction = @{}
function Invoke-Action([string]$act) {
    switch ($act) {
        'game-mode' {
            $psi = New-Object Diagnostics.ProcessStartInfo 'powershell.exe', ('-NoProfile -ExecutionPolicy Bypass -File "' + $GameMode + '" -Engage')
            $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true
            $p = [Diagnostics.Process]::Start($psi)
            $out = $p.StandardOutput.ReadToEndAsync()
            if (-not $p.WaitForExit(40000)) { Stop-Tree $p; return @{ ok = $false; message = 'Game Mode took too long, check the PC.' } }
            $line = ($out.Result -split "`r?`n" | Where-Object { $_.Trim().StartsWith('{') } | Select-Object -Last 1)
            try { $j = $line | ConvertFrom-Json } catch { return @{ ok = $false; message = 'Game Mode gave no answer.' } }
            if ($j.needsSetup) { return @{ ok = $false; needsSetup = $true; message = 'Open Game Mode on the PC once to choose what stays open' } }
            return $j
        }
        # Stop launchers query processes and then pause 3 s, so they get 10 s before being killed.
        'stop-ai' {
            $r = @((Invoke-Cmd 'Stop AI Studio (ComfyUI).cmd' 10), (Invoke-Cmd 'Stop Voice Studio.cmd' 10))
            return @{ ok = $true; message = 'AI tools stopped.'; detail = $r }
        }
        'start-ai-chat'      { return @{ ok = $true; message = 'AI Chat is starting.'; detail = (Invoke-Cmd 'AI Chat (Ollama).cmd' 3) } }
        'start-ai-studio'    { return @{ ok = $true; message = 'AI Studio is starting.'; detail = (Invoke-Cmd 'Image-Video-Music (ComfyUI).cmd' 3) } }
        'start-voice-studio' { return @{ ok = $true; message = 'Voice Studio is starting.'; detail = (Invoke-Cmd 'Voice Studio.cmd' 3) } }
    }
    return $null
}
$Allowed = @('game-mode', 'stop-ai', 'start-ai-chat', 'start-ai-studio', 'start-voice-studio')

# ---- response helpers
function Send([Net.HttpListenerContext]$c, [int]$code, [string]$body, [string]$type = 'application/json; charset=utf-8') {
    try {
        $r = $c.Response; $r.StatusCode = $code; $r.ContentType = $type
        $r.Headers['Cache-Control'] = 'no-store'; $r.Headers['X-Content-Type-Options'] = 'nosniff'
        $r.Headers['Referrer-Policy'] = 'no-referrer'; $r.Headers['X-Frame-Options'] = 'DENY'
        $r.Headers['Content-Security-Policy'] = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: 'self'; connect-src 'self'; manifest-src 'none'"
        $b = [Text.Encoding]::UTF8.GetBytes($body); $r.ContentLength64 = $b.Length
        if ($b.Length) { $r.OutputStream.Write($b, 0, $b.Length) }
        $r.OutputStream.Close()
    } catch {}
}
function SendJson($c, [int]$code, $obj) { Send $c $code ($obj | ConvertTo-Json -Depth 6 -Compress) }
# size cap per route: 1 KB by default, 2 KB for a day log or an answer, 32 KB for a chat (history); $null = too large
function Read-Body($req, [int]$max = 1024) {
    if ($req.ContentLength64 -gt $max) { return $null }
    $buf = New-Object byte[] ($max + 1); $n = 0
    while ($n -lt $max + 1) { $r = $req.InputStream.Read($buf, $n, $max + 1 - $n); if ($r -le 0) { break }; $n += $r }
    if ($n -gt $max) { return $null }
    try { return ([Text.Encoding]::UTF8.GetString($buf, 0, $n) | ConvertFrom-Json) } catch { return '' }
}
function Send-Proxied($c, $r) { Send $c $r.code $r.text }
# Bootstrap for a bare "/" (Home Screen launch): carries no data, loads the real page with the stored key.
$Boot = @'
<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="icon" href="data:,"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="PC Manager"><meta name="theme-color" content="#0b0f17"><title>PC Manager</title>
<style>body{background:#0b0f17;color:#e6edf3;font:16px system-ui,sans-serif;padding:24px}</style></head><body><p id="m">Loading...</p>
<script>var k=null;try{k=localStorage.getItem('hgPhoneKey')}catch(e){}
if(!k){document.getElementById('m').textContent='This phone is not paired. On the PC, open Settings and choose Pair phone, then scan the code.'}
else{fetch('/',{headers:{'X-HG-Phone-Key':k},cache:'no-store'}).then(function(r){if(r.status!==200)throw r.status;return r.text()}).then(function(t){document.open();document.write(t);document.close()}).catch(function(s){document.getElementById('m').textContent=(s===503?'Home Wi-Fi only: the PC is not on a Private network right now.':(s===401?'This phone is no longer paired. Pair it again from the PC.':'Could not reach the PC. Check that the phone is on the home Wi-Fi.'))})}</script></body></html>
'@

# ---- listener
$listener = New-Object Net.HttpListener
$listener.Prefixes.Add("http://+:$Port/")
# slow or half-sent requests cannot hold the single request loop for long
try { $tm = $listener.TimeoutManager; $tm.EntityBody = [TimeSpan]::FromSeconds(8); $tm.HeaderWait = [TimeSpan]::FromSeconds(8); $tm.IdleConnection = [TimeSpan]::FromSeconds(10); $tm.RequestQueue = [TimeSpan]::FromSeconds(10); $tm.DrainEntityBody = [TimeSpan]::FromSeconds(5) } catch { Write-Log "timeouts not set: $($_.Exception.Message)" }
try { $listener.Start() } catch { Write-Log "listener start failed (URL ACL missing? run Setup-PhoneAccess.ps1): $($_.Exception.Message)"; exit 3 }
Write-Log "listening on port $Port (pid $PID)"
try { $tm = $listener.TimeoutManager; $tm.EntityBody = [TimeSpan]::FromSeconds(8); $tm.HeaderWait = [TimeSpan]::FromSeconds(8); $tm.IdleConnection = [TimeSpan]::FromSeconds(10) } catch { Write-Log "timeouts after start: $($_.Exception.Message)" }

Update-Profile; $lastCheck = Now
Write-Log "network private=$($script:privateOk)"
$ctxTask = $null; $lastTrim = Now; $dirty = $true

try {
    while ($listener.IsListening) {
        if (((Now) - $lastCheck).TotalSeconds -ge 60) {
            $was = $script:privateOk; Update-Profile; $lastCheck = Now
            if ($was -ne $script:privateOk) { Write-Log "network private=$($script:privateOk)" }
            $script:kc = $null
            if (-not (Test-AnythingPaired)) { Write-Log 'no paired phones left, stopping'; break }
        }
        # keep RAM low: after 5 s idle, collect garbage and trim the working set (soft limit, not a hard cap)
        if ($dirty -and ((Now) - $lastTrim).TotalSeconds -ge 5) { [GC]::Collect(); [GC]::WaitForPendingFinalizers(); try { $me = [Diagnostics.Process]::GetCurrentProcess(); $me.MaxWorkingSet = [IntPtr](40MB) } catch {}; $dirty = $false }
        if (-not $ctxTask) { $ctxTask = $listener.GetContextAsync() }
        if (-not $ctxTask.Wait(1000)) { continue }
        $c = $ctxTask.Result; $ctxTask = $null; $dirty = $true; $lastTrim = Now
        try {
            $req = $c.Request; $ip = $req.RemoteEndPoint.Address
            $ipS = "$ip"; $path = $req.Url.AbsolutePath; $m = $req.HttpMethod
            if (-not (Test-LanAddress $ip)) { SendJson $c 403 @{ error = 'lan only' }; continue }
            if (-not $script:privateOk) { SendJson $c 503 @{ error = 'Home Wi-Fi only: the PC network is not Private.' }; continue }
            if ($path -eq '/favicon.ico') { Send $c 204 '' 'text/plain'; continue }
            # Home Screen icon: a fixed picture with no data in it, fetched by iOS without the key
            if ($path -like '/apple-touch-icon*') {
                if ($m -eq 'GET' -and (Test-Path -LiteralPath $IconFile)) {
                    try { $ib = [IO.File]::ReadAllBytes($IconFile); $rs = $c.Response; $rs.StatusCode = 200; $rs.ContentType = 'image/png'; $rs.Headers['Cache-Control'] = 'max-age=86400'; $rs.Headers['X-Content-Type-Options'] = 'nosniff'; $rs.ContentLength64 = $ib.Length; $rs.OutputStream.Write($ib, 0, $ib.Length); $rs.OutputStream.Close() } catch {}
                } else { Send $c 204 '' 'text/plain' }
                continue
            }

            # pairing: one-time code -> long key
            if ($m -eq 'GET' -and $path -eq '/' -and $req.QueryString['p']) {
                if (Test-PairCode $req.QueryString['p']) { Send $c 200 ([IO.File]::ReadAllText($PageFile, [Text.Encoding]::UTF8)) 'text/html; charset=utf-8' }
                else { if (Test-Blocked $ipS) { SendJson $c 429 @{ error = 'Too many wrong codes. Try again in 10 minutes.' }; continue }; Add-Failure $ipS; Send $c 401 $Boot 'text/html; charset=utf-8' }
                continue
            }
            if ($m -eq 'POST' -and $path -eq '/api/pair') {
                if (Test-Blocked $ipS) { SendJson $c 429 @{ error = 'Too many wrong codes. Try again in 10 minutes.' }; continue }
                $b = Read-Body $req
                if ($null -eq $b) { SendJson $c 413 @{ error = 'body too large' }; continue }
                $key = Redeem-PairCode "$($b.code)"
                if (-not $key) { Add-Failure $ipS; SendJson $c 401 @{ error = 'Pairing code expired or already used. Run Pair phone again.' }; continue }
                Write-Log "paired a phone from $ipS"
                SendJson $c 200 @{ key = $key }; continue
            }

            # Health Shortcut push: its own key, this one route only
            if ($path -eq '/api/health/push') {
                if ($m -ne 'POST') { SendJson $c 405 @{ error = 'method not allowed' }; continue }
                if (-not (Test-HealthKey $req.Headers['X-HG-Health-Key'])) {
                    if (Test-Blocked $ipS) { SendJson $c 429 @{ error = 'Too many wrong keys. Try again in 10 minutes.' }; continue }
                    Add-Failure $ipS; Write-Log "wrong health key from $ipS"; SendJson $c 401 @{ error = 'Wrong or old Shortcut key. Make a new one on the phone page (Health Shortcut).' }; continue
                }
                if (-not (Test-Budget $ipS $true)) { SendJson $c 429 @{ error = 'Slow down a little, try again in a minute.' }; continue }
                $b = Read-Body $req 2048
                if ($null -eq $b) { SendJson $c 413 @{ error = 'body too large' }; continue }
                $v = ConvertTo-HealthPush $b
                if (-not $v.ok) { SendJson $c 400 @{ error = $v.error }; continue }
                $fn = Save-HealthPush $v.body
                Write-Log "health push from $ipS for $($v.body.date) -> $fn"
                $parts = @(); if ($v.body.Contains('steps')) { $parts += "$($v.body.steps) steps" }; if ($v.body.Contains('sleep_hours')) { $parts += "$($v.body.sleep_hours) h sleep" }; if ($v.body.Contains('weight_lb')) { $parts += "$($v.body.weight_lb) lb" }
                SendJson $c 200 ([ordered]@{ ok = $true; message = "Saved for $($v.body.date): $($parts -join ', ')." }); continue
            }

            # everything else needs a valid key; a valid key is checked before (and never stopped by) the IP block
            $hk = $req.Headers['X-HG-Phone-Key']
            if (-not $hk) {
                if ($m -eq 'GET' -and $path -eq '/') { Send $c 401 $Boot 'text/html; charset=utf-8' } else { SendJson $c 401 @{ error = 'unauthorized' } }
                continue
            }
            if (-not (Test-Key $hk)) {
                if (Test-Blocked $ipS) { SendJson $c 429 @{ error = 'Too many wrong keys. Try again in 10 minutes.' }; continue }
                Add-Failure $ipS; Write-Log "wrong key from $ipS $m $path"; SendJson $c 401 @{ error = 'unauthorized' }; continue
            }

            if (-not (Test-Budget $ipS ($m -eq 'POST'))) { SendJson $c 429 @{ error = 'Slow down a little, try again in a minute.' }; continue }
            if ($path -like '/api/ai/*' -and -not (Test-PhoneAI)) { SendJson $c 403 @{ error = '{{AI_NAME}} chat is off for the phone. Turn on "Let my phone use {{AI_NAME}} chat" in the PC Manager settings on the PC.'; aiOff = $true }; continue }

            if ($m -eq 'GET') {
                $q = $req.QueryString
                switch ($path) {
                    '/'            { Send $c 200 ([IO.File]::ReadAllText($PageFile, [Text.Encoding]::UTF8)) 'text/html; charset=utf-8' }
                    '/api/live'    { $lv = Get-LiveSafe; if ($lv) { Send $c 200 (ToJson $lv) } else { SendJson $c 404 @{ error = 'no live data yet' } } }
                    '/api/summary' { SendJson $c 200 (Get-Summary) }
                    '/api/life/today' {
                        $d = "$($q['date'])"
                        if ($d -and $d -notmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') { SendJson $c 400 @{ error = 'date must be YYYY-MM-DD' } }
                        elseif ($d) { Send-Proxied $c (Invoke-Helper 'GET' "life/today?date=$d") } else { Send-Proxied $c (Invoke-Helper 'GET' 'life/today') }
                    }
                    '/api/life/version' { Send-Proxied $c (Invoke-Helper 'GET' 'life/version' $null 3000) }
                    '/api/ai/status'    { Send-Proxied $c (Invoke-Helper 'GET' 'ai/status' $null 4000) }
                    '/api/ai/chat/poll' {
                        $pid2 = "$($q['id'])"; $from = "$($q['from'])"; if (-not $from) { $from = '0' }
                        if ($pid2 -notmatch '^[0-9a-f]{16}$' -or $from -notmatch '^[0-9]{1,7}$') { SendJson $c 400 @{ error = 'bad poll' } }
                        else { Send-Proxied $c (Invoke-Helper 'GET' "ai/chat/poll?id=$pid2&from=$from" $null 4000) }
                    }
                    '/api/ai/memory/today' { Send-Proxied $c (Invoke-Helper 'GET' 'ai/memory/today' $null 4000) }
                    '/api/health/status' {
                        $hi = Read-HealthKeyInfo; $hl = Read-Json $HealthLastFile
                        SendJson $c 200 ([ordered]@{ set = ($null -ne $hi); created = $(if ($hi) { "$($hi.created)" } else { $null }); lastPush = $(if ($hl) { "$($hl.at)" } else { $null }); lastDate = $(if ($hl) { "$($hl.date)" } else { $null }) })
                    }
                    default        { SendJson $c 404 @{ error = 'not found' } }
                }
            } elseif ($m -eq 'POST' -and $path -in '/api/life/log', '/api/ai/chat', '/api/ai/memory/answer', '/api/ai/start') {
                $max = switch ($path) { '/api/ai/chat' { 32768 } '/api/ai/start' { 1024 } default { 2048 } }
                $b = Read-Body $req $max
                if ($null -eq $b) { SendJson $c 413 @{ error = 'body too large' }; continue }
                switch ($path) {
                    '/api/life/log' {
                        $v = ConvertTo-LifeLog $b
                        if (-not $v.ok) { SendJson $c 400 @{ error = $v.error }; break }
                        Write-Log "life log from $ipS ($(@($v.body.Keys) -join ','))"
                        Send-Proxied $c (Invoke-Helper 'POST' 'life/log' (ToJson $v.body) 10000)
                    }
                    '/api/ai/chat' {
                        $v = ConvertTo-Chat $b
                        if (-not $v.ok) { SendJson $c 400 @{ error = $v.error }; break }
                        if ($v.body.Contains('op')) { Send-Proxied $c (Invoke-Helper 'POST' 'ai/chat' (ToJson $v.body) 5000) } else { Send-Proxied $c (Send-ChatToHelper $v.body) }
                    }
                    '/api/ai/memory/answer' {
                        $v = ConvertTo-Answer $b
                        if (-not $v.ok) { SendJson $c 400 @{ error = $v.error }; break }
                        Send-Proxied $c (Invoke-Helper 'POST' 'ai/memory/answer' (ToJson $v.body) 8000)
                    }
                    '/api/ai/start' {
                        if ($lastAction.ContainsKey('ai-start') -and ((Now) - $lastAction['ai-start']).TotalSeconds -lt 10) { SendJson $c 429 @{ error = 'Already starting, give it a few seconds.' }; break }
                        $lastAction['ai-start'] = Now
                        Send-Proxied $c (Invoke-Helper 'POST' 'ai/start' '{}' 15000)
                    }
                }
            } elseif ($m -eq 'POST' -and $path -eq '/api/health/key') {
                if ($lastAction.ContainsKey('health-key') -and ((Now) - $lastAction['health-key']).TotalSeconds -lt 10) { SendJson $c 429 @{ error = 'Just made one, wait a few seconds.' }; continue }
                $lastAction['health-key'] = Now
                $nk = New-HealthKey
                Write-Log "new health Shortcut key made from $ipS"
                $hostPart = $req.Url.Host; if ($hostPart -notmatch '^[0-9A-Za-z.\-]{1,64}$') { $hostPart = 'PC-ADDRESS' }
                SendJson $c 200 ([ordered]@{ ok = $true; key = $nk; url = "http://$($hostPart):$Port/api/health/push" })
            } elseif ($m -eq 'POST' -and $path -eq '/api/action') {
                $b = Read-Body $req
                if ($null -eq $b) { SendJson $c 413 @{ error = 'body too large' }; continue }
                $act = "$($b.action)"
                if ($Allowed -notcontains $act) { Write-Log "rejected action from $ipS"; SendJson $c 400 @{ error = 'unknown action' }; continue }
                if ($act -like 'start-*' -and -not (Test-PhoneAI)) { SendJson $c 403 @{ error = '{{AI_NAME}} is off for the phone. Turn on "Let my phone use {{AI_NAME}} chat" in the PC Manager settings on the PC.'; aiOff = $true }; continue }   # AI starts from the phone only when he allowed it
                if ($lastAction.ContainsKey($act) -and ((Now) - $lastAction[$act]).TotalSeconds -lt 10) { SendJson $c 429 @{ error = 'Just did that, wait a few seconds.' }; continue }
                $lastAction[$act] = Now
                Write-Log "action $act from $ipS"
                SendJson $c 200 (Invoke-Action $act)
            } else { SendJson $c 405 @{ error = 'method not allowed' } }
        } catch { Write-Log "error: $($_.Exception.Message)"; try { SendJson $c 500 @{ error = 'server error' } } catch {} }
    }
} finally {
    try { $listener.Stop(); $listener.Close() } catch {}
    try { $mutex.ReleaseMutex() } catch {}
    Write-Log 'stopped'
}
