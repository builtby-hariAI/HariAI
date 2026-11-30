' Built by Hari - MIT License
' Fully hidden wrapper used by the Desktop shortcut "AI Studio (ComfyUI)".
CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\AIStudio-ComfyUI.ps1""", 0, False
