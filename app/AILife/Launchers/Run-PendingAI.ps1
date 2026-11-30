# Built by Hari - MIT License
# {{AI_NAME}}: runs the AI jobs that were postponed because the AI was off (weekly note, memory step).
# HARD RULE (Hari): this script NEVER starts Ollama and NEVER loads a model. It is called only AFTER {{OWNER_PLAIN}} woke the AI
# themselves (orb, Wake button, a chat message, the "{{AI_NAME}}" launcher, or opening Ollama). It does nothing unless a
# pending marker exists, the chat model is already loaded, and they are not gaming. Hidden, low priority, one copy at a time.
#
# Markers (left by the two scheduled jobs when the AI was off):
#   Developer - Hari\Tools\gift-modules\state\pending-memory.json   -> aichat-memory.ps1 -Mode Nightly
#   <AI root>\Life-Importers\weekly\state\pending-weekly.json       -> Write-WeeklyNote.ps1 -Week <marker week>
# Test switches: env HG_AI_ASSUME_UNLOADED=1 pretends nothing is loaded; -DryRun lists what it would run and runs nothing.
param([switch]$DryRun, [int]$WaitSec = 180)
$ErrorActionPreference = 'SilentlyContinue'
$AIRoot = Split-Path -Parent $PSScriptRoot                     # <AI root>\Launchers -> <AI root> (honours a custom aiRoot)
$Dev = Split-Path -Parent $AIRoot                              # <AI root> -> Developer (second drive)
$MemMarker = Join-Path $Dev 'Developer - Hari\Tools\gift-modules\state\pending-memory.json'
$WkMarker = Join-Path $AIRoot 'Life-Importers\weekly\state\pending-weekly.json'
$MemPs1 = Join-Path $Dev 'Developer - Hari\Tools\gift-modules\aichat-memory.ps1'
$WkPs1 = Join-Path $AIRoot 'Life-Importers\weekly\Write-WeeklyNote.ps1'
$Log = Join-Path $PSScriptRoot 'Run-PendingAI.log'
$PsExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$OllamaPort = 11434   # from hariai-config.json when it is there (HariAI-Config.ps1 sits in the same folder)
try { . (Join-Path $PSScriptRoot 'HariAI-Config.ps1'); if ((Get-HariAIConfig).OllamaUrl -match ':(\d+)$') { $OllamaPort = [int]$Matches[1] } } catch { }

function Write-PLog([string]$m) {
    try {
        $old = @(); if (Test-Path -LiteralPath $Log) { $old = @(Get-Content -LiteralPath $Log -Tail 150) }
        Set-Content -LiteralPath $Log -Value (@($old) + ('{0:yyyy-MM-dd HH:mm:ss}  {1}' -f (Get-Date), $m)) -Encoding UTF8
    } catch { }
}

# nothing pending: leave at once (cheap, so the app can call this after every wake)
$haveMem = Test-Path -LiteralPath $MemMarker
$haveWk = Test-Path -LiteralPath $WkMarker
if (-not $haveMem -and -not $haveWk) { exit 0 }

# low priority for this script and the children it starts
try { [Diagnostics.Process]::GetCurrentProcess().PriorityClass = [Diagnostics.ProcessPriorityClass]::Idle } catch { }

# one copy at a time
$mx = New-Object System.Threading.Mutex($false, 'Local\HarisGiftPendingAI')
$have = $false; try { $have = $mx.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $have = $true }
if (-not $have) { exit 0 }

function Get-ChatModel {
    $m = '{{CHAT_MODEL}}'
    try { $s = [IO.File]::ReadAllText((Join-Path $Dev 'Start Here\app\settings.json')) | ConvertFrom-Json; $v = "$($s.ui.'ai.chat.model')".Trim(); if ($v -match '^[A-Za-z0-9._:/-]{1,100}$') { $m = $v } } catch { }
    $m
}
# read-only: asks Ollama what is loaded. Never starts it, never loads anything.
function Test-ModelLoaded([string]$model) {
    if ($env:HG_AI_ASSUME_UNLOADED -eq '1') { return $false }
    try {
        $tc = New-Object System.Net.Sockets.TcpClient
        $ok = $tc.BeginConnect('127.0.0.1', $OllamaPort, $null, $null).AsyncWaitHandle.WaitOne(300) -and $tc.Connected; $tc.Close()
        if (-not $ok) { return $false }
        $r = Invoke-RestMethod -Uri "http://127.0.0.1:$OllamaPort/api/ps" -TimeoutSec 2 -UseBasicParsing
        return (@($r.models | Where-Object { $_.name -eq $model -or $_.model -eq $model }).Count -gt 0)
    } catch { return $false }
}
function Get-GamingReason {
    try {   # Game Mode engaged and not restored (same rule as the app)
        $gmLog = Join-Path $Dev 'Game Mode\gamemode.log'
        if (Test-Path -LiteralPath $gmLog) {
            $eng = $null; $res = $null
            foreach ($l in @(Get-Content -LiteralPath $gmLog -Tail 300)) {
                if ($l -match '^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s+(ENGAGE done|restore)') { if ($Matches[3] -eq 'ENGAGE done') { $eng = "$($Matches[1])T$($Matches[2])" } else { $res = "$($Matches[1])T$($Matches[2])" } }
            }
            $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToString('s')
            if ($eng -and $eng -gt $boot -and (-not $res -or $eng -gt $res)) { return 'Game Mode is on' }
        }
    } catch { }
    try {   # a fullscreen game / presentation (Windows quiet-time state: busy, D3D fullscreen, presentation)
        if (-not ('HGPendingQuns' -as [type])) { Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class HGPendingQuns { [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int s); public static int Get() { int s; return SHQueryUserNotificationState(out s) == 0 ? s : 0; } }' }
        $q = [HGPendingQuns]::Get(); if ($q -in 2, 3, 4) { return 'a fullscreen app or game is running' }
    } catch { }
    $null
}

$model = Get-ChatModel
$t0 = Get-Date
# {{OWNER_PLAIN}} just woke the AI: the model may still be loading, so wait (read-only) for it. If it never shows up, leave quietly.
while (-not (Test-ModelLoaded $model)) {
    if (((Get-Date) - $t0).TotalSeconds -ge $WaitSec) { Write-PLog "skip: $model is not loaded, markers stay"; try { $mx.ReleaseMutex() } catch { }; exit 0 }
    Start-Sleep -Seconds 5
}
$g = Get-GamingReason
if ($g) { Write-PLog "skip: $g, markers stay"; try { $mx.ReleaseMutex() } catch { }; exit 0 }

function Invoke-Hidden([string]$ps1, [string]$more) {
    if ($DryRun) { Write-PLog "dry run: would run $ps1 $more"; Write-Host "would run $ps1 $more"; return }
    $p = Start-Process -FilePath $PsExe -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ps1 + '" ' + $more) -WindowStyle Hidden -PassThru
    try { $p.PriorityClass = [Diagnostics.ProcessPriorityClass]::Idle } catch { }
    [void]$p.WaitForExit(35 * 60 * 1000)
}

# weekly note first (it needs the model most), then the memory step; each script re-checks "loaded" and "gaming" itself
if ($haveWk) {
    $wk = $null; try { $wk = (Get-Content -LiteralPath $WkMarker -Raw | ConvertFrom-Json).week } catch { }
    $note = if ($wk) { Join-Path $Dev "{{AI_NAME}}\05 Daily\Weekly\$wk.md" } else { $null }
    if (-not $wk -or (Test-Path -LiteralPath $note) -or ((Get-Item -LiteralPath $WkMarker).LastWriteTime -lt (Get-Date).AddDays(-4))) {
        if (-not $DryRun) { Remove-Item -LiteralPath $WkMarker -Force }   # note already there, or the marker is stale
        Write-PLog "weekly: nothing to do for $wk (cleared marker)"
    } else { Write-PLog "weekly: running for $wk"; Invoke-Hidden $WkPs1 "-Week $wk" }
}
if ($haveMem -and (Test-Path -LiteralPath $MemPs1)) { Write-PLog 'memory: running'; Invoke-Hidden $MemPs1 '-Mode Nightly' }
try { $mx.ReleaseMutex() } catch { }
exit 0
