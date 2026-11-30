@echo off
rem Built by Hari - MIT License
rem AI Studio (ComfyUI): one click. Opens the browser if already running, otherwise starts ComfyUI
rem hidden on 127.0.0.1:8188 (log: AI\ComfyUI\comfyui.log) and opens the browser when ready.
rem Stop it with "Stop AI Studio (ComfyUI).cmd".
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0AIStudio-ComfyUI.ps1"
