# {{AI_NAME}} - Sunday "your week" note (Windows PowerShell 5.1, runs hidden from the HariAI-Weekly task).
# Gathers the week's life properties (daily notes), PC Manager's PC data (gaming session totals, temps, crashes; no
# game titles), money and car entries, asks the local model (Ollama on 127.0.0.1 only) for a short chill-friend
# recap, and writes <vault>\05 Daily\Weekly\YYYY-Www.md. Nothing leaves this PC.
#
# Schedule rules (skipped with -Force): runs from the configured time (settings ui "ai.weekly.time", default
# "Sun 19:00") until the end of the next day; exits quietly if the note already exists, if "ai.weekly.enabled" is
# false, or (with "ai.weekly.skipWhenGaming", default true) while a game/fullscreen app or Game Mode is active (Game Mode
# stays on until {{OWNER_PLAIN}} presses Restore, no time window; a gaming skip leaves a pending marker). The task repeats hourly in that window
# and also runs at logon, so a skipped or missed run is retried.
# Ollama: NEVER started or loaded by this script (hard rule). Not on -> pending marker + quiet exit; Run-PendingAI.ps1 retries when {{OWNER_PLAIN}} wakes the AI.
#
#   -DryRun   print the prompt, call no model, write nothing
#   -Force    ignore time window, skip rules and an existing note
#   -Week     2026-W48 (default: the week that ends on the most recent configured day)
#   -OutPath  write somewhere else (tests)
param([switch]$DryRun, [switch]$Force, [string]$Week = '', [string]$OutPath = '', [int]$TimeoutSec = 600)
$ErrorActionPreference = 'Stop'
$Dev = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))   # weekly -> Life-Importers -> AI -> Developer
$Vault = Join-Path $Dev '{{AI_NAME}}'
$AppDir = Join-Path $Dev 'Start Here\app'
$ImpDir = Split-Path -Parent $PSScriptRoot
$LogFile = Join-Path $ImpDir 'state\weekly.log'
$Inv = [Globalization.CultureInfo]::InvariantCulture
$OllamaUrl = 'http://127.0.0.1:11434'

function Write-WLog([string]$m) {
    try {
        $d = Split-Path -Parent $LogFile; if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Path $d -Force) }
        if ((Test-Path -LiteralPath $LogFile) -and (Get-Item -LiteralPath $LogFile).Length -gt 512KB) { Set-Content -LiteralPath $LogFile -Value (Get-Content -LiteralPath $LogFile -Tail 200) -Encoding UTF8 }
        Add-Content -LiteralPath $LogFile -Value ('{0:yyyy-MM-dd HH:mm:ss}  {1}' -f (Get-Date), $m) -Encoding UTF8
    } catch { }
    Write-Host $m
}

# ---------- life core (same parser/writer as the PC Manager helper; read-only use here) ----------
$State = [hashtable]::Synchronized(@{ DevDir = $Dev; AppDir = $AppDir; Cache = [hashtable]::Synchronized(@{}); Telemetry = (Join-Path $AppDir 'telemetry') })
function Read-HGJsonFile([string]$p) { if (-not [IO.File]::Exists($p)) { return $null }; try { [IO.File]::ReadAllText($p) | ConvertFrom-Json } catch { $null } }
function Get-HGTelePath([string]$r) { Join-Path $State.Telemetry $r }
function Get-HGSettings {
    $d = [ordered]@{ ui = [ordered]@{} }
    $s = Read-HGJsonFile (Join-Path $AppDir 'settings.json')
    if ($s -and $s.ui) { foreach ($p in $s.ui.PSObject.Properties) { if ($null -ne $p.Value) { $d.ui[$p.Name] = $p.Value } } }
    $d
}
$snip = [IO.File]::ReadAllText((Join-Path $Dev 'Developer - Hari\Tools\gift-modules\life-server-snippet.ps1'))
$i = $snip.IndexOf("`$HGLifeCore = @'"); $j = $snip.IndexOf("`n'@", $i)
. ([scriptblock]::Create($snip.Substring($i + 16, $j - $i - 16)))

# ---------- settings + window ----------
$enabled = Get-HGLifeSetting 'ai.weekly.enabled' $true
$skipGaming = Get-HGLifeSetting 'ai.weekly.skipWhenGaming' $true
$model = "$(Get-HGLifeSetting 'ai.chat.model' '{{CHAT_MODEL}}')"
if ($model -notmatch '^[\w.:/-]{1,80}$') { $model = '{{CHAT_MODEL}}' }
$when = "$(Get-HGLifeSetting 'ai.weekly.time' 'Sun 19:00')"
$days = @{ sun = 0; mon = 1; tue = 2; wed = 3; thu = 4; fri = 5; sat = 6 }
$wDay = 0; $wTime = [TimeSpan]::FromHours(19)
if ($when -match '^\s*([A-Za-z]{3})[a-z]*\s+(\d{1,2}):(\d{2})\s*$' -and $days.ContainsKey($Matches[1].ToLower())) { $wDay = $days[$Matches[1].ToLower()]; $wTime = New-Object TimeSpan([int]$Matches[2], [int]$Matches[3], 0) }

if (-not $Force -and $enabled -is [bool] -and -not $enabled) { Write-WLog 'skip: ai.weekly.enabled is off'; exit 0 }

$now = Get-Date
if ($Week) {
    if ($Week -notmatch '^(\d{4})-W(\d{2})$') { throw 'Week must look like 2026-W48' }
    $y = [int]$Matches[1]; $w = [int]$Matches[2]
    $jan4 = New-Object DateTime($y, 1, 4); $mon1 = $jan4.AddDays(-(([int]$jan4.DayOfWeek + 6) % 7))
    $monday = $mon1.AddDays(7 * ($w - 1)); $end = $monday.AddDays(6)
} else {
    $back = ([int]$now.DayOfWeek - $wDay + 7) % 7
    $end = $now.Date.AddDays(-$back)                  # most recent configured day (today counts)
    $winStart = $end.Add($wTime); $winEnd = $end.AddDays(2)
    if (-not $Force -and ($now -lt $winStart -or $now -ge $winEnd)) {
        # before the time on the day itself: last week's window may still be open (e.g. Monday morning)
        $prev = $end.AddDays(-7)
        if ($now -ge $prev.Add($wTime) -and $now -lt $prev.AddDays(2)) { $end = $prev } else { Write-WLog "skip: outside the weekly window ($when)"; exit 0 }
    }
    $monday = $end.AddDays(-6)
}
$iso = Get-HGLifeIsoWeek $end
$weekId = '{0}-W{1:00}' -f $iso[0], $iso[1]
$out = if ($OutPath) { $OutPath } else { Join-Path $Vault "05 Daily\Weekly\$weekId.md" }
if (-not $Force -and -not $DryRun -and (Test-Path -LiteralPath $out)) { Write-WLog "skip: $weekId already written"; exit 0 }

# ---------- gaming / fullscreen / Game Mode check ----------
function Test-WGaming {
    $why = @()
    try {
        if (-not ('HGWeeklyFg' -as [type])) {
            Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class HGWeeklyFg {
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int s);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cb; public RECT mon, work; public uint flags; }
  public static bool Fullscreen() {
    int s; if (SHQueryUserNotificationState(out s) == 0 && (s == 2 || s == 3 || s == 4)) return true;
    IntPtr h = GetForegroundWindow(); if (h == IntPtr.Zero) return false;
    var sb = new StringBuilder(64); GetClassName(h, sb, 64); string c = sb.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd") return false;
    RECT r; if (!GetWindowRect(h, out r)) return false;
    var mi = new MONITORINFO(); mi.cb = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
    return r.L <= mi.mon.L && r.T <= mi.mon.T && r.R >= mi.mon.R && r.B >= mi.mon.B;
  }
}
"@
        }
        if ([HGWeeklyFg]::Fullscreen()) { $why += 'fullscreen app' }
    } catch { }
    try { $live = Read-HGJsonFile (Get-HGTelePath 'live.json'); if ($live -and $live.session -and $live.session.active) { $why += 'gaming session' } } catch { }
    try {
        $gl = Join-Path $Dev 'Game Mode\gamemode.log'; $eng = $null; $res = $null
        if (Test-Path -LiteralPath $gl) { foreach ($l in @(Get-Content -LiteralPath $gl -Tail 400)) { if ($l -match '^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+(ENGAGE done|restore)') { if ($Matches[2] -eq 'ENGAGE done') { $eng = $Matches[1] } else { $res = $Matches[1] } } } }
        $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToString('yyyy-MM-dd HH:mm:ss')
        # Game Mode's engaged flag stays set until a restore or reboot (no time window): engaged and not restored counts as gaming
        if ($eng -and $eng -gt $boot -and (-not $res -or $eng -gt $res)) { $why += 'Game Mode on' }
    } catch { }
    $why
}
if (-not $Force -and -not $DryRun) {
    $g = @(Test-WGaming)
    if ($g.Count) {
        try {
            $pd0 = Join-Path $PSScriptRoot 'state'
            if (-not (Test-Path -LiteralPath $pd0)) { [void](New-Item -ItemType Directory -Path $pd0 -Force) }
            [IO.File]::WriteAllText((Join-Path $pd0 'pending-weekly.json'), (ConvertTo-Json -Compress -InputObject ([ordered]@{ week = $weekId; markedAt = (Get-Date).ToString('s'); reason = 'gaming; waiting for {{OWNER_PLAIN}} to wake the AI' })), (New-Object Text.UTF8Encoding($false)))
        } catch { }
        Write-WLog "pending: skipped while gaming ($($g -join ', ')), left a marker for $weekId (it runs when {{OWNER_PLAIN}} wakes the AI)"; exit 0
    }
}

# ---------- gather ----------
$tok = $null; try { $tok = ([IO.File]::ReadAllText((Join-Path $AppDir 'token.dat'))).Trim() } catch { }
function Get-WApi([string]$path) {
    if (-not $tok) { return $null }
    try { Invoke-RestMethod -Uri "http://127.0.0.1:48777/api/$path" -Headers @{ 'X-HG-Token' = $tok } -TimeoutSec 20 } catch { $null }
}
$dayNames = New-Object System.Collections.ArrayList
$rows = New-Object System.Collections.ArrayList
$habits = @(Get-HGLifeHabits)
for ($d = $monday; $d -le $end; $d = $d.AddDays(1)) {
    $k = $d.ToString('yyyy-MM-dd'); $p = Get-HGLifeNoteProps $k
    [void]$rows.Add([pscustomobject]@{ date = $k; day = $d.ToString('ddd', [Globalization.CultureInfo]::GetCultureInfo('en-US')); p = $(if ($p) { $p } else { [ordered]@{} }); exists = ($null -ne $p) })
}
# PC: sessions (durations and temps only), crashes
$sess = $null; $api = Get-WApi 'sessions'; if ($api -and $api.sessions) { $sess = @($api.sessions) } else { $s0 = Read-HGJsonFile (Get-HGTelePath 'sessions.json'); if ($s0) { $sess = @($s0) } }
$from = $monday; $to = $end.AddDays(1)
$inWeek = @($sess | Where-Object { $_ -and $_.start } | Where-Object { $t = [DateTimeOffset]::MinValue; [DateTimeOffset]::TryParse("$($_.start)", $Inv, [Globalization.DateTimeStyles]::None, [ref]$t) -and $t.LocalDateTime -ge $from -and $t.LocalDateTime -lt $to })
$gMin = [Math]::Round(($inWeek | Measure-Object -Property durationMin -Sum).Sum)
$gLong = [Math]::Round(($inWeek | Measure-Object -Property durationMin -Maximum).Maximum)
$cpuMax = ($inWeek | Measure-Object -Property cpuTempMax -Maximum).Maximum; $gpuMax = ($inWeek | Measure-Object -Property gpuTempMax -Maximum).Maximum
$cpuAvg = ($inWeek | Measure-Object -Property cpuTempAvg -Average).Average; $gpuAvg = ($inWeek | Measure-Object -Property gpuTempAvg -Average).Average
$crashes = @(); $cr = Get-WApi 'crashes'
$clist = if ($cr -and $cr.crashes) { @($cr.crashes) } else { $ix = Read-HGJsonFile (Join-Path (Get-HGTelePath 'crashes') 'index.json'); if ($ix -and $ix.crashes) { @($ix.crashes) } elseif ($ix) { @($ix) } else { @() } }
foreach ($c in $clist) { $t = [DateTimeOffset]::MinValue; if ($c.time -and [DateTimeOffset]::TryParse("$($c.time)", $Inv, [Globalization.DateTimeStyles]::None, [ref]$t) -and $t.LocalDateTime -ge $from -and $t.LocalDateTime -lt $to) { $crashes += $(if ($c.likelyCause) { "$($c.likelyCause)" } elseif ($c.type) { "$($c.type)" } else { 'crash' }) } }
# money in the window
$spent = 0.0; $catSum = @{}
foreach ($m in @($monday.ToString('yyyy-MM'), $end.ToString('yyyy-MM')) | Select-Object -Unique) {
    $f = Join-Path $Vault "02 Areas\Money\Transactions\$m.csv"
    if (-not (Test-Path -LiteralPath $f)) { continue }
    foreach ($r in @(Get-Content -LiteralPath $f -Encoding UTF8 | ConvertFrom-Csv)) {
        $a = 0.0; if ("$($r.date)" -lt $monday.ToString('yyyy-MM-dd') -or "$($r.date)" -gt $end.ToString('yyyy-MM-dd')) { continue }
        if ([double]::TryParse("$($r.amount)", [Globalization.NumberStyles]::Float, $Inv, [ref]$a) -and $a -lt 0) { $spent += - $a; $catSum["$($r.category)"] = [double]$catSum["$($r.category)"] - $a }
    }
}
$car = @()
foreach ($k in 'maintenance', 'coding') { foreach ($r in @((Get-HGLifeCarLog $k).rows)) { if ($r.date -ge $monday.ToString('yyyy-MM-dd') -and $r.date -le $end.ToString('yyyy-MM-dd')) { $car += "$k`: $($r.what)" } } }

# ---------- numbers ----------
function Get-WAvg($name) { $v = @($rows | ForEach-Object { $_.p[$name] } | Where-Object { $null -ne $_ -and "$_" -ne '' } | ForEach-Object { [double]$_ }); if ($v.Count) { [Math]::Round(($v | Measure-Object -Average).Average, 1) } else { $null } }
function Get-WSum($name) { $v = @($rows | ForEach-Object { $_.p[$name] } | Where-Object { $null -ne $_ -and "$_" -ne '' } | ForEach-Object { [double]$_ }); if ($v.Count) { [Math]::Round(($v | Measure-Object -Sum).Sum) } else { $null } }
$nWorkouts = @($rows | Where-Object { $_.p['workout'] -or ($_.p['workout_minutes'] -and [double]$_.p['workout_minutes'] -gt 0) -or ($_.p['habits_done'] -contains 'workout') }).Count
$habitDone = @{}; foreach ($h in $habits) { $habitDone[$h.id] = @($rows | Where-Object { @($_.p['habits_done']) -contains $h.id }).Count }
$logged = @($rows | Where-Object { $_.p.Count -gt 0 -and ($_.p.Keys | Where-Object { $_ -notin 'habits_done', 'exercise' }) }).Count
$stats = [ordered]@{
    avg_sleep_hours = (Get-WAvg 'sleep_hours'); avg_mood = (Get-WAvg 'mood'); avg_energy = (Get-WAvg 'energy'); workouts = $nWorkouts
    workout_minutes = (Get-WSum 'workout_minutes'); avg_steps = $(if ($a = Get-WAvg 'steps') { [Math]::Round($a) } else { $null }); study_minutes = (Get-WSum 'study_minutes')
    gaming_minutes = $(if ($gMin) { [int]$gMin } else { [int](Get-WSum 'gaming_minutes') }); gaming_sessions = $inWeek.Count; music_minutes = (Get-WSum 'music_minutes')
    spent = $(if ($spent -gt 0) { [Math]::Round($spent, 2) } else { $null }); crashes = $crashes.Count; days_logged = $logged
}

if (-not $Force -and $logged -eq 0 -and $inWeek.Count -eq 0 -and $spent -le 0) { Write-WLog "skip: nothing logged for $weekId, no note written"; exit 0 }

# ---------- prompt ----------
$persona = ''
try { $ag = [IO.File]::ReadAllText((Join-Path $Vault '10 Wiki\AGENTS.md')); $pm = [regex]::Match($ag, '(?ms)^## Persona\s*\r?\n(.*?)(?=^## |\z)'); if ($pm.Success) { $persona = (($pm.Groups[1].Value -split "`r?`n") | Where-Object { $_ -notmatch '^When you work on the wiki' }) -join "`n"; $persona = $persona.Trim() } } catch { }
if (-not $persona) { $persona = 'You are {{AI_NAME}}, the local assistant of {{OWNER_PLAIN}}. Talk like a chill friend: casual, short, a bit of humor, no lectures. Roast them a little: light teasing about their habits and numbers, like a good friend would. Never mean, never about sensitive stuff, and drop the jokes when they seem down or stressed. Plain words, no long dashes.' }
$sys = $persona + "`n`nRight now you are writing their weekly recap note from the FACTS JSON you are given. Hard rules: only state numbers and facts that appear in FACTS, copied exactly; no targets, goals, budgets, limits, recommended amounts or comparisons (to other weeks, to averages, to what is healthy) unless FACTS contains them; if something is missing from FACTS, skip it without comment; a single weight reading is not a trend; never name specific games; never use em dashes or en dashes; no headings other than the ones asked for; 100 to 200 words total."
$fmt = { param($v, $unit) if ($null -eq $v -or "$v" -eq '') { 'not logged' } else { "$v$unit" } }
# compact facts: only values that exist (missing things are simply absent, so the model has nothing to invent from)
$budgetRows = @(); $bf = Join-Path $Vault '02 Areas\Money\budgets.csv'
if (Test-Path -LiteralPath $bf) { $budgetRows = @(Get-Content -LiteralPath $bf -Encoding UTF8 | Where-Object { $_.Trim() -and -not $_.TrimStart().StartsWith('#') } | ConvertFrom-Csv | Where-Object { $_.category -and "$($_.monthly_budget)".Trim() }) }
$hasTargets = $budgetRows.Count -gt 0
$factDays = New-Object System.Collections.ArrayList
foreach ($r in $rows) {
    $p = $r.p; $o = [ordered]@{ day = "$($r.day) $($r.date)" }
    foreach ($k in 'sleep_hours', 'mood', 'energy', 'workout', 'workout_minutes', 'steps', 'weight_lb', 'study_minutes', 'gaming_minutes', 'music_minutes', 'work_win', 'learned') { if ($null -ne $p[$k] -and "$($p[$k])" -ne '') { $o[$k] = $p[$k] } }
    $hd = @(@($p['habits_done']) | Where-Object { $_ }); if ($hd.Count) { $o['habits_done'] = @($habits | Where-Object { $hd -contains $_.id } | ForEach-Object { $_.name }) }
    if ($o.Count -gt 1) { [void]$factDays.Add($o) }
}
$tot = [ordered]@{ days_with_checkin = $logged }
foreach ($k in $stats.Keys) { if ($k -notin 'gaming_sessions', 'crashes', 'days_logged', 'spent' -and $null -ne $stats[$k] -and "$($stats[$k])" -ne '' -and -not ($k -eq 'workouts' -and $stats[$k] -eq 0) -and -not ($k -eq 'gaming_minutes' -and $stats[$k] -eq 0)) { $tot[$k] = $stats[$k] } }
$hab = [ordered]@{}; foreach ($h in $habits) { if ($habitDone[$h.id]) { $hab[$h.name] = $habitDone[$h.id] } }
if ($hab.Count) { $tot['habit_days_done_out_of_7'] = $hab }
$facts = [ordered]@{ week = $weekId; from = $monday.ToString('yyyy-MM-dd'); to = $end.ToString('yyyy-MM-dd'); days = @($factDays.ToArray()); totals = $tot }
if ($inWeek.Count) { $facts['pc'] = [ordered]@{ gaming_sessions = $inWeek.Count; gaming_hours = [Math]::Round([double]$stats.gaming_minutes / 60, 1); longest_session_min = $gLong; hottest_cpu_c = [Math]::Round([double]$cpuMax); hottest_gpu_c = [Math]::Round([double]$gpuMax) } }
if ($crashes.Count) { $facts['pc_crashes'] = @($crashes | Select-Object -Unique) }
if ($spent -gt 0) { $m = [ordered]@{ spent_dollars = [Math]::Round($spent) }; $tc = @($catSum.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 3 | ForEach-Object { [ordered]@{ category = $_.Key; dollars = [Math]::Round($_.Value) } }); if ($tc.Count) { $m['top_categories'] = $tc }; if ($hasTargets) { $m['monthly_budgets'] = @($budgetRows | ForEach-Object { [ordered]@{ category = $_.category; dollars = $_.monthly_budget } }) }; $facts['money'] = $m }
if ($car.Count) { $facts['car'] = @($car) }
$factsJson = ConvertTo-Json -InputObject $facts -Depth 6 -Compress
$user = "FACTS:`n$factsJson`n`nWrite their weekly note in exactly this shape:`n**The week in short**: two or three sentences.`n**Wins**: two to four bullet points.`n**Watch out**: one or two bullet points, only if FACTS shows something (low sleep, low mood, crashes); otherwise one light line.`n**One thing for next week**: one small, concrete suggestion based only on FACTS."

if ($DryRun) {
    Write-Host "=== week $weekId -> $out"
    Write-Host "=== SYSTEM"; Write-Host $sys
    Write-Host "=== USER"; Write-Host $user
    Write-Host "=== stats"; Write-Host ($stats | ConvertTo-Json -Compress)
    exit 0
}

# Post-check: with no goals or budgets in the data, drop any sentence that talks about targets/goals/budgets.
function Remove-WTargetTalk([string]$t) {
    $bad = '(?i)\b(target|targets|goal|goals|budget|budgets|quota|on track|off track|recommended|aim(ed|ing)? for|benchmark|ideal)\b'
    $out = New-Object System.Collections.ArrayList
    foreach ($line in ($t -split "`r?`n")) {
        $m = [regex]::Match($line, '^(\s*(?:[-*]\s+)?(?:\*\*[^*]+\*\*:?\s*)?)(.*)$')
        $pre = $m.Groups[1].Value; $rest = $m.Groups[2].Value
        if (-not ($rest -match $bad)) { [void]$out.Add($line); continue }
        $keep = @([regex]::Split($rest, '(?<=[.!?])\s+') | Where-Object { $_ -and $_ -notmatch $bad })
        if ($keep.Count) { [void]$out.Add($pre + ($keep -join ' ')) }
        elseif ($pre -match '\*\*') { [void]$out.Add($pre.TrimEnd() + $(if ($pre -match 'Watch out') { ' Nothing to flag.' } else { '' })) }   # keep the heading, drop the claim
    }
    ($out -join "`n").Trim()
}
# ---------- model ----------
# HARD RULE (Hari): this script NEVER starts Ollama and NEVER loads a model. It only uses the chat model if {{OWNER_PLAIN}}
# themselves already woke it (orb, Wake button, a chat message, the "{{AI_NAME}}" launcher, or opening Ollama).
# Otherwise it writes a small pending marker (state\pending-weekly.json) and exits quietly; Run-PendingAI.ps1 runs it
# again the next time {{OWNER_PLAIN}} wakes the AI. Test switch: env HG_AI_ASSUME_UNLOADED=1 pretends nothing is loaded.
function Test-WModelLoaded {
    if ($env:HG_AI_ASSUME_UNLOADED -eq '1') { return $false }
    try { $ps0 = Invoke-RestMethod -Uri "$OllamaUrl/api/ps" -TimeoutSec 2; return (@($ps0.models | Where-Object { $_.name -eq $model -or $_.model -eq $model }).Count -gt 0) } catch { return $false }
}
$PendingDir = Join-Path $PSScriptRoot 'state'
$PendingFile = Join-Path $PendingDir 'pending-weekly.json'
if (-not (Test-WModelLoaded)) {
    try {
        if (-not (Test-Path -LiteralPath $PendingDir)) { [void](New-Item -ItemType Directory -Path $PendingDir -Force) }
        [IO.File]::WriteAllText($PendingFile, (ConvertTo-Json -Compress -InputObject ([ordered]@{ week = $weekId; markedAt = (Get-Date).ToString('s'); reason = 'AI not on; waiting for {{OWNER_PLAIN}} to wake it' })), (New-Object Text.UTF8Encoding($false)))
    } catch { }
    Write-WLog "pending: the AI is not on, left a marker for $weekId (it runs when {{OWNER_PLAIN}} wakes the AI)"
    exit 0
}
$aiText = $null; $usedModel = $null
try {
    $tags = Invoke-RestMethod -Uri "$OllamaUrl/api/tags" -TimeoutSec 10
    if (@($tags.models | Where-Object { $_.name -eq $model -or $_.model -eq $model }).Count -eq 0) { Write-WLog "model $model is not installed; writing numbers only" }
    else {
        # the model is already loaded by {{OWNER_PLAIN}}: reuse it as is and keep it as long as they asked for (30m)
        $req = [ordered]@{ model = $model; stream = $false; think = $false; keep_alive = '30m'
            options = [ordered]@{ num_ctx = 32768; temperature = 0.3 }
            messages = @([ordered]@{ role = 'system'; content = $sys }, [ordered]@{ role = 'user'; content = $user }) }
        $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $req -Depth 6 -Compress))
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $resp = Invoke-WebRequest -Uri "$OllamaUrl/api/chat" -Method Post -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec $TimeoutSec -UseBasicParsing
        $txt = [Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray()) | ConvertFrom-Json
        $aiText = "$($txt.message.content)"
        $aiText = [regex]::Replace($aiText, '(?s)<think>.*?</think>', '').Trim()
        $aiText = $aiText -replace '\s*[—―]\s*', ', ' -replace '–', '-'
        if (-not $hasTargets) { $aiText = Remove-WTargetTalk $aiText }
        $usedModel = $model
        Write-WLog "model answered in $([Math]::Round($sw.Elapsed.TotalSeconds, 1)) s ($($aiText.Length) chars)"
    }
} catch { Write-WLog "model call failed: $($_.Exception.Message)" }
if (-not $aiText) {
    # the model went away or failed mid-way: do not write a numbers-only note, try again when they wake the AI
    try { if (-not (Test-Path -LiteralPath $PendingDir)) { [void](New-Item -ItemType Directory -Path $PendingDir -Force) }; [IO.File]::WriteAllText($PendingFile, (ConvertTo-Json -Compress -InputObject ([ordered]@{ week = $weekId; markedAt = (Get-Date).ToString('s'); reason = 'model call did not finish' })), (New-Object Text.UTF8Encoding($false))) } catch { }
    Write-WLog 'pending: no answer from the model, left a marker'
    exit 0
}

# ---------- note ----------
$fm = [ordered]@{ tags = @('weekly', 'ai'); week = $weekId; from = $monday.ToString('yyyy-MM-dd'); to = $end.ToString('yyyy-MM-dd'); generated = (Get-Date).ToString('s'); model = $usedModel; source = 'life-weekly' }
foreach ($k in $stats.Keys) { $fm[$k] = $stats[$k] }
$fmText = ''
foreach ($k in $fm.Keys) { $fmText += ((ConvertTo-HGLifeYamlLines $k $fm[$k]) -join "`n") + "`n" }
$fmText = $fmText -replace '(?m)^tags:\r?\n  - weekly\r?\n  - ai$', 'tags: [weekly, ai]'
$tbl = @('| | |', '|---|---|')
$tbl += "| Average sleep | $(& $fmt $stats.avg_sleep_hours ' h') |"
$tbl += "| Average mood / energy | $(& $fmt $stats.avg_mood '') / $(& $fmt $stats.avg_energy '') |"
$tbl += "| Workouts | $($stats.workouts)$(if ($stats.workout_minutes) { " ($($stats.workout_minutes) min)" }) |"
$tbl += "| Average steps | $(& $fmt $stats.avg_steps '') |"
$tbl += "| Study | $(& $fmt $stats.study_minutes ' min') |"
$tbl += "| Gaming | " + $(if ($stats.gaming_sessions) { "$($stats.gaming_sessions) sessions, $([Math]::Round([double]$stats.gaming_minutes / 60, 1)) h" } elseif ($stats.gaming_minutes) { "$([Math]::Round([double]$stats.gaming_minutes / 60, 1)) h (from your notes)" } else { 'none' }) + " |"
$tbl += "| Hottest CPU / GPU in games | $(& $fmt $(if ($cpuMax) { [Math]::Round($cpuMax) }) ' C') / $(& $fmt $(if ($gpuMax) { [Math]::Round($gpuMax) }) ' C') |"
$tbl += "| Crashes | $($crashes.Count) |"
$tbl += "| Spent | $(if ($spent -gt 0) { '{0:0.00}' -f $spent } else { 'not imported' }) |"
$hab = ($habits | ForEach-Object { "$($_.name) $($habitDone[$_.id])/7" }) -join ', '
$links = ($rows | ForEach-Object { "[[$($_.date)]]" }) -join ' | '
$body = "# Your week ($weekId)`n`n" +
    $(if ($aiText) { $aiText + "`n`n" } else { "_The local AI was not available, so here are just the numbers._`n`n" }) +
    "## The numbers`n" + ($tbl -join "`n") + "`n`nHabits: $hab`n`n## Days`n$links`n`n" +
    "_Written on this PC by your local AI from your daily notes and PC Manager's PC data. Nothing left the PC._`n"
$text = "---`n" + $fmText + "---`n" + $body
$dir = Split-Path -Parent $out; if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
$tmp = "$out.tmp-$PID"
[IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($false)))
if ([IO.File]::Exists($out)) { [IO.File]::Replace($tmp, $out, [NullString]::Value) } else { [IO.File]::Move($tmp, $out) }
try { Remove-Item -LiteralPath $PendingFile -Force -ErrorAction SilentlyContinue } catch { }
Write-WLog "wrote $out (ai: $([bool]$aiText))"
exit 0
