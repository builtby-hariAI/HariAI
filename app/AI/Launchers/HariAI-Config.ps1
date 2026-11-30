# Built by Hari - MIT License
# HariAI-Config.ps1 - shared by the launchers (dot-source it). Reads the resolved settings that Install-AISuite.ps1
# writes next to the launchers (hariai-config.json). Every value falls back to the default layout:
#   AI root = the parent of this Launchers folder, Ollama = http://127.0.0.1:11434, ComfyUI = <AI root>\ComfyUI on :8188.
# Nothing here starts anything; it only answers "where is what".
function Get-HariAIConfig {
    $aiRoot = Split-Path -Parent $PSScriptRoot
    $c = $null
    $f = Join-Path $PSScriptRoot 'hariai-config.json'
    if (Test-Path -LiteralPath $f) { try { $c = Get-Content -LiteralPath $f -Raw | ConvertFrom-Json } catch { $c = $null } }
    function Pick($v, $d) { if ("$v".Trim()) { "$v".Trim() } else { $d } }
    # local only: a URL that is not 127.0.0.1 / localhost is ignored and the default is used
    function LocalUrl($v, $d) { $u = (Pick $v $d).TrimEnd('/'); if ($u -match '^http://(127\.0\.0\.1|localhost)(:\d+)?$') { $u } else { $d } }
    $root = Pick $c.aiRoot $aiRoot
    [pscustomobject]@{
        AIRoot       = $root
        OllamaUrl    = LocalUrl $c.ollama.url 'http://127.0.0.1:11434'
        OllamaExe    = Pick $c.ollama.exe ''
        OllamaModels = Pick $c.ollama.modelsDir (Pick ([Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')) (Join-Path $root 'Ollama\Models'))
        ComfyRoot    = Pick $c.comfyui.path (Join-Path $root 'ComfyUI')
        ComfyUrl     = LocalUrl $c.comfyui.url 'http://127.0.0.1:8188'
        VoiceDir     = Pick $c.voice.dir (Join-Path $root 'Voice')
        ChatModel    = Pick $c.models.chat ''
    }
}
