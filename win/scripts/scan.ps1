# Built by Hari - MIT License
# Vendored from hari-app-kit scripts/ (kit commit 2b0ba77418ead943e78d679b83f02b044ddf68bf), set up for HariAI (win/).
# Local secrets / PII scan. Three layers:
#   1. gitleaks, if on PATH
#   2. name list: one word or phrase per line, case-insensitive. Default file scripts/scan-names.txt
#      (gitignored, never commit it), or -NamesFile, or HARI_FORBIDDEN_WORDS env (comma separated).
#   3. built-in regex scan for common secret shapes.
# Matches are reported as file:line only; matched text is never echoed.
#   scripts/scan.ps1 [-NamesFile path]
param([string]$NamesFile = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$fail = $false

if (Get-Command gitleaks -ErrorAction SilentlyContinue) {
  & gitleaks detect --source . --redact --no-banner
  if ($LASTEXITCODE) { $fail = $true }
} else { Write-Warning 'gitleaks not on PATH, layer 1 skipped (winget install gitleaks.gitleaks)' }

if (-not $NamesFile) { $NamesFile = Join-Path $PSScriptRoot 'scan-names.txt' }
$names = @()
if (Test-Path $NamesFile) { $names += Get-Content $NamesFile }
if ($env:HARI_FORBIDDEN_WORDS) { $names += $env:HARI_FORBIDDEN_WORDS -split ',' }
$names = @($names | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') })

# tracked + untracked-but-not-ignored text files
$files = @(git ls-files -co --exclude-standard | Where-Object { Test-Path $_ -PathType Leaf })
$rx = [ordered]@{
  'private key block'    = '-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY'
  'AWS access key'       = '\bAKIA[0-9A-Z]{16}\b'
  'GitHub token'         = '\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b'
  'Anthropic/OpenAI key' = '\bsk-(ant-)?[A-Za-z0-9_-]{32,}'
  'Slack token'          = '\bxox[abprs]-[A-Za-z0-9-]{10,}'
  'Google API key'       = '\bAIza[0-9A-Za-z_-]{35}\b'
  'generic assignment'   = '(?i)\b(api[_-]?key|secret|password|passwd|token)\b\s*[:=]\s*[''"][^''"\s]{12,}[''"]'
}
$self = @('scripts/scan.ps1', 'scripts/scan.sh')
$allowFile = Join-Path $PSScriptRoot 'scan-allow.txt'   # files with deliberate fake secrets (committed, reviewed)
if (Test-Path $allowFile) { $self += @(Get-Content $allowFile | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') }) }
$hits = New-Object System.Collections.Generic.List[string]
foreach ($f in $files) {
  if ($f -in $self -or $f -match '(package-lock\.json|\.(png|ico|icns|zip|exe|dmg|blockmap))$') { continue }
  $lines = @(Get-Content -LiteralPath $f -ErrorAction SilentlyContinue)
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $l = [string]$lines[$i]
    foreach ($k in $rx.Keys) { if ($l -match $rx[$k]) { $hits.Add("${f}:$($i + 1) [$k]") } }
    foreach ($n in $names) { if ($l.IndexOf($n, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hits.Add("${f}:$($i + 1) [name list]") } }
  }
}
if (-not $names) { "No name list found ($NamesFile), name check skipped." }
if ($hits.Count) { 'Findings (text not echoed):'; $hits | ForEach-Object { "  $_" }; $fail = $true }
if ($fail) { 'scan FAILED'; exit 1 } else { "scan OK ($($files.Count) files)" }
