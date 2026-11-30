# Built by Hari - MIT License
# Starts the HariAI voice service (voice_service.py) hidden: venv pythonw.exe, no window.
# No-op if it already listens on 127.0.0.1:48779 (the service itself is single-instance too).
# Usually the PC Manager helper starts it (POST /api/voice/start); this is for manual use / start-voice-service.vbs.
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$pyw = Join-Path $dir '.venv\Scripts\pythonw.exe'
$svc = Join-Path $dir 'voice_service.py'
$c = New-Object System.Net.Sockets.TcpClient
try { $ar = $c.BeginConnect('127.0.0.1', 48779, $null, $null); if ($ar.AsyncWaitHandle.WaitOne(300) -and $c.Connected) { exit 0 } } catch { } finally { $c.Close() }
if (-not (Test-Path -LiteralPath $pyw) -or -not (Test-Path -LiteralPath $svc)) { exit 1 }
Start-Process -FilePath $pyw -ArgumentList @(('"' + $svc + '"')) -WorkingDirectory $dir -WindowStyle Hidden
