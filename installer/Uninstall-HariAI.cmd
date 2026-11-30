@echo off
rem Built by Hari - MIT License
rem Removes the HariAI scheduled tasks and desktop shortcuts. Keeps notes, models and installed apps. Plan only:  Uninstall-HariAI.cmd -WhatIf
title Uninstalling HariAI
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-HariAI.ps1" %*
echo.
pause
