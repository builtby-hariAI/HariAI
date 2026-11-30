# Built by Hari - MIT License
<#
.SYNOPSIS
    Local secrets / personal-data scan of the files git tracks (no network, nothing leaves the PC).
.DESCRIPTION
    Uses gitleaks when it is already installed (never downloads it). Otherwise a built-in pattern scan runs:
    private keys, cloud/GitHub/Slack tokens, quoted secrets, user-profile paths, e-mail addresses and an optional
    name list (tests\name-list.txt, git-ignored, one name per line, case-insensitive). Exit code 1 on any finding.
#>
param([string]$Root = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'

$gl = Get-Command gitleaks -ErrorAction SilentlyContinue
if ($gl) {
    Write-Host "gitleaks found ($($gl.Source)); scanning with it"
    & $gl.Source detect --source $Root --no-banner --redact
    exit $LASTEXITCODE
}
Write-Host 'gitleaks is not installed here; using the built-in pattern scan'

$rules = [ordered]@{
    'private key block'    = '-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY'
    'AWS access key'       = '\bAKIA[0-9A-Z]{16}\b'
    'GitHub token'         = '\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|github_pat_[A-Za-z0-9_]{40,}'
    'Slack token'          = '\bxox[abprs]-[A-Za-z0-9-]{10,}'
    'Google API key'       = '\bAIza[0-9A-Za-z_-]{35}\b'
    'quoted secret'        = '(?i)\b(api[_-]?key|secret|passwd|password|token)\b\s*[:=]\s*["''][A-Za-z0-9/+_.=-]{20,}["'']'
    'user profile path'    = '(?i)[A-Z]:\\Users\\(?!Public\b|Default\b|<|%|\{|\$|you\b|name\b|user\b|example\b)[A-Za-z0-9._-]+'
    'e-mail address'       = '\b[A-Za-z0-9._%+-]+@(?!example\.(com|org)\b|users\.noreply\.github\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b'
}
$names = @()
$nameFile = Join-Path $PSScriptRoot 'name-list.txt'
if (Test-Path -LiteralPath $nameFile) { $names = @(Get-Content -LiteralPath $nameFile | Where-Object { $_.Trim() } | ForEach-Object { [regex]::Escape($_.Trim()) }) }
if ($names.Count) { $rules['name list'] = '(?i)\b(' + ($names -join '|') + ')\b' }

$binary = '\.(png|jpg|jpeg|gif|ico|zip|7z|onnx|bin|safetensors|pdf)$'
$files = @(git -C $Root ls-files -z).Where({ $true }) -join '' -split "`0" | Where-Object { $_ -and $_ -notmatch $binary }
$self = 'tests/Scan-Secrets.ps1'
$hits = 0
foreach ($rel in $files) {
    if ($rel -eq $self) { continue }
    $p = Join-Path $Root $rel
    if (-not (Test-Path -LiteralPath $p)) { continue }
    $n = 0
    foreach ($line in [IO.File]::ReadLines($p)) {
        $n++
        foreach ($k in $rules.Keys) {
            if ($line -match $rules[$k]) { Write-Host ("  {0}:{1}  [{2}]" -f $rel, $n, $k) -ForegroundColor Red; $hits++ }
        }
    }
}
if ($hits) { Write-Host "$hits possible secret(s) / personal item(s) found" -ForegroundColor Red; exit 1 }
Write-Host "secrets scan clean ($($files.Count) files)" -ForegroundColor Green
exit 0
