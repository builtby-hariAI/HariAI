# Built by Hari - MIT License
# Vendored from hari-app-kit scripts/ (kit commit 2b0ba77418ead943e78d679b83f02b044ddf68bf), set up for HariAI (win/).
# Local test gate (replaces CI). Runs what exists, skips what is not installed.
#   scripts/test.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$fail = $false

'== node --test (npm test)'
if (Test-Path package.json) { npm test; if ($LASTEXITCODE) { $fail = $true } }

'== PowerShell syntax check'
foreach ($f in git ls-files '*.ps1' '*.psm1') {
  $err = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $f).Path, [ref]$null, [ref]$err)
  if ($err) { "  $f : $($err[0].Message)"; $fail = $true }
}

'== Pester'
if ((Get-Module -ListAvailable Pester) -and (git ls-files '*.Tests.ps1')) {
  $r = Invoke-Pester -PassThru -Output Minimal; if ($r.FailedCount) { $fail = $true }
} else { '  skipped (no Pester or no *.Tests.ps1)' }

'== PSScriptAnalyzer'
if (Get-Module -ListAvailable PSScriptAnalyzer) {
  $r = Invoke-ScriptAnalyzer -Path . -Recurse -Severity Error
  if ($r) { $r | Format-Table -AutoSize | Out-String | Write-Host; $fail = $true }
} else { '  skipped (not installed)' }

'== python py_compile'
$py = git ls-files '*.py'
if ($py -and (Get-Command python -ErrorAction SilentlyContinue)) {
  foreach ($f in $py) { python -I -m py_compile $f; if ($LASTEXITCODE) { $fail = $true } }
} else { '  skipped (no .py files or no python)' }

'== installer -WhatIf smoke test'
$inst = git ls-files 'install*.ps1' '**/install*.ps1' | Where-Object { $_ -notmatch 'install-hooks' }
if ($inst) { foreach ($f in $inst) { & pwsh -NoProfile -File $f -WhatIf; if ($LASTEXITCODE) { $fail = $true } } }
else { '  skipped (no installer script)' }

if ($fail) { 'test FAILED'; exit 1 } else { 'test OK' }
