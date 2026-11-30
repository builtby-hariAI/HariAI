# Built by Hari - MIT License
<#
.SYNOPSIS
    Runs every local check: Python unit tests, PowerShell parse check, PSScriptAnalyzer, phone-server function tests,
    secrets scan. Nothing runs on GitHub; this is the way to test HariAI.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tests\Run-Tests.ps1
    pwsh tests\Run-Tests.ps1 -NoInstall      # never try to install PSScriptAnalyzer
#>
param(
    [switch]$NoInstall,      # do not install PSScriptAnalyzer (CurrentUser scope) when it is missing
    [switch]$SkipPython,
    [switch]$SkipSecrets
)
$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
$results = [ordered]@{}
function Step([string]$name, [scriptblock]$body) {
    Write-Host ''; Write-Host "== $name" -ForegroundColor Cyan
    try { $r = & $body; $results[$name] = $r } catch { Write-Host "  $($_.Exception.Message)" -ForegroundColor Red; $results[$name] = 'FAIL' }
    Write-Host ("   -> {0}" -f $results[$name])
}

if (-not $SkipPython) {
    Step 'Python unit tests' {
        $py = @('python', 'python3', 'py') | ForEach-Object { Get-Command $_ -ErrorAction SilentlyContinue } | Select-Object -First 1
        if (-not $py) { return 'SKIP (python not found)' }
        & $py.Source -m unittest discover -s (Join-Path $Repo 'tests') -v 2>&1 | Out-Host
        if ($LASTEXITCODE -eq 0) { 'PASS' } else { 'FAIL' }
    }
}

Step 'PowerShell parse check' {
    $bad = 0; $n = 0
    foreach ($rel in (git -C $Repo ls-files '*.ps1')) {
        $n++; $e = $null; $t = $null
        [void][Management.Automation.Language.Parser]::ParseFile((Join-Path $Repo $rel), [ref]$t, [ref]$e)
        if ($e) { $bad++; Write-Host "  $rel : $($e[0].Message) (line $($e[0].Extent.StartLineNumber))" -ForegroundColor Red }
    }
    Write-Host "  $n script(s) parsed"
    if ($bad) { 'FAIL' } else { 'PASS' }
}

Step 'PSScriptAnalyzer' {
    if (-not (Get-Module -ListAvailable PSScriptAnalyzer)) {
        if ($NoInstall) { return 'SKIP (not installed, -NoInstall)' }
        try { Install-Module PSScriptAnalyzer -Scope CurrentUser -Force -ErrorAction Stop -SkipPublisherCheck }
        catch { return "SKIP (could not install for CurrentUser: $($_.Exception.Message))" }
    }
    Import-Module PSScriptAnalyzer
    $found = Invoke-ScriptAnalyzer -Path $Repo -Recurse -Settings (Join-Path $PSScriptRoot 'PSScriptAnalyzerSettings.psd1')
    $errs = @($found | Where-Object Severity -eq 'Error'); $warns = @($found | Where-Object Severity -eq 'Warning')
    foreach ($f in $errs) { Write-Host ("  ERROR   {0}:{1} {2} {3}" -f (Split-Path $f.ScriptPath -Leaf), $f.Line, $f.RuleName, $f.Message) -ForegroundColor Red }
    foreach ($f in $warns) { Write-Host ("  warning {0}:{1} {2}" -f (Split-Path $f.ScriptPath -Leaf), $f.Line, $f.RuleName) -ForegroundColor DarkYellow }
    Write-Host "  $($errs.Count) error(s), $($warns.Count) warning(s) (warnings do not fail the run)"
    if ($errs.Count) { 'FAIL' } else { 'PASS' }
}

Step 'Phone-server function tests' {
    & (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'PhoneServer.Tests.ps1') | Out-Host
    if ($LASTEXITCODE -eq 0) { 'PASS' } else { 'FAIL' }
}

if (-not $SkipSecrets) {
    Step 'Secrets scan' {
        & (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'Scan-Secrets.ps1') -Root $Repo | Out-Host
        if ($LASTEXITCODE -eq 0) { 'PASS' } else { 'FAIL' }
    }
}

Write-Host ''; Write-Host '== Summary' -ForegroundColor Cyan
$results.GetEnumerator() | ForEach-Object { Write-Host ("   {0,-30} {1}" -f $_.Key, $_.Value) }
if (@($results.Values | Where-Object { $_ -eq 'FAIL' }).Count) { exit 1 }
exit 0
