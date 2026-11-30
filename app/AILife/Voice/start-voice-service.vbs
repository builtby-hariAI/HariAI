' Built by Hari - MIT License
' Starts the HariAI voice service hidden (no console window). Double-click safe: no-op if it already runs.
Dim fso, sh, dir
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\start-voice-service.ps1""", 0, False
