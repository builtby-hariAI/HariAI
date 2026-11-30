# Built by Hari - MIT License
# AI Studio (ComfyUI) one-click launcher.
# If ComfyUI already answers on 127.0.0.1 -> just open the browser.
# Otherwise start it hidden (log: <ComfyUI>\comfyui.log), wait for the port, then open the browser.
# Paths come from hariai-config.json (see HariAI-Config.ps1); default: <AI root>\ComfyUI on 127.0.0.1:8188.
$ErrorActionPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'HariAI-Config.ps1')
$cfg  = Get-HariAIConfig
$AI   = $cfg.AIRoot
$Root = $cfg.ComfyRoot
$Url  = $cfg.ComfyUrl
$Port = $(if ($Url -match ':(\d+)$') { $Matches[1] } else { '8188' })
$Open = $Url   # page opened in the browser

function Test-Up { try { Invoke-WebRequest "$Url/system_stats" -UseBasicParsing -TimeoutSec 2 | Out-Null; $true } catch { $false } }

if (-not (Test-Up)) {
    $env:HF_HOME = "$AI\Cache\huggingface"; $env:TORCH_HOME = "$AI\Cache\torch"
    $env:PIP_CACHE_DIR = "$AI\Cache\pip"; $env:UV_CACHE_DIR = "$AI\Cache\uv"
    $env:HF_HUB_DISABLE_TELEMETRY = '1'; $env:DO_NOT_TRACK = '1'; $env:GRADIO_ANALYTICS_ENABLED = 'False'
    $log = Join-Path $Root 'comfyui.log'
    $cmdArgs = "/c `"`"$Root\python_embeded\python.exe`" -s `"$Root\ComfyUI\main.py`" --listen 127.0.0.1 --port $Port --output-directory `"$AI\Outputs`" > `"$log`" 2>&1`""
    Start-Process -FilePath "$env:ComSpec" -ArgumentList $cmdArgs -WorkingDirectory $Root -WindowStyle Hidden
    for ($i = 0; $i -lt 120; $i++) { if (Test-Up) { break }; Start-Sleep 1 }
    if (-not (Test-Up)) {
        Add-Type -AssemblyName PresentationFramework
        [System.Windows.MessageBox]::Show("ComfyUI did not start within 120 s.`nSee $log", 'AI Studio (ComfyUI)') | Out-Null
        exit 1
    }
}
Start-Process $Open
