<#
.SYNOPSIS
    Installs the local AI suite: Ollama (AI Chat), ComfyUI (AI Studio: pictures, video, songs) and Voice Studio
    (text to speech, voice clone, speech to text). Part of HariAI. Run it on its own, or let the PC Manager installer
    call it (HariAI as a PC Manager add-on).

.DESCRIPTION
    The models are too big for the USB stick, so this downloads them during setup, from the same no-login
    sources used on the reference PC:
      Ollama            ollama.com (OllamaSetup.exe) and the Ollama registry (huihui_ai models: COMMUNITY builds, see the note below)
      ComfyUI           github.com/comfyanonymous/ComfyUI release v0.46.0 (portable, NVIDIA)
      Image/video/song  huggingface.co: RunDiffusion, OnomaAIResearch, Comfy-Org repackaged files (.safetensors only)
      Voice             github.com/astral-sh/uv, python-build-standalone (via uv), pypi.org + download.pytorch.org,
                        github.com/thewh1teagle/kokoro-onnx, huggingface.co mobiuslabsgmbh / SWivid / charactr
    It checks the GPU and free space first and picks a size tier that fits the graphics memory:
      full  NVIDIA, 12 GB VRAM or more   the current set (Qwen3 8B, Qwen2.5-VL 7B, SDXL x2, FLUX schnell, Wan 2.2 video, ACE-Step songs)
      mid   NVIDIA, 8 to 11 GB          Qwen3 4B, Qwen2.5-VL 3B, SDXL x2, ACE-Step (no FLUX, no video)
      small NVIDIA, 4 to 7 GB           Qwen3 4B, Qwen2.5-VL 3B, Juggernaut XL only
      cpu   no NVIDIA GPU               Ollama with small models only (ComfyUI portable and Voice Studio need NVIDIA)
    If the drive is too small for the tier, it steps down. It shows the size estimate and asks before downloading.
    Downloads resume (curl -C -) and are checked against the expected size. Re-running skips what is already there.
    Everything goes to %USERPROFILE%\Developer\AI (config.json "aiRoot" changes it). Every local server binds to 127.0.0.1 only.

    Settings come from config.json (repo root, or next to this script; see config.example.json): owner and AI name,
    Ollama URL, model names per slot (empty = the tier default below), ComfyUI path/URL, voice folder, "useExisting".

    -UseExisting (or "useExisting": true): reuse an Ollama and a ComfyUI that are already installed (config paths, the
    "existingRoots" folders such as G:\AI, PATH, the usual install folders). Nothing is downloaded for parts that are
    found: no Ollama installer, no model pulls (missing models are listed with the pull command), no ComfyUI archive or
    image/video/song models. A running Ollama is never stopped, the existing extra_model_paths.yaml is never replaced,
    and user environment variables that are already set are left alone. Voice Studio still installs unless -SkipVoice.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File Install-AISuite.ps1 -WhatIf      # plan + size estimate only
    powershell -ExecutionPolicy Bypass -File Install-AISuite.ps1 -Tier mid -Yes
    powershell -ExecutionPolicy Bypass -File Install-AISuite.ps1 -UseExisting -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet('auto', 'full', 'mid', 'small', 'cpu')][string]$Tier = 'auto',
    [switch]$Yes,               # do not ask before downloading
    [switch]$SkipComfyUI,
    [switch]$SkipVoice,
    [switch]$SkipOllama,
    [switch]$NoShortcuts,
    [switch]$AssumeFresh,       # with -WhatIf: estimate as if nothing were installed yet
    [switch]$UseExisting,       # reuse an Ollama / ComfyUI that is already installed (also: config.json "useExisting": true)
    [string]$ConfigPath = ''    # default: config.json next to this script, then in the repo root
)
$ErrorActionPreference = 'Stop'
$DryRun = [bool]$WhatIfPreference
$WhatIfPreference = $false          # all writes below are gated on $DryRun by hand
$Pkg  = $(if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path })
$Repo = Split-Path -Parent $Pkg
# payload\AI when bundled inside the PC Manager package, app\AI when run from the HariAI repo
$Src  = @((Join-Path $Pkg 'payload\AI'), (Join-Path $Repo 'app\AI')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $Src) { throw "AI payload not found (looked for $Pkg\payload\AI and $Repo\app\AI)" }
$UserHome = [Environment]::GetFolderPath('UserProfile')

# ------------------------------------------------------------------ config.json (all optional; see config.example.json)
$CfgFile = @($ConfigPath, (Join-Path $Pkg 'config.json'), (Join-Path $Repo 'config.json')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
$Cfg = $null
if ($CfgFile) { try { $Cfg = Get-Content -LiteralPath $CfgFile -Raw | ConvertFrom-Json } catch { throw "config.json could not be read ($CfgFile): $($_.Exception.Message)" } }
function Get-CfgValue([string]$path, $default = '') {
    $o = $Cfg; foreach ($k in $path -split '\.') { if ($null -eq $o) { break }; $o = $o.$k }
    if ($null -eq $o -or "$o".Trim() -eq '') { return $default }; return $o
}
function Test-LocalUrl([string]$u) { return $u -match '^http://(127\.0\.0\.1|localhost)(:\d+)?/?$' }
$OllamaUrl = "$(Get-CfgValue 'ollama.url' 'http://127.0.0.1:11434')".TrimEnd('/')
if (-not (Test-LocalUrl $OllamaUrl)) { throw "config ollama.url must be http://127.0.0.1:<port> (local only), not $OllamaUrl" }
$OllamaHostPort = $OllamaUrl -replace '^http://', '' -replace '^localhost', '127.0.0.1'
if ($OllamaHostPort -notmatch ':\d+$') { $OllamaHostPort += ':11434' }
$ComfyUrl = "$(Get-CfgValue 'comfyui.url' 'http://127.0.0.1:8188')".TrimEnd('/')
if (-not (Test-LocalUrl $ComfyUrl)) { throw "config comfyui.url must be http://127.0.0.1:<port> (local only), not $ComfyUrl" }
if (-not $UseExisting -and "$(Get-CfgValue 'useExisting' $false)" -match '^(?i:true|1|yes)$') { $UseExisting = [switch]$true }

$AI   = "$(Get-CfgValue 'aiRoot' (Join-Path $UserHome 'Developer\AI'))".TrimEnd('\')
$DL   = Join-Path $AI 'Cache\downloads'
$Bak  = Join-Path $AI ("Backups\install-" + (Get-Date -Format 'yyyyMMdd_HHmmss'))
$Log  = Join-Path $AI ("install-ai-" + (Get-Date -Format 'yyyyMMdd_HHmmss') + '.log')
$GB   = 1GB

function Say([string]$m, [string]$c = 'Gray') { Write-Host $m -ForegroundColor $c; if (-not $DryRun -and (Test-Path $AI)) { try { Add-Content -LiteralPath $Log -Value ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) } catch { } } }
function Step([string]$m) { Write-Host ''; Say "== $m" 'Cyan' }

# ------------------------------------------------------------------ catalogue (sizes measured from the sources)
# TODO (integrity): the ComfyUI .7z and the uv .zip are checked by size only. Pin them with a 'sha256 = ...' field (checked below with
#   Get-FileHash) once the official release hashes are copied from the publisher's own release pages: the ComfyUI v0.46.0 release on
#   github.com/comfyanonymous/ComfyUI and the uv 0.13.10 release on github.com/astral-sh/uv (uv publishes a .sha256 file per archive).
#   No official hash file exists in this package, so none is pinned here on purpose (a hash that was not read from the publisher would prove nothing).
$HF = 'https://huggingface.co'
$Files = @(
    @{ c = 'comfy'; t = 'full,mid,small'; n = 'ComfyUI portable v0.46.0 (NVIDIA)'; b = 2085169944; u = 'https://github.com/comfyanonymous/ComfyUI/releases/download/v0.46.0/ComfyUI_windows_portable_nvidia.7z'; d = 'Cache\downloads\comfyui\ComfyUI_windows_portable_nvidia.7z' }
    @{ c = 'comfy'; t = 'full,mid,small'; n = 'Upscaler RealESRGAN x4'; b = 66857836; u = "$HF/Comfy-Org/Real-ESRGAN_repackaged/resolve/main/RealESRGAN_x4plus.safetensors"; d = 'Models\upscale_models\upscale-4x-RealESRGAN_x4plus.safetensors' }
    @{ c = 'comfy'; t = 'full,mid,small'; n = 'Photo model (Juggernaut XL v9)'; b = 7105348188; u = "$HF/RunDiffusion/Juggernaut-XL-v9/resolve/main/Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors"; d = 'Models\checkpoints\photo-juggernautXL.safetensors' }
    @{ c = 'comfy'; t = 'full,mid'; n = 'Anime model (Illustrious XL v0.1)'; b = 6938040760; u = "$HF/OnomaAIResearch/Illustrious-xl-early-release-v0/resolve/main/Illustrious-XL-v0.1.safetensors"; d = 'Models\checkpoints\anime-illustriousXL.safetensors' }
    @{ c = 'comfy'; t = 'full,mid'; n = 'Song model (ACE-Step v1 3.5B)'; b = 7699743341; u = "$HF/Comfy-Org/ACE-Step_ComfyUI_repackaged/resolve/main/all_in_one/ace_step_v1_3.5b.safetensors"; d = 'Models\checkpoints\ace_step_v1_3.5b.safetensors' }
    @{ c = 'comfy'; t = 'full'; n = 'Best quality + text (FLUX.1 schnell fp8)'; b = 17236328572; u = "$HF/Comfy-Org/flux1-schnell/resolve/main/flux1-schnell-fp8.safetensors"; d = 'Models\checkpoints\best-flux1-schnell-fp8.safetensors' }
    @{ c = 'comfy'; t = 'full'; n = 'Video model (Wan 2.2 TI2V 5B)'; b = 9999658848; u = "$HF/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors"; d = 'Models\diffusion_models\wan2.2_ti2v_5B_fp16.safetensors' }
    @{ c = 'comfy'; t = 'full'; n = 'Video text encoder (UMT5 XXL fp8)'; b = 6735906897; u = "$HF/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors"; d = 'Models\text_encoders\umt5_xxl_fp8_e4m3fn_scaled.safetensors' }
    @{ c = 'comfy'; t = 'full'; n = 'Video VAE (Wan 2.2)'; b = 1409400960; u = "$HF/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan2.2_vae.safetensors"; d = 'Models\vae\wan2.2_vae.safetensors' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'uv 0.13.10 (Python manager)'; b = 15641577; u = 'https://github.com/astral-sh/uv/releases/download/0.13.10/uv-x86_64-pc-windows-msvc.zip'; d = 'Cache\downloads\uv-0.13.10.zip' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'Kokoro TTS model'; b = 325505369; u = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.onnx'; d = 'Voice\Kokoro\kokoro-v1.0.onnx' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'Kokoro voices'; b = 28214398; u = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.0.bin'; d = 'Voice\Kokoro\voices-v1.0.bin' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'Whisper large-v3-turbo (CT2)'; b = 1617884929; u = "$HF/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main/model.bin"; d = 'Voice\Whisper\faster-whisper-large-v3-turbo\model.bin' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'Whisper config'; b = 0; u = "$HF/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main/config.json"; d = 'Voice\Whisper\faster-whisper-large-v3-turbo\config.json' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'Whisper preprocessor'; b = 0; u = "$HF/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main/preprocessor_config.json"; d = 'Voice\Whisper\faster-whisper-large-v3-turbo\preprocessor_config.json' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'Whisper tokenizer'; b = 0; u = "$HF/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main/tokenizer.json"; d = 'Voice\Whisper\faster-whisper-large-v3-turbo\tokenizer.json' }
    @{ c = 'voice'; t = 'full,mid,small'; n = 'Whisper vocabulary'; b = 0; u = "$HF/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/main/vocabulary.json"; d = 'Voice\Whisper\faster-whisper-large-v3-turbo\vocabulary.json' }
    @{ c = 'ollama'; t = 'full,mid,small,cpu'; n = 'Ollama installer'; b = 1953497088; u = 'https://ollama.com/download/OllamaSetup.exe'; d = 'Cache\downloads\OllamaSetup.exe'; nosize = $true }
)
# Ollama models (sizes from the Ollama registry).
# NOTE: these are COMMUNITY builds from the 'huihui_ai' namespace ('abliterated' = the safety filters were removed by a third party),
# not the original Qwen or DeepSeek releases. To use the standard library models instead, change the 'm' values (for example qwen3:8b).
# 's' = the config.json "models" slot: a name set there replaces the tier default for that slot (size estimate kept).
$OModels = @(
    @{ s = 'chat'; m = 'huihui_ai/qwen3-abliterated:8b'; t = 'full'; b = 4.68GB; n = 'Smart chat (Qwen3 8B)' }
    @{ s = 'vision'; m = 'huihui_ai/qwen2.5-vl-abliterated:7b'; t = 'full'; b = 5.56GB; n = 'Vision (Qwen2.5-VL 7B)' }
    @{ s = 'chat'; m = 'huihui_ai/qwen3-abliterated:4b'; t = 'mid,small'; b = 2.33GB; n = 'Smart chat (Qwen3 4B)' }
    @{ s = 'vision'; m = 'huihui_ai/qwen2.5-vl-abliterated:3b'; t = 'mid,small'; b = 2.98GB; n = 'Vision (Qwen2.5-VL 3B)' }
    @{ s = 'fast'; m = 'huihui_ai/qwen3-abliterated:1.7b'; t = 'full,mid,small,cpu'; b = 1.03GB; n = 'Fast chat (Qwen3 1.7B)' }
    @{ s = 'tiny'; m = 'huihui_ai/qwen3-abliterated:0.6b'; t = 'full,mid,small,cpu'; b = 0.37GB; n = 'Tiny chat (Qwen3 0.6B)' }
    @{ s = 'code'; m = 'huihui_ai/qwen2.5-coder-abliterate:1.5b'; t = 'full,mid,cpu'; b = 1.04GB; n = 'Code helper (Qwen2.5-Coder 1.5B)' }
    @{ s = 'reasoning'; m = 'huihui_ai/deepseek-r1-abliterated:1.5b'; t = 'full,mid'; b = 1.04GB; n = 'Step-by-step reasoning (DeepSeek-R1 1.5B)' }
    @{ s = 'embed'; m = 'nomic-embed-text:latest'; t = 'full,mid,small,cpu'; b = 0.27GB; n = 'Notes search (nomic-embed-text, for the second brain)' }
)
foreach ($om in $OModels) {
    $ov = "$(Get-CfgValue "models.$($om.s)" '')".Trim()
    if ($ov) {
        if ($ov -notmatch '^[A-Za-z0-9._:/-]{1,100}$') { throw "config models.$($om.s) is not a valid Ollama model name: $ov" }
        if ($ov -ne $om.m) { $om.n = "$($om.n) -> config: $ov"; $om.m = $ov }
    }
}
$Workflows = @{ full = '1 *', '2 *', '3 *', '4 *', '5 *', '6 *'; mid = '1 *', '2 *', '6 *'; small = '1 *'; cpu = @() }
$Extra = @{ comfy = 4.7GB; voice = 9.0GB; voiceDl = 4.5GB; f5 = 1.41GB }   # unpacked ComfyUI, voice venv on disk / its download, F5-TTS + vocoder

# ------------------------------------------------------------------ 1. GPU, disk, tier
Step 'Local AI suite: checking the PC'
$gpuName = $null; $vram = 0
$smi = Join-Path $env:WINDIR 'System32\nvidia-smi.exe'
if (Test-Path $smi) {
    try { $q = (& $smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1) -split ','; $gpuName = $q[0].Trim(); $vram = [math]::Round([double]$q[1] / 1024) } catch { }
}
if (-not $gpuName) { $g = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch 'Basic|Virtual|Remote' })[0]; if ($g) { $gpuName = $g.Name } }
$auto = $(if ($gpuName -match 'NVIDIA' -and $vram -ge 12) { 'full' } elseif ($gpuName -match 'NVIDIA' -and $vram -ge 8) { 'mid' } elseif ($gpuName -match 'NVIDIA' -and $vram -ge 4) { 'small' } else { 'cpu' })
$want = $(if ($Tier -eq 'auto') { $auto } else { $Tier })
$drive = (Split-Path -Qualifier $AI)
$free = (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$drive'").FreeSpace
Say ("   GPU: {0}{1}   free on {2} {3:N0} GB   suggested tier: {4}" -f $gpuName, $(if ($vram) { ", $vram GB VRAM" } else { '' }), $drive, ($free / $GB), $auto)

# ------------------------------------------------------------------ existing installs (-UseExisting / "useExisting")
$Roots = @(@(Get-CfgValue 'existingRoots' @()) | ForEach-Object { "$_".TrimEnd('\') } | Where-Object { $_ })
function Find-First([string[]]$cands) { foreach ($c in $cands) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }; return $null }
$ExOllamaExe = Find-First (@("$(Get-CfgValue 'ollama.exe' '')") + @($Roots | ForEach-Object { "$_\Ollama\ollama.exe"; "$_\Ollama\Program\ollama.exe" }) + @((Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'), (Join-Path $AI 'Ollama\Program\ollama.exe')))
if (-not $ExOllamaExe) { $gc = Get-Command ollama.exe -ErrorAction SilentlyContinue; if ($gc) { $ExOllamaExe = $gc[0].Source } }
$ExModels = Find-First (@("$(Get-CfgValue 'ollama.modelsDir' '')", [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')) + @($Roots | ForEach-Object { "$_\Ollama\Models" }) + @((Join-Path $AI 'Ollama\Models'), (Join-Path $UserHome '.ollama\models')))
$ExComfy = $null
foreach ($c in (@("$(Get-CfgValue 'comfyui.path' '')") + @($Roots | ForEach-Object { "$_\ComfyUI"; "$_\ComfyUI_windows_portable" }) + @(Join-Path $AI 'ComfyUI'))) {
    if ($c -and (Test-Path -LiteralPath (Join-Path $c 'ComfyUI\main.py'))) { $ExComfy = $c; break }
}
$ModelsDir = $(if ($UseExisting -and $ExModels) { $ExModels } else { Join-Path $AI 'Ollama\Models' })
if ($UseExisting) {
    Say ("   use existing: Ollama {0}   models {1}   ComfyUI {2}" -f $(if ($ExOllamaExe) { $ExOllamaExe } else { 'not found' }), $(if ($ExModels) { $ExModels } else { 'not found' }), $(if ($ExComfy) { $ExComfy } else { 'not found' })) 'Cyan'
    if (-not $ExOllamaExe) { Say '   no existing Ollama found: it will be downloaded and installed as usual (set "ollama.exe" in config.json to point at yours)' 'Yellow' }
    if (-not $ExComfy -and -not $SkipComfyUI) { Say '   no existing ComfyUI found: it will be downloaded as usual (set "comfyui.path" in config.json to point at yours)' 'Yellow' }
}
function Test-ModelPresent([string]$name, [string]$dir) {
    $nm, $tg = $name -split ':', 2; if (-not $tg) { $tg = 'latest' }
    if ($nm -notmatch '/') { $nm = "library/$nm" }
    return (Test-Path -LiteralPath (Join-Path $dir ("manifests\registry.ollama.ai\" + ($nm -replace '/', '\') + "\$tg")))
}
$script:MissingExisting = @()   # -UseExisting: configured models that are not in the existing store (listed, never pulled)

function Have([hashtable]$f) { $p = Join-Path $AI $f.d; (Test-Path -LiteralPath $p) -and ($f.b -le 0 -or $f.nosize -or (Get-Item -LiteralPath $p).Length -eq $f.b) }
function Plan-For([string]$t) {
    $p = [ordered]@{ tier = $t; files = @(); models = @(); dl = 0.0; disk = 0.0 }
    foreach ($f in $Files) {
        if (($f.t -split ',') -notcontains $t) { continue }
        if (($f.c -eq 'comfy' -and $SkipComfyUI) -or ($f.c -eq 'voice' -and $SkipVoice) -or ($f.c -eq 'ollama' -and $SkipOllama)) { continue }
        if (-not $AssumeFresh -and $f.c -eq 'ollama' -and ($ExOllamaExe -or (Test-Path (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe')))) { continue }
        if ($UseExisting -and $f.c -eq 'comfy' -and $ExComfy) { continue }   # reuse the existing ComfyUI and its models
        if (-not $AssumeFresh -and (Have $f)) { continue }
        if (-not $AssumeFresh -and $f.n -like 'uv *' -and (Test-Path (Join-Path $AI 'Tools\uv\uv.exe'))) { continue }
        $p.files += $f; $p.dl += [double]$f.b; $p.disk += [double]$f.b
    }
    $p.missing = @()
    if (-not $SkipOllama) { foreach ($m in $OModels) { if (($m.t -split ',') -contains $t) {
        if (-not $AssumeFresh -and (Test-ModelPresent $m.m $ModelsDir)) { continue }
        if ($UseExisting -and $ExOllamaExe) { $p.missing += $m; continue }   # never pulled in -UseExisting mode
        $p.models += $m; $p.dl += $m.b; $p.disk += $m.b } } }
    if ($t -ne 'cpu' -and -not $SkipComfyUI -and -not ($UseExisting -and $ExComfy) -and ($AssumeFresh -or -not (Test-Path (Join-Path $AI 'ComfyUI\run_nvidia_gpu.bat')))) { $p.disk += $Extra.comfy }
    if ($t -ne 'cpu' -and -not $SkipVoice -and ($AssumeFresh -or -not (Test-Path (Join-Path $AI 'Voice\.venv\Scripts\python.exe')))) { $p.dl += $Extra.voiceDl + $Extra.f5; $p.disk += $Extra.voice + $Extra.f5 }
    return $p
}
$order = 'full', 'mid', 'small', 'cpu'
$plan = $null
foreach ($t in $order[([array]::IndexOf($order, $want))..3]) {
    $p = Plan-For $t
    if ($p.disk + 15GB -le $free) { $plan = $p; break }
    Say ("   tier {0} needs about {1:N0} GB (+15 GB spare) but {2} has {3:N0} GB free: trying a smaller set" -f $t, ($p.disk / $GB), $drive, ($free / $GB)) 'Yellow'
}
if (-not $plan) { Say "   Not enough free space for even the smallest AI set. Skipping the AI suite; free up space and run Install-AISuite.cmd later." 'Red'; return }
$T = $plan.tier

# ------------------------------------------------------------------ 2. estimate + confirm
Step "Plan (tier: $T)"
Say ('   {0,-48} {1,10}' -f 'What', 'Download')
foreach ($f in $plan.files) { if ($f.b -gt 1MB) { Say ('   {0,-48} {1,8:N1} GB' -f $f.n, ($f.b / $GB)) } }
foreach ($m in $plan.models) { Say ('   {0,-48} {1,8:N1} GB' -f ("Ollama: " + $m.n), ($m.b / $GB)) }
if ($plan.models.Count -gt 0) { Say '   Note: the chat models are community builds (huihui_ai, "abliterated": safety filters removed by a third party), not the original releases.' 'Yellow' }
if ($T -ne 'cpu' -and -not $SkipVoice -and ($AssumeFresh -or -not (Test-Path (Join-Path $AI 'Voice\.venv\Scripts\python.exe')))) { Say ('   {0,-48} {1,8:N1} GB' -f 'Voice Studio Python + packages + F5-TTS', (($Extra.voiceDl + $Extra.f5) / $GB)) }
if ($T -eq 'cpu') { Say '   (no NVIDIA GPU: ComfyUI and Voice Studio are skipped; AI Chat runs on the processor)' 'Yellow' }
if ($plan.missing.Count) {
    Say '   -UseExisting: these models are not in the existing Ollama store and are NOT downloaded. Pull them yourself if you want them' 'Yellow'
    Say '   (or set other names in config.json "models"):' 'Yellow'
    foreach ($m in $plan.missing) { Say ("      ollama pull {0}    # {1}, ~{2:N1} GB" -f $m.m, $m.n, ($m.b / $GB)) 'Yellow' }
}
Say ('   TOTAL download about {0:N0} GB, disk space used about {1:N0} GB (free now {2:N0} GB)' -f ($plan.dl / $GB), ($plan.disk / $GB), ($free / $GB)) 'White'
$mbps = 100; Say ('   At 100 Mbit/s that is roughly {0:N0} minutes; at 500 Mbit/s about {1:N0}.' -f (($plan.dl * 8 / 1e6) / $mbps / 60), (($plan.dl * 8 / 1e6) / 500 / 60))
if ($DryRun) { Say '   WHATIF: nothing downloaded or installed.' 'DarkYellow'; return }
if (-not $Yes) {
    $r = Read-Host '   Download and install the AI suite now? [Y/n]'
    if ($r -match '^(n|no)$') { Say '   Skipped. Run Install-AISuite.cmd later to add it.' 'Yellow'; return }
}

# ------------------------------------------------------------------ 3. folders, env vars
Step 'Folders and settings'
foreach ($d in 'Tools\uv', 'Tools\Python', 'Cache\uv', 'Cache\pip', 'Cache\huggingface', 'Cache\torch', 'Cache\downloads\comfyui', 'Models\checkpoints', 'Models\diffusion_models', 'Models\text_encoders', 'Models\vae', 'Models\clip_vision', 'Models\loras', 'Models\upscale_models', 'Voice\Kokoro', 'Voice\Whisper', 'Outputs\Images', 'Outputs\Videos', 'Outputs\Audio', 'Launchers', 'Ollama\Models') {
    if ($d -eq 'Ollama\Models' -and $ModelsDir -ne (Join-Path $AI 'Ollama\Models')) { continue }   # existing model store elsewhere
    New-Item -ItemType Directory -Force -Path (Join-Path $AI $d) | Out-Null
}
$envs = [ordered]@{ UV_INSTALL_DIR = "$AI\Tools\uv"; UV_PYTHON_INSTALL_DIR = "$AI\Tools\Python"; UV_CACHE_DIR = "$AI\Cache\uv"; PIP_CACHE_DIR = "$AI\Cache\pip"
    HF_HOME = "$AI\Cache\huggingface"; TORCH_HOME = "$AI\Cache\torch"; HF_HUB_DISABLE_TELEMETRY = '1'; DO_NOT_TRACK = '1'; GRADIO_ANALYTICS_ENABLED = 'False'; OLLAMA_MODELS = $ModelsDir }
$old = [ordered]@{}; foreach ($k in $envs.Keys) { $old[$k] = [Environment]::GetEnvironmentVariable($k, 'User') }
New-Item -ItemType Directory -Force -Path $Bak | Out-Null
$old | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Bak 'user-env-before.json') -Encoding UTF8
foreach ($k in $envs.Keys) {
    if ($UseExisting -and $old[$k]) { Set-Item -Path "env:$k" -Value $old[$k]; continue }   # -UseExisting: never replace a value that is already set
    if ($old[$k] -ne $envs[$k]) { [Environment]::SetEnvironmentVariable($k, $envs[$k], 'User') }; Set-Item -Path "env:$k" -Value $envs[$k]
}
Say "   user environment variables set (old values saved in $Bak\user-env-before.json)$(if ($UseExisting) { '; values that were already set were kept' })"

# ------------------------------------------------------------------ 4. downloads (resumable, with progress)
Step 'Downloads'
$curl = Join-Path $env:WINDIR 'System32\curl.exe'
$total = [double]($plan.files | Measure-Object -Property b -Sum).Sum; $done = 0.0; $i = 0; $failed = @()
foreach ($f in $plan.files) {
    $i++
    $dest = Join-Path $AI $f.d; $part = "$dest.part"
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    $pct = $(if ($total -gt 0) { [int](100 * $done / $total) } else { 0 })
    Write-Progress -Activity 'Local AI suite: downloading' -Status ("{0}/{1}  {2}  ({3:N1} of {4:N1} GB done)" -f $i, $plan.files.Count, $f.n, ($done / $GB), ($total / $GB)) -PercentComplete $pct
    Say ("   [{0}/{1}] {2} ({3:N2} GB)" -f $i, $plan.files.Count, $f.n, ($f.b / $GB))
    $ok = $false
    for ($try = 1; $try -le 3 -and -not $ok; $try++) {
        & $curl -L --fail --retry 5 --retry-delay 5 -C - --progress-bar -o $part $f.u
        if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $part)) {
            $len = (Get-Item -LiteralPath $part).Length
            if ($f.b -le 0 -or $f.nosize -or $len -eq $f.b) {
                if ($f.sha256 -and (Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $f.sha256) { Say '      SHA-256 does not match the pinned release hash; file not used' 'Red'; Remove-Item -LiteralPath $part -Force; continue }
                Move-Item -LiteralPath $part -Destination $dest -Force; $ok = $true
            }
            else { Say ("      size {0} does not match the expected {1}; downloading again" -f $len, $f.b) 'Yellow'; Remove-Item -LiteralPath $part -Force }
        } else { Say "      curl exit $LASTEXITCODE (try $try of 3)" 'Yellow' }
    }
    if (-not $ok) { $failed += $f.n; Say "      FAILED: $($f.n)" 'Red' }
    $done += [double]$f.b
}
Write-Progress -Activity 'Local AI suite: downloading' -Completed

# ------------------------------------------------------------------ 5. Ollama
if (-not $SkipOllama -and $UseExisting -and $ExOllamaExe) {
    Step 'AI Chat (Ollama): using the existing install'
    Say "   $ExOllamaExe (models: $ModelsDir). Not reinstalled, not stopped, nothing pulled."
    $lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Ollama.lnk'
    if (Test-Path -LiteralPath $lnk) { Move-Item -LiteralPath $lnk -Destination (Join-Path $Bak 'Ollama-startup.lnk') -Force; Say '   Ollama no longer starts with Windows (shortcut backed up)' }
}
elseif (-not $SkipOllama) {
    Step 'AI Chat (Ollama)'
    $oexe = $(if ($ExOllamaExe) { $ExOllamaExe } else { Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe' })
    $setup = Join-Path $AI 'Cache\downloads\OllamaSetup.exe'
    if (-not (Test-Path $oexe) -and (Test-Path $setup)) {
        Say '   installing Ollama (per user, silent)'
        $sig = $null; try { $sig = Get-AuthenticodeSignature -LiteralPath $setup } catch { }
        if ($sig -and $sig.Status -eq 'Valid' -and $sig.SignerCertificate -and $sig.SignerCertificate.Subject -match 'Ollama') {
            Say ('   installer signature OK, SHA256 ' + (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.Substring(0, 12) + '...')
            Unblock-File -LiteralPath $setup -ErrorAction SilentlyContinue
            Start-Process -FilePath $setup -ArgumentList '/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES', '/SP-' -Wait
        } else {
            $failed += 'Ollama installer signature'
            Say '   The downloaded Ollama installer is not signed by Ollama, so it was NOT run. Nothing was changed. Delete it and run Install-AISuite.cmd again later.' 'Red'
        }
    }
    Get-Process 'ollama*' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    $lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Ollama.lnk'
    if (Test-Path -LiteralPath $lnk) { Move-Item -LiteralPath $lnk -Destination (Join-Path $Bak 'Ollama-startup.lnk') -Force; Say '   Ollama no longer starts with Windows (shortcut backed up)' }
    if (Test-Path $oexe) {
        $env:OLLAMA_HOST = $OllamaHostPort
        $srv = Start-Process -FilePath $oexe -ArgumentList 'serve' -WindowStyle Hidden -PassThru
        for ($w = 0; $w -lt 30; $w++) { try { Invoke-WebRequest "$OllamaUrl/api/version" -UseBasicParsing -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep -Seconds 1 } }
        $k = 0
        foreach ($m in $plan.models) {
            $k++
            Write-Progress -Activity 'Local AI suite: chat models' -Status ("{0}/{1}  {2}" -f $k, $plan.models.Count, $m.n) -PercentComplete ([int](100 * ($k - 1) / [math]::Max(1, $plan.models.Count)))
            Say ("   [{0}/{1}] {2}  {3} (~{4:N1} GB)" -f $k, $plan.models.Count, $m.n, $m.m, ($m.b / $GB))
            & $oexe pull $m.m
            if ($LASTEXITCODE -ne 0) { $failed += "Ollama $($m.m)"; Say "      FAILED: $($m.m)" 'Red' }
        }
        Write-Progress -Activity 'Local AI suite: chat models' -Completed
        Stop-Process -Id $srv.Id -Force -ErrorAction SilentlyContinue
        Get-Process 'ollama*' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    } else { $failed += 'Ollama install'; Say '   Ollama is not installed (download failed?)' 'Red' }
}

# ------------------------------------------------------------------ 6. ComfyUI
if ($T -ne 'cpu' -and -not $SkipComfyUI) {
    Step 'AI Studio (ComfyUI)'
    $croot = $(if ($UseExisting -and $ExComfy) { $ExComfy } else { Join-Path $AI 'ComfyUI' })
    if ($UseExisting -and $ExComfy) { Say "   using the existing ComfyUI: $ExComfy (not downloaded, not unpacked)" }
    $z = Join-Path $AI 'Cache\downloads\comfyui\ComfyUI_windows_portable_nvidia.7z'
    if (-not (Test-Path (Join-Path $croot 'run_nvidia_gpu.bat')) -and (Test-Path $z)) {
        $x = Join-Path $AI 'Cache\downloads\comfyui\extract'
        if (Test-Path $x) { Remove-Item -LiteralPath $x -Recurse -Force }
        New-Item -ItemType Directory -Force -Path $x | Out-Null
        Say '   unpacking ComfyUI (a few minutes)'
        & "$env:WINDIR\System32\tar.exe" -xf $z -C $x
        if ($LASTEXITCODE -ne 0) { $sz = @("$env:ProgramFiles\7-Zip\7z.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1; if ($sz) { & $sz x $z "-o$x" -y | Out-Null } }
        $inner = Join-Path $x 'ComfyUI_windows_portable'
        if (Test-Path $inner) {
            New-Item -ItemType Directory -Force -Path $croot | Out-Null
            Get-ChildItem -LiteralPath $inner -Force | Move-Item -Destination $croot -Force
            Remove-Item -LiteralPath $x -Recurse -Force
            Remove-Item -LiteralPath $z -Force      # 2 GB archive no longer needed
            Say '   ComfyUI unpacked'
        } else { $failed += 'ComfyUI unpack'; Say '   could not unpack ComfyUI (no 7z support in tar.exe and no 7-Zip)' 'Red' }
    }
    $cc = Join-Path $croot 'ComfyUI'
    if (Test-Path $cc) {
        $yaml = "# Shared AI model store ($AI\Models)`nshared:`n    base_path: $(($AI -replace '\\', '/'))/Models/`n    is_default: true`n    checkpoints: checkpoints/`n    diffusion_models: |`n        diffusion_models/`n        unet/`n    text_encoders: text_encoders/`n    clip: |`n        clip/`n        text_encoders/`n    vae: vae/`n    clip_vision: clip_vision/`n    loras: loras/`n    upscale_models: upscale_models/`n"
        $emp = Join-Path $cc 'extra_model_paths.yaml'
        if ($UseExisting -and (Test-Path -LiteralPath $emp)) { Say '   existing extra_model_paths.yaml kept as it is' }
        else { [IO.File]::WriteAllText($emp, $yaml, (New-Object Text.UTF8Encoding($false))) }
        $wf = Join-Path $cc 'user\default\workflows'; New-Item -ItemType Directory -Force -Path $wf | Out-Null
        foreach ($pat in $Workflows[$T]) {
            foreach ($f in Get-ChildItem -LiteralPath (Join-Path $Src 'ComfyUI\workflows') -Filter "$pat.json") {
                $to = Join-Path $wf $f.Name
                if ((Test-Path $to) -and ((Get-FileHash $to).Hash -ne (Get-FileHash $f.FullName).Hash)) { Copy-Item -LiteralPath $to -Destination (Join-Path $Bak $f.Name) -Force }
                Copy-Item -LiteralPath $f.FullName -Destination $to -Force
            }
        }
        Say "   model folder linked, workflows: $(@(Get-ChildItem $wf -Filter *.json).Count)"
    }
}

# ------------------------------------------------------------------ 7. Voice Studio
if ($T -ne 'cpu' -and -not $SkipVoice) {
    Step 'AI Voice Studio'
    $vcfg = "$(Get-CfgValue 'voice.dir' '')".TrimEnd('\')
    if ($vcfg -and $vcfg -ne (Join-Path $AI 'Voice')) { Say "   note: config voice.dir ($vcfg) is used by the launchers; this installer sets Voice Studio up in $AI\Voice" 'Yellow' }
    $uvz = Join-Path $AI 'Cache\downloads\uv-0.13.10.zip'; $uv = Join-Path $AI 'Tools\uv\uv.exe'
    if (-not (Test-Path $uv) -and (Test-Path $uvz)) { Expand-Archive -LiteralPath $uvz -DestinationPath (Join-Path $AI 'Tools\uv') -Force }
    $vd = Join-Path $AI 'Voice'
    Copy-Item -LiteralPath (Join-Path $Src 'Voice\voice_studio.py'), (Join-Path $Src 'Voice\constraints.txt'), (Join-Path $Src 'Voice\voice-requirements.txt') -Destination $vd -Force
    $vpy = Join-Path $vd '.venv\Scripts\python.exe'
    if ((Test-Path $uv) -and -not (Test-Path $vpy)) {
        $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        Say '   Python 3.12 (uv-managed, inside Developer\AI)'
        & $uv python install 3.12
        & $uv venv (Join-Path $vd '.venv') --python 3.12
        Say '   packages (torch with CUDA 12.8, f5-tts, kokoro-onnx, faster-whisper, gradio): several GB'
        # note: unsafe-best-match lets pip take the best version across the two indexes (PyPI and the PyTorch index); the package list is pinned in voice-requirements.txt / constraints.txt
        & $uv pip install --python $vpy -r (Join-Path $vd 'voice-requirements.txt') --extra-index-url https://download.pytorch.org/whl/cu128 --index-strategy unsafe-best-match
        if ($LASTEXITCODE -ne 0) { $failed += 'Voice Studio packages' }
        $ErrorActionPreference = $eap
    }
    if (Test-Path $vpy) {
        Say '   voice clone model (F5-TTS) + vocoder'
        $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        & $vpy -I -c "from huggingface_hub import hf_hub_download as d; d('SWivid/F5-TTS','F5TTS_v1_Base/model_1250000.safetensors'); d('charactr/vocos-mel-24khz','config.yaml'); d('charactr/vocos-mel-24khz','pytorch_model.bin'); print('ok')"
        if ($LASTEXITCODE -ne 0) { $failed += 'F5-TTS model' }
        $ErrorActionPreference = $eap
    }
}

# ------------------------------------------------------------------ 8. launchers, Ollama app settings, shortcuts
Step 'Launchers and shortcuts'
Copy-Item -Path (Join-Path $Src 'Launchers\*') -Destination (Join-Path $AI 'Launchers') -Force
# resolved settings for the launchers (read by Launchers\HariAI-Config.ps1); paths and local URLs only, no secrets
$ComfyFinal = $(if ($UseExisting -and $ExComfy) { $ExComfy } else { Join-Path $AI 'ComfyUI' })
$chatSlot = @($OModels | Where-Object { $_.s -eq 'chat' -and (($_.t -split ',') -contains $T) } | Select-Object -First 1)
if (-not $chatSlot) { $chatSlot = @($OModels | Where-Object { $_.s -eq 'fast' } | Select-Object -First 1) }
$resolved = [ordered]@{
    aiRoot  = $AI
    ollama  = [ordered]@{ url = $OllamaUrl; exe = "$(if ($ExOllamaExe) { $ExOllamaExe } else { '' })"; modelsDir = $ModelsDir }
    comfyui = [ordered]@{ path = $ComfyFinal; url = $ComfyUrl }
    voice   = [ordered]@{ dir = "$(Get-CfgValue 'voice.dir' (Join-Path $AI 'Voice'))" }
    models  = [ordered]@{ chat = "$(Get-CfgValue 'models.chat' $chatSlot[0].m)" }
}
[IO.File]::WriteAllText((Join-Path $AI 'Launchers\hariai-config.json'), ($resolved | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
$py = @((Join-Path $AI 'Voice\.venv\Scripts\python.exe'), (Join-Path $ComfyFinal 'python_embeded\python.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
# the Ollama app's own settings need Ollama stopped: skipped with -UseExisting (the existing install keeps its settings)
if ($py -and -not $SkipOllama -and -not ($UseExisting -and $ExOllamaExe)) { & $py -I (Join-Path $Src 'ollama-settings.py') $ModelsDir $Bak }
if (-not $NoShortcuts) {
    $sh = New-Object -ComObject WScript.Shell; $desk = [Environment]::GetFolderPath('Desktop'); $L = Join-Path $AI 'Launchers'
    $links = @()
    $oapp = Find-First @($(if ($ExOllamaExe) { Join-Path (Split-Path $ExOllamaExe) 'ollama app.exe' }), (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe'))
    if ($oapp -and $UseExisting -and $ExOllamaExe) { $links += , @('AI Chat (Ollama)', $oapp, '', "$oapp,0") }   # existing app keeps its own settings
    elseif ($oapp) { $links += , @('AI Chat (Ollama)', "$env:WINDIR\System32\cmd.exe", "/c `"$L\AI Chat (Ollama).cmd`"", "$oapp,0") }
    if (Test-Path (Join-Path $ComfyFinal 'ComfyUI\main.py')) { $links += , @('AI Studio (ComfyUI)', "$env:WINDIR\System32\wscript.exe", "`"$L\AI Studio (ComfyUI).vbs`"", "$L\comfyui.ico,0") }
    if (Test-Path (Join-Path $AI 'Voice\.venv\Scripts\python.exe')) { $links += , @('AI Voice Studio', "$env:WINDIR\System32\cmd.exe", "/c `"$L\Voice Studio.cmd`"", "$env:WINDIR\System32\imageres.dll,103") }
    foreach ($l in $links) {
        $p = Join-Path $desk "$($l[0]).lnk"
        if (Test-Path $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $Bak "$($l[0]).lnk") -Force }
        $s = $sh.CreateShortcut($p); $s.TargetPath = $l[1]; $s.Arguments = $l[2]; $s.WorkingDirectory = $L; $s.IconLocation = $l[3]; $s.WindowStyle = 7; $s.Save()
        Say "   shortcut: $($l[0])"
    }
}

Step 'Local AI suite: summary'
Say "   tier: $T   folder: $AI   log: $Log"
if ($failed.Count) { Say "   FAILED (run Install-AISuite.cmd again to retry, downloads resume): $($failed -join '; ')" 'Red' }
else { Say '   All parts installed. Start them from the desktop or from the app (Local AI).' 'Green' }
