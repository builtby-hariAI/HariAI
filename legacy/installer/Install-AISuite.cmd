@echo off
rem Built by Hari - MIT License
rem Installs (or finishes) the local AI suite: Ollama, ComfyUI, Voice Studio. Shows the size and asks first.
rem Plan only:  Install-AISuite.cmd -WhatIf   Force a size:  -Tier mid   Reuse Ollama/ComfyUI already installed:  -UseExisting
title Installing the local AI suite
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-AISuite.ps1" %*
echo.
pause
