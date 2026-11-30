@echo off
rem Built by Hari - MIT License
rem AI Voice Studio: starts the app hidden on 127.0.0.1:7861 (if not already running) and opens the browser.
rem Log: <AI root>\Voice\voice_studio.log   Stop: "Stop Voice Studio.cmd"
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0Voice Studio.ps1"
