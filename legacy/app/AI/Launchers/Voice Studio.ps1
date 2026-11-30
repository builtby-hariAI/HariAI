# Built by Hari - MIT License
# AI Voice Studio - one-click start. Opens http://127.0.0.1:7861, starting the app hidden if needed.
# Paths come from hariai-config.json (see HariAI-Config.ps1); default: <AI root>\Voice.
$ErrorActionPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'HariAI-Config.ps1')
$cfg   = Get-HariAIConfig
$AI    = $cfg.AIRoot
$Voice = $cfg.VoiceDir
$Url   = 'http://127.0.0.1:7861'
$Log   = "$Voice\voice_studio.log"

function Test-Up { try { (Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false } }

if (-not (Test-Up)) {
    $env:HF_HOME = "$AI\Cache\huggingface"; $env:TORCH_HOME = "$AI\Cache\torch"
    $env:UV_CACHE_DIR = "$AI\Cache\uv"; $env:PIP_CACHE_DIR = "$AI\Cache\pip"
    $env:HF_HUB_DISABLE_TELEMETRY = '1'; $env:DO_NOT_TRACK = '1'
    $env:GRADIO_ANALYTICS_ENABLED = 'False'; $env:WANDB_MODE = 'disabled'
    $env:PYTHONUNBUFFERED = '1'; $env:PYTHONIOENCODING = 'utf-8'
    $env:VIRTUAL_ENV = "$Voice\.venv"; $env:PATH = "$Voice\.venv\Scripts;$env:PATH"
    $cmd = "`"$Voice\.venv\Scripts\python.exe`" `"$Voice\voice_studio.py`" > `"$Log`" 2>&1"
    Start-Process -FilePath $env:ComSpec -ArgumentList '/c', "`"$cmd`"" -WorkingDirectory $Voice -WindowStyle Hidden
    $deadline = (Get-Date).AddSeconds(120)
    while (-not (Test-Up) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
    if (-not (Test-Up)) { Start-Process notepad.exe $Log; exit 1 }
}
Start-Process $Url
