' Built by Hari - MIT License
' {{AI_NAME}}: one click, fully hidden. Starts local Ollama, opens Obsidian + VS Code on the vault, warms the model.
' Optional switches are passed through to the script: /nocode  /ollamaonly  /nowarm
Dim sh, a, extra, i
Set sh = CreateObject("WScript.Shell")
Dim here : here = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
extra = ""
For i = 0 To WScript.Arguments.Count - 1
  a = LCase(WScript.Arguments(i))
  If a = "/nocode" Then extra = extra & " -NoCode"
  If a = "/ollamaonly" Then extra = extra & " -OllamaOnly"
  If a = "/nowarm" Then extra = extra & " -NoWarm"
Next
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "Start AI.ps1""" & extra, 0, False
