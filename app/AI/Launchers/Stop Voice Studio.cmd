@echo off
rem Built by Hari - MIT License
rem Stops the AI Voice Studio app (python running voice_studio.py).
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$p = Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*voice_studio.py*' }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; 'Voice Studio stopped.' } else { 'Voice Studio was not running.' }"
timeout /t 3 >nul
