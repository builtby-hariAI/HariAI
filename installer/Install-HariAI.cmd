@echo off
rem Built by Hari - MIT License
rem Installs the HariAI vault, launcher, voice service and life importers (no downloads). Plan only:  Install-HariAI.cmd -WhatIf
title Installing HariAI
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-HariAI.ps1" %*
echo.
pause
