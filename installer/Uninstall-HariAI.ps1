# Built by Hari - MIT License

<#
.SYNOPSIS
    Removes what HariAI registered on this PC: its scheduled tasks and its desktop shortcuts. Your notes (the vault),
    the models, Ollama, ComfyUI and Voice Studio are NOT touched; delete those folders yourself if you want them gone.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File Uninstall-HariAI.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param([string]$ConfigPath = '')
$ErrorActionPreference = 'Continue'
$DryRun = [bool]$WhatIfPreference; $WhatIfPreference = $false
$Pkg  = $(if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path })
$Repo = Split-Path -Parent $Pkg
$CfgFile = @($ConfigPath, (Join-Path $Pkg 'config.json'), (Join-Path $Repo 'config.json')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
$Cfg = $null; if ($CfgFile) { try { $Cfg = Get-Content -LiteralPath $CfgFile -Raw | ConvertFrom-Json } catch { } }
$AIName = ("$($Cfg.aiName)" -replace "[^\p{L}\p{N} \-]", '').Trim(); if (-not $AIName) { $AIName = 'HariAI' }

# Current task names, then the legacy names from older builds (kept here only so old installs are cleaned up too).
$Tasks = @(
    'HariAI-Weekly', 'HariAI-Memory', 'HariAI-Phone',
    # legacy names (pre-0.1.0 builds):
    'HarisGift-Weekly', 'HarisGift-Memory', 'HarisGift-Phone'
)
foreach ($n in $Tasks) {
    $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
    if (-not $t) { continue }
    if ($DryRun) { Write-Host "would remove the scheduled task $n"; continue }
    Stop-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $n -Confirm:$false
    Write-Host "removed the scheduled task $n"
}

# Desktop shortcuts made by Install-AISuite.ps1 / Install-HariAI.ps1 (only if they still point at the HariAI launchers).
$desk = [Environment]::GetFolderPath('Desktop'); $sh = New-Object -ComObject WScript.Shell
foreach ($name in @("$AIName.lnk", 'AI Chat (Ollama).lnk', 'AI Studio (ComfyUI).lnk', 'AI Voice Studio.lnk')) {
    $p = Join-Path $desk $name
    if (-not (Test-Path -LiteralPath $p)) { continue }
    $s = $sh.CreateShortcut($p)
    if ("$($s.Arguments) $($s.WorkingDirectory) $($s.TargetPath)" -notmatch '\\Launchers|ollama app\.exe') { continue }
    if ($DryRun) { Write-Host "would move the shortcut $p to the Recycle Bin"; continue }
    Add-Type -AssemblyName Microsoft.VisualBasic
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
    Write-Host "moved the shortcut $p to the Recycle Bin"
}
Write-Host 'Kept: your vault, models, Ollama, ComfyUI, Voice Studio and the user environment variables.'
