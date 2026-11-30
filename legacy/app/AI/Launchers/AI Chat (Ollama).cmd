@echo off
rem Built by Hari - MIT License
rem One-click: starts the Ollama server (127.0.0.1:11434) and opens the Ollama chat window.
rem Models: <AI root>\Ollama\Models (the folder above this Launchers folder), unless OLLAMA_MODELS is already set.
rem Ollama: a portable copy in <AI root>\Ollama\Program wins, else the normal per-user install.
set "OLLAMA_HOST=127.0.0.1:11434"
if not defined OLLAMA_MODELS set "OLLAMA_MODELS=%~dp0..\Ollama\Models"
if exist "%~dp0..\Ollama\Program\ollama app.exe" (
  start "" "%~dp0..\Ollama\Program\ollama app.exe"
) else (
  start "" "%LOCALAPPDATA%\Programs\Ollama\ollama app.exe"
)
