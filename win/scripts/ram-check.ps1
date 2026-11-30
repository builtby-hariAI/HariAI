# Built by Hari - MIT License
# Vendored from hari-app-kit scripts/ (kit commit 2b0ba77418ead943e78d679b83f02b044ddf68bf), set up for HariAI (win/).
# RAM gate: start the packaged app, wait, sum memory over the whole process tree, fail above a limit.
#   scripts/ram-check.ps1 -AppDir template [-Exe path] [-Seconds 60] [-MaxMB 200]
# Two numbers are reported:
#   Private working set = RAM only this app uses (not shared with other processes). This is what
#     Task Manager's "Memory" column shows and what the gate compares to -MaxMB.
#   Working set = all RAM pages mapped, including shared DLL/Electron pages that every Electron
#     process counts again. Summed over many processes it overstates real use, so it is informational.
param([string]$AppDir = '.', [string]$Exe = '', [int]$Seconds = 60, [int]$MaxMB = 200)
$ErrorActionPreference = 'Stop'
if (-not $Exe) {
  $u = Join-Path $AppDir 'dist/win-unpacked'
  $Exe = (Get-ChildItem $u -Filter *.exe | Where-Object { $_.Name -notmatch 'uninstall|elevate|crashpad' } | Select-Object -First 1).FullName
}
if (-not $Exe -or -not (Test-Path $Exe)) { throw "packaged exe not found (build first): $Exe" }
$code = 1
$p = Start-Process $Exe -PassThru
try {
  "Started $(Split-Path $Exe -Leaf) pid $($p.Id), waiting $Seconds s..."
  Start-Sleep -Seconds $Seconds
  if ($p.HasExited) { throw "app exited early with code $($p.ExitCode)" }
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $ids = New-Object System.Collections.Generic.HashSet[int]
  [void]$ids.Add($p.Id)
  do {
    $n = $ids.Count
    foreach ($x in $all) { if ($ids.Contains([int]$x.ParentProcessId)) { [void]$ids.Add([int]$x.ProcessId) } }
  } while ($ids.Count -ne $n)
  $perf = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $ids.Contains([int]$_.IDProcess) })
  $priv = [math]::Round(($perf | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB, 1)
  $ws = [math]::Round(($perf | Measure-Object WorkingSet -Sum).Sum / 1MB, 1)
  "Processes in tree:   $($perf.Count)"
  "Private working set: $priv MB  (unshared RAM; gated, limit $MaxMB MB)"
  "Working set:         $ws MB  (includes shared pages; informational)"
  if ($priv -gt $MaxMB) { "RAM gate FAILED ($priv > $MaxMB MB)"; $code = 1 } else { 'RAM gate OK'; $code = 0 }
} finally {
  if (-not $p.HasExited) { & taskkill /PID $p.Id /T /F | Out-Null }
}
exit $code
