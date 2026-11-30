# Built by Hari - MIT License
# {{AI_NAME}}: one click into everything (runs hidden through "Start AI.vbs").
#  1. Starts the local Ollama server hidden if it is not answering (127.0.0.1:11434), waits up to 20 s.
#  2. Opens Obsidian on the {{AI_NAME}} vault (chat panel: Smart Second Brain). Falls back to VS Code if Obsidian is missing.
#  3. Opens VS Code on the vault (Continue, Ctrl+L). Skip with -NoCode.
#  4. Warms the main model (empty prompt, keep_alive 30m) so the first answer is fast. Skip with -NoWarm.
# -OllamaOnly: only steps 1 and 4. This is the SHARED "start local AI" helper: anything that needs Ollama
#   (PC Manager's Ask my local AI, the chat page, the orb) runs  wscript.exe "<this folder>\Start AI.vbs" /ollamaonly
#   (add /nowarm to skip loading the model). Returns at once if Ollama already answers; the warm step is skipped
#   when the model is already loaded.
# Safe to run again: anything already running is just focused or reused. Local only, no admin.
param([switch]$NoCode, [switch]$OllamaOnly, [switch]$NoWarm)

$ErrorActionPreference = 'Continue'
$AIRoot  = Split-Path -Parent $PSScriptRoot          # ...\Developer\AI (this file is in AI\Launchers)
$Vault   = Join-Path (Split-Path -Parent $AIRoot) '{{AI_NAME}}'
$Models  = $(if ([Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')) { [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User') } else { Join-Path $AIRoot 'Ollama\Models' })
$Base    = 'http://127.0.0.1:11434'
$Model   = '{{CHAT_MODEL}}'
$OllamaExeCfg = ''
# HariAI config (written by Install-AISuite.ps1 as hariai-config.json next to this file): existing Ollama, models folder, chat model.
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'HariAI-Config.ps1')) {
    try {
        . (Join-Path $PSScriptRoot 'HariAI-Config.ps1'); $hc = Get-HariAIConfig
        $Base = $hc.OllamaUrl; $Models = $hc.OllamaModels; $OllamaExeCfg = $hc.OllamaExe
        if ($hc.ChatModel -match '^[A-Za-z0-9._:/-]{1,100}$') { $Model = $hc.ChatModel }
    } catch { }
}
$OllamaPort = $(if ($Base -match ':(\d+)$') { [int]$Matches[1] } else { 11434 })
$LogFile = Join-Path $PSScriptRoot 'Start AI.log'

function Write-Log([string]$m) {
    try {
        $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
        $old = @(); if (Test-Path -LiteralPath $LogFile) { $old = @(Get-Content -LiteralPath $LogFile -Tail 199) }
        Set-Content -LiteralPath $LogFile -Value (@($old) + $line) -Encoding UTF8
    } catch { }
}

function Test-Ollama {
    # Fast path: a 300 ms TCP probe (connection refused returns at once), then one quick HTTP check.
    try {
        $tc = New-Object System.Net.Sockets.TcpClient
        $ok = $tc.BeginConnect('127.0.0.1', $OllamaPort, $null, $null).AsyncWaitHandle.WaitOne(300) -and $tc.Connected
        $tc.Close(); if (-not $ok) { return $false }
    } catch { return $false }
    try { $null = Invoke-RestMethod -Uri "$Base/api/version" -TimeoutSec 2 -UseBasicParsing; $true } catch { $false }
}

function Test-ModelLoaded {
    try { $ps = Invoke-RestMethod -Uri "$Base/api/ps" -TimeoutSec 2 -UseBasicParsing; [bool](@($ps.models) | Where-Object { $_.name -eq $Model -or $_.model -eq $Model }) } catch { $false }
}

function Start-OllamaHidden {
    if (Test-Ollama) { Write-Log 'ollama: already answering'; return $true }
    # existing install first (config "ollama.exe"), then a portable copy under the AI root, then the normal per-user install, then PATH
    $exe = @($OllamaExeCfg, (Join-Path $AIRoot 'Ollama\Program\ollama.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
    if (-not $exe) { $g = Get-Command ollama.exe -ErrorAction SilentlyContinue; if ($g) { $exe = $g[0].Source } }
    if (-not $exe) { Write-Log 'ollama: not installed (set "ollama.exe" in config.json)'; return $false }
    # Same settings as "AI Chat (Ollama).cmd", plus the 32k context the app uses.
    $env:OLLAMA_HOST = "127.0.0.1:$OllamaPort"
    $env:OLLAMA_MODELS = $Models
    $env:OLLAMA_CONTEXT_LENGTH = '32768'
    if (-not $env:OLLAMA_FLASH_ATTENTION) { $env:OLLAMA_FLASH_ATTENTION = '1' }
    if (-not $env:OLLAMA_KV_CACHE_TYPE) { $env:OLLAMA_KV_CACHE_TYPE = 'q8_0' }
    # If an Ollama process is already starting up, give it a moment before starting another one.
    if (Get-Process -Name 'ollama', 'ollama app' -ErrorAction SilentlyContinue) {
        for ($i = 0; $i -lt 12; $i++) { if (Test-Ollama) { Write-Log 'ollama: came up'; return $true }; Start-Sleep -Milliseconds 250 }
    }
    try { Start-Process -FilePath $exe -ArgumentList 'serve' -WindowStyle Hidden -WorkingDirectory (Split-Path $exe) | Out-Null; Write-Log 'ollama: started hidden (ollama serve)' }
    catch { Write-Log "ollama: start failed: $($_.Exception.Message)"; return $false }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 20) { if (Test-Ollama) { Write-Log "ollama: answering after $([math]::Round($sw.Elapsed.TotalSeconds, 1)) s"; return $true }; Start-Sleep -Milliseconds 250 }
    Write-Log 'ollama: no answer after 20 s'; $false
}

function Invoke-Warm {
    if (Test-ModelLoaded) { Write-Log "warm: $Model already loaded, skipped"; return }
    try {
        $body = @{ model = $Model; prompt = ''; keep_alive = '30m' } | ConvertTo-Json -Compress
        $null = Invoke-RestMethod -Uri "$Base/api/generate" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 180 -UseBasicParsing
        Write-Log "warm: $Model loaded (keep_alive 30m)"
    } catch { Write-Log "warm: failed: $($_.Exception.Message)" }
}

function Get-CodeExe {
    foreach ($p in @((Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe'), (Join-Path $env:ProgramFiles 'Microsoft VS Code\Code.exe'))) {
        if (Test-Path -LiteralPath $p) { return $p }
    }
    $null
}

function Open-VSCode {
    $code = Get-CodeExe
    if (-not $code) { Write-Log 'vscode: not installed'; return $false }
    $running = @(Get-Process -Name 'Code' -ErrorAction SilentlyContinue)
    if ($running | Where-Object { $_.MainWindowTitle -like '*{{AI_NAME}}*' }) {
        # Already open on the vault: ask VS Code to focus it (it reuses the window that has this folder).
        Start-Process -FilePath $code -ArgumentList @('--reuse-window', ('"' + $Vault + '"')) | Out-Null; Write-Log 'vscode: vault already open, focused'
    } elseif ($running) {
        # VS Code is open on something else: never swap their project out, use a new window.
        Start-Process -FilePath $code -ArgumentList @('--new-window', ('"' + $Vault + '"')) | Out-Null; Write-Log 'vscode: opened vault in a new window'
    } else {
        Start-Process -FilePath $code -ArgumentList @('--reuse-window', ('"' + $Vault + '"')) | Out-Null; Write-Log 'vscode: opened vault'
    }
    $true
}

function Register-ObsidianVault {
    # Obsidian only opens vaults it knows. On the very first run (Obsidian closed, vault not listed)
    # add the vault to Obsidian's vault list, the same entry "Open folder as vault" would make.
    $cfgDir = Join-Path $env:APPDATA 'obsidian'; $cfg = Join-Path $cfgDir 'obsidian.json'
    if (Get-Process -Name 'Obsidian' -ErrorAction SilentlyContinue) { return }
    try {
        $j = $null
        if (Test-Path -LiteralPath $cfg) {
            $raw = [IO.File]::ReadAllText($cfg)
            if ($raw -match [regex]::Escape(($Vault -replace '\\', '\\'))) { return }
            $j = $raw | ConvertFrom-Json
            Copy-Item -LiteralPath $cfg -Destination "$cfg.before-my-ai" -Force
        }
        if (-not $j) { $j = [pscustomobject]@{} }
        if (-not $j.PSObject.Properties['vaults']) { $j | Add-Member -NotePropertyName vaults -NotePropertyValue ([pscustomobject]@{}) }
        foreach ($p in $j.vaults.PSObject.Properties) { if ($p.Value.PSObject.Properties['open']) { $p.Value.open = $false } }
        $id = -join ((1..16) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
        $j.vaults | Add-Member -NotePropertyName $id -NotePropertyValue ([pscustomobject]@{ path = $Vault; ts = [DateTimeOffset]::Now.ToUnixTimeMilliseconds(); open = $true })
        if (-not (Test-Path -LiteralPath $cfgDir)) { New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null }
        [IO.File]::WriteAllText($cfg, ($j | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
        Write-Log "obsidian: registered the vault in obsidian.json (id $id)"
    } catch { Write-Log "obsidian: could not register vault: $($_.Exception.Message)" }
}

function Open-Obsidian {
    $exe = Join-Path $env:LOCALAPPDATA 'Programs\Obsidian\Obsidian.exe'
    if (-not (Test-Path -LiteralPath $exe)) { Write-Log 'obsidian: not installed'; return $false }
    Register-ObsidianVault
    $uri = 'obsidian://open?path=' + [uri]::EscapeDataString($Vault)
    try { Start-Process -FilePath $uri | Out-Null; Write-Log 'obsidian: opened vault via URI'; return $true }
    catch { Write-Log "obsidian: URI failed ($($_.Exception.Message)), starting the app"; Start-Process -FilePath $exe | Out-Null; return $true }
}

Write-Log ("start (NoCode={0} OllamaOnly={1} NoWarm={2})" -f [bool]$NoCode, [bool]$OllamaOnly, [bool]$NoWarm)
$up = Start-OllamaHidden
if (-not $OllamaOnly) {
    $obs = Open-Obsidian
    if (-not $NoCode -or -not $obs) { [void](Open-VSCode) }
}
if ($up -and -not $NoWarm) { Invoke-Warm }
Write-Log 'done'
