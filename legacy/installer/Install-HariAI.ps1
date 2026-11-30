# Built by Hari - MIT License

<#
.SYNOPSIS
    Installs the HariAI "life" part on its own (no PC Manager needed): the Obsidian vault (second brain), the
    one-click launcher, the voice service files and the life importers. Run Install-AISuite.ps1 first for the models.

.DESCRIPTION
    Settings come from config.json (repo root, or next to this script; see config.example.json): ownerName, aiName,
    appName, developerDir, aiRoot, models.chat. Template tokens in the files ({{AI_NAME}}, {{OWNER_PLAIN}}, ...) are
    filled in while copying.
    - Vault: <developerDir>\<aiName>. Existing notes are never overwritten (only missing files are added).
    - Launchers, voice service, importers: <aiRoot> (default <developerDir>\AI). Code files are replaced; a copy of
      each replaced file goes to <aiRoot>\Backups\hariai-<time>.
    - Desktop shortcut "<aiName>" (skip with -NoShortcuts).
    - Nothing starts at sign-in. The weekly note task (HariAI-Weekly) is registered only with -RegisterWeeklyTask,
      and the AI is never started by it (it waits for you to wake the AI).
    - The Smart Second Brain Obsidian plugin is NOT bundled (third-party); 00 Start Here in the vault explains how to
      add it from Obsidian's Community plugins.
    No admin rights, no downloads, no accounts.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File Install-HariAI.ps1 -WhatIf
    powershell -ExecutionPolicy Bypass -File Install-HariAI.ps1 -RegisterWeeklyTask
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$NoShortcuts,
    [switch]$RegisterWeeklyTask,
    [string]$ConfigPath = ''
)
$ErrorActionPreference = 'Stop'
$DryRun = [bool]$WhatIfPreference
$WhatIfPreference = $false
$Pkg  = $(if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path })
$Repo = Split-Path -Parent $Pkg
$UserHome = [Environment]::GetFolderPath('UserProfile')

$CfgFile = @($ConfigPath, (Join-Path $Pkg 'config.json'), (Join-Path $Repo 'config.json')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
$Cfg = $null
if ($CfgFile) { $Cfg = Get-Content -LiteralPath $CfgFile -Raw | ConvertFrom-Json }
function Get-CfgValue([string]$path, $default = '') {
    $o = $Cfg; foreach ($k in $path -split '\.') { if ($null -eq $o) { break }; $o = $o.$k }
    if ($null -eq $o -or "$o".Trim() -eq '') { return $default }; return $o
}
function Clean-Name([string]$s) { ($s -replace "[^\p{L}\p{N} \-]", '').Trim() }

$Owner  = Clean-Name "$(Get-CfgValue 'ownerName' 'Hari')"; if (-not $Owner) { $Owner = 'Hari' }
$AIName = Clean-Name "$(Get-CfgValue 'aiName' 'HariAI')"; if (-not $AIName) { $AIName = 'HariAI' }
$App    = "$(Get-CfgValue 'appName' 'PC Manager')"
$Dev    = "$(Get-CfgValue 'developerDir' (Join-Path $UserHome 'Developer'))".TrimEnd('\')
$AI     = "$(Get-CfgValue 'aiRoot' (Join-Path $Dev 'AI'))".TrimEnd('\')
$Chat   = "$(Get-CfgValue 'models.chat' '')"
if (-not $Chat) {   # the model Install-AISuite picked for this PC, else a small default
    $rc = Join-Path $AI 'Launchers\hariai-config.json'
    if (Test-Path -LiteralPath $rc) { try { $Chat = "$((Get-Content -LiteralPath $rc -Raw | ConvertFrom-Json).models.chat)" } catch { } }
    if (-not $Chat) { $Chat = 'huihui_ai/qwen3-abliterated:4b' }
}
if ($Chat -notmatch '^[A-Za-z0-9._:/-]{1,100}$') { throw "models.chat is not a valid Ollama model name: $Chat" }

$Src = @((Join-Path $Pkg 'payload\AILife'), (Join-Path $Repo 'app\AILife')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
$VaultSrc = @((Join-Path $Pkg 'payload\AILife\Vault'), (Join-Path $Repo 'vault')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $Src -or -not $VaultSrc) { throw 'HariAI files not found (app\AILife and vault\ next to the installer folder)' }
$Vault = Join-Path $Dev $AIName
$Bak = Join-Path $AI ('Backups\hariai-' + (Get-Date -Format 'yyyyMMdd_HHmmss'))

$Tokens = [ordered]@{
    '{{OWNER_NAME}}' = [System.Net.WebUtility]::HtmlEncode($Owner); '{{OWNER_PLAIN}}' = $Owner; '{{AI_NAME}}' = $AIName
    '{{CHAT_MODEL}}' = $Chat; '{{PROFILE}}' = $UserHome; '{{TODAY}}' = (Get-Date -Format 'yyyy-MM-dd'); '{{APP_NAME}}' = $App
}
$TextExt = '.ps1', '.psm1', '.vbs', '.cmd', '.html', '.js', '.css', '.json', '.md', '.txt', '.py', '.toml', '.base', '.canvas'
$Skip = '\\(\.venv|__pycache__|state)\\|\.log$|\.pyc$'

function Say([string]$m, [string]$c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Copy-Filled([string]$from, [string]$to) {
    New-Item -ItemType Directory -Force -Path (Split-Path $to) | Out-Null
    if ($TextExt -contains [IO.Path]::GetExtension($from).ToLower()) {
        $raw = [IO.File]::ReadAllBytes($from)
        $bom = ($raw.Length -ge 3 -and $raw[0] -eq 0xEF -and $raw[1] -eq 0xBB -and $raw[2] -eq 0xBF)
        $txt = [IO.File]::ReadAllText($from)
        foreach ($k in $Tokens.Keys) { $txt = $txt.Replace($k, $Tokens[$k]) }
        [IO.File]::WriteAllText($to, $txt, (New-Object Text.UTF8Encoding($bom)))   # keep the BOM: PowerShell 5.1 needs it for non-ASCII
    } else { Copy-Item -LiteralPath $from -Destination $to -Force }
}
function Install-Tree([string]$from, [string]$to, [switch]$KeepExisting) {
    $n = 0; $kept = 0
    foreach ($f in Get-ChildItem -LiteralPath $from -Recurse -File -Force) {
        $rel = $f.FullName.Substring($from.Length).TrimStart('\')
        if ($f.FullName -match $Skip -or $rel -eq '_dirs.txt') { continue }
        $rel = $rel -replace '(^|\\)__AI__(\\|$)', "`$1$AIName`$2"
        $out = Join-Path $to $rel
        if (Test-Path -LiteralPath $out) {
            if ($KeepExisting) { $kept++; continue }
            if (-not $DryRun) { $b = Join-Path $Bak $rel; New-Item -ItemType Directory -Force -Path (Split-Path $b) | Out-Null; Copy-Item -LiteralPath $out -Destination $b -Force }
        }
        $n++
        if (-not $DryRun) { Copy-Filled $f.FullName $out }
    }
    Say ("   {0}: {1} file(s) {2}{3}" -f $to, $n, $(if ($DryRun) { 'would be written' } else { 'written' }), $(if ($kept) { ", $kept existing kept" } else { '' }))
}

Write-Host ''; Say "== HariAI ($AIName for $Owner)  vault: $Vault  AI folder: $AI  chat model: $Chat" 'Cyan'
if ($CfgFile) { Say "   config: $CfgFile" } else { Say '   config: none found, defaults used (copy config.example.json to config.json to change them)' 'Yellow' }

Say '== Vault (your notes are never overwritten)' 'Cyan'
Install-Tree $VaultSrc $Vault -KeepExisting
$dirs = Join-Path $VaultSrc '_dirs.txt'
if ((Test-Path -LiteralPath $dirs) -and -not $DryRun) { foreach ($d in (Get-Content -LiteralPath $dirs | Where-Object { $_.Trim() })) { New-Item -ItemType Directory -Force -Path (Join-Path $Vault ($d -replace '/', '\')) | Out-Null } }
if (-not (Test-Path -LiteralPath (Join-Path $Vault '.obsidian\plugins\smart-second-brain'))) {
    Say '   Obsidian chat panel: install "Smart Second Brain" from Obsidian > Settings > Community plugins > Browse (not bundled; see 00 Start Here).' 'Yellow'
}

Say '== Launcher, voice service, importers' 'Cyan'
foreach ($part in 'Launchers', 'Voice', 'Life-Importers') { Install-Tree (Join-Path $Src $part) (Join-Path $AI $part) }

if (-not $NoShortcuts) {
    $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) "$AIName.lnk"
    $wsx = "$env:WINDIR\System32\wscript.exe"; $la = "`"$(Join-Path $AI 'Launchers\Start AI.vbs')`""
    if ($DryRun) { Say "   would write the shortcut $lnk" }
    else {
        $sh = New-Object -ComObject WScript.Shell; $s = $sh.CreateShortcut($lnk)
        $s.TargetPath = $wsx; $s.Arguments = $la; $s.WorkingDirectory = (Join-Path $AI 'Launchers'); $s.IconLocation = "$env:WINDIR\System32\imageres.dll,109"
        $s.Description = "${AIName}: starts the local AI, Obsidian and VS Code (only when you click it)"; $s.Save()
        Say "   shortcut: $lnk"
    }
}

if ($RegisterWeeklyTask) {
    $reg = Join-Path $AI 'Life-Importers\weekly\Register-WeeklyTask.ps1'
    if ($DryRun) { Say "   would register the HariAI-Weekly task with $reg" }
    else { $o = & "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $reg 2>&1 | Select-Object -Last 1; Say "   task HariAI-Weekly: $o" }
} else { Say '   weekly note task not registered (add -RegisterWeeklyTask to turn it on)' }

$uv = Join-Path $AI 'Tools\uv\uv.exe'; $imp = Join-Path $AI 'Life-Importers'
if (-not $DryRun -and (Test-Path -LiteralPath $uv) -and -not (Test-Path -LiteralPath (Join-Path $imp '.venv\Scripts\python.exe'))) {
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $env:UV_CACHE_DIR = Join-Path $AI 'Cache\uv'
    $o = & $uv sync --directory $imp --python 3.12 2>&1 | ForEach-Object { "$_" }
    Say "   importers: uv sync exit $LASTEXITCODE $(($o | Select-Object -Last 1))"
    $ErrorActionPreference = $eap
}
Say $(if ($DryRun) { '   WHATIF: nothing was written.' } else { "   Done. Start $AIName from the desktop shortcut; it never starts on its own." }) 'Green'
