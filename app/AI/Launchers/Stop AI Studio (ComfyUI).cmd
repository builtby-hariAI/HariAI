@echo off
rem Built by Hari - MIT License
rem Stops the ComfyUI server started by AI Studio (ComfyUI).
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*\ComfyUI\*main.py*' }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host ('Stopped ComfyUI (PID ' + $_.ProcessId + ')') } } else { Write-Host 'ComfyUI is not running.' }"
timeout /t 3 >nul
