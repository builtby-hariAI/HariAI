# Built by Hari - MIT License
# Vendored from hari-app-kit scripts/ (kit commit 2b0ba77418ead943e78d679b83f02b044ddf68bf), set up for HariAI (win/).
# Fake-release update test (same method as PC Manager's). LOCAL ONLY: a copy of the OLD unpacked build is started against a web server on
# 127.0.0.1 that serves the NEW release files (latest.yml + Setup exe), and a fake PC Manager local API on 127.0.0.1 that says whether Game Mode
# is on. Nothing leaves this PC, the real installer is never run, no registry or Program Files change.
#   scripts/update-fake-test.ps1 -OldUnpacked <0.1.0 win-unpacked> -NewDir <folder with win-unpacked, latest.yml, Setup exe> [-Port 48792] [-Keep]
# Proves, in order:
#   S1  Game Mode on at launch  -> no update request at all (paused)
#   S2  update downloads quietly, then Game Mode turns on while running, app quits -> NOT installed
#   S3  next launch, Game Mode off -> update-ready again from the cache, app quits -> installer step reached (recorded, not run)
#   S4  the "installer" result (new files copied over the copy) -> next launch is 0.1.1 and sees nothing newer
# Dev-only switches (refused unless HARIAI_DEV=1 and the feed is http://127.0.0.1): HARIAI_DEV_UPDATE_URL, HARIAI_DEV_FAKE_INSTALL.
#   -UseRealKey: the app under test uses its BUILT-IN public key (no dev key override) and the new release is signed with the real private key read from
#   $env:HARI_UPDATE_KEY_FILE (path only; the key file is never read here, printed or copied: scripts/sign-update.js reads it in place).
param([Parameter(Mandatory)][string]$OldUnpacked, [Parameter(Mandatory)][string]$NewDir, [int]$Port = 48792, [switch]$Keep, [switch]$UseRealKey)
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) ('hariai-fake-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$install = Join-Path $work 'install'; $ud = Join-Path $work 'ud'; $lad = Join-Path $work 'lad'; $srvLog = Join-Path $work 'server.log'; $pcmLog = Join-Path $work 'pcm.log'
$flag = Join-Path $work 'game-mode.flag'
New-Item -ItemType Directory $work, $ud, $lad | Out-Null
Copy-Item $OldUnpacked $install -Recurse
$exe = Join-Path $install 'HariAI.exe'
$updLog = Join-Path $ud 'logs\updater.log'
$keys = Join-Path $work 'keys'   # throwaway test key pair for this run only (the real key never goes near this test)
$fake = Join-Path $ud 'fake-install.json'
$results = New-Object System.Collections.Generic.List[string]; $failed = $false
function Check([string]$name, [bool]$ok, [string]$detail = '') { if ($ok) { $results.Add("PASS  $name") } else { $results.Add("FAIL  $name $detail"); $script:failed = $true }; $results[-1] }
function LogText { if (Test-Path $updLog) { Get-Content $updLog -Raw } else { '' } }
function SrvText { if (Test-Path $srvLog) { Get-Content $srvLog -Raw } else { '' } }
function Wait-Until([scriptblock]$cond, [int]$sec) { $end = (Get-Date).AddSeconds($sec); while ((Get-Date) -lt $end) { if (& $cond) { return $true }; Start-Sleep -Milliseconds 500 }; $false }
$script:realLad = $env:LOCALAPPDATA

function Start-App {
  $env:HARIAI_DEV = '1'; $env:HARIAI_DEV_UPDATE_URL = "http://127.0.0.1:$Port/"; $env:HARIAI_DEV_FAKE_INSTALL = '1'; if (-not $UseRealKey) { $env:HARIAI_DEV_PUBLIC_KEY = $testPub }
  $env:HARIAI_USER_DATA = $ud; $env:LOCALAPPDATA = $lad   # own updater cache and own data; PC Manager discovery folder is under $lad too: the real PC is untouched
  try { Start-Process $exe -PassThru } finally { Remove-Item Env:HARIAI_DEV, Env:HARIAI_DEV_UPDATE_URL, Env:HARIAI_DEV_FAKE_INSTALL, Env:HARIAI_DEV_PUBLIC_KEY, Env:HARIAI_USER_DATA -ErrorAction SilentlyContinue; $env:LOCALAPPDATA = $script:realLad }
}
function Quit-App($p) {   # a normal user close: closing the window quits the app, which is when electron-updater would install
  [void]$p.CloseMainWindow()
  if (-not $p.WaitForExit(30000)) { & taskkill /PID $p.Id /T /F | Out-Null; $null = Check 'app quit gracefully' $false } else { Start-Sleep -Seconds 2 }
}

if ($UseRealKey) {
  if (-not $env:HARI_UPDATE_KEY_FILE -or -not (Test-Path -LiteralPath $env:HARI_UPDATE_KEY_FILE)) { throw 'set $env:HARI_UPDATE_KEY_FILE to the private key file for -UseRealKey' }
  $testPub = ''
  & node (Join-Path $PSScriptRoot 'sign-update.js') $NewDir | Out-Null   # signs latest.yml of the NEW release with the real key (read in place, never printed)
  if ($LASTEXITCODE) { throw 'signing failed' }
} else {
  & node (Join-Path $PSScriptRoot 'gen-update-key.js') $keys | Out-Null
  $testPub = (Get-Content (Join-Path $keys 'update-signing.pub') -Raw).Trim()
  $env:HARI_UPDATE_KEY_FILE = Join-Path $keys 'update-signing.key'
  & node (Join-Path $PSScriptRoot 'sign-update.js') $NewDir | Out-Null   # signs latest.yml of the NEW release with the test key
  Remove-Item Env:HARI_UPDATE_KEY_FILE
}
$srv = Start-Process node -ArgumentList @("`"$(Join-Path $PSScriptRoot 'fake-release-server.js')`"", "`"$NewDir`"", $Port, "`"$srvLog`"") -PassThru -WindowStyle Hidden
$pcmPort = $Port + 1
$pcm = Start-Process node -ArgumentList @("`"$(Join-Path $PSScriptRoot 'fake-pcm-api.js')`"", "`"$(Join-Path $lad 'BuiltByHari\pc-manager')`"", "`"$flag`"", $pcmPort, "`"$pcmLog`"") -PassThru -WindowStyle Hidden
try {
  if (-not (Wait-Until { ((SrvText) -match 'listening') -and (Test-Path $pcmLog) -and ((Get-Content $pcmLog -Raw) -match 'listening') } 10)) { throw 'fake servers did not start' }
  $newVer = (Select-String -Path (Join-Path $NewDir 'latest.yml') -Pattern '^version:\s*(.+)$').Matches[0].Groups[1].Value.Trim()

  '== S1: Game Mode ON at launch'
  Set-Content $flag (Get-Date -Format s)
  $p = Start-App
  $null = Wait-Until { (LogText) -match 'check skipped: paused|paused true' } 40
  Start-Sleep -Seconds 6
  $null = Check 'S1 app started as the OLD version' ((LogText) -match 'HariAI 0\.1\.0 started')
  $null = Check 'S1 updater paused (Game Mode read from the fake PC Manager API)' ((LogText) -match 'paused true')
  $null = Check 'S1 no update request reached the server' (-not ((SrvText) -match 'GET /(latest|beta)\.yml'))
  Quit-App $p
  $null = Check 'S1 nothing installed on quit' (-not (Test-Path $fake))

  '== S2: update downloads quietly, Game Mode turns on, quit -> not installed'
  Remove-Item $flag -Force
  $p = Start-App
  $got = Wait-Until { (LogText) -match "update downloaded $([regex]::Escape($newVer))" } 90
  $null = Check "S2 update $newVer downloaded in the background" $got
  $null = Check 'S2 server saw the manifest, its signature and the Setup exe' (((SrvText) -match 'GET /latest\.yml 200') -and ((SrvText) -match 'GET /latest\.yml\.sig 200') -and ((SrvText) -match 'GET /HariAI-Setup-[\d.]+\.exe 200'))
  Set-Content $flag (Get-Date -Format s)                      # Game Mode starts while HariAI is running
  $null = Wait-Until { ([regex]::Matches((LogText), 'paused true')).Count -ge 2 } 40    # polled every 15 s
  $null = Check 'S2 updater paused when Game Mode started' ((LogText) -match 'paused true')
  Quit-App $p
  $null = Check 'S2 NOT installed while Game Mode is on' (-not (Test-Path $fake))

  '== S3: next launch, Game Mode off -> installed on quit'
  Remove-Item $flag -Force
  $p = Start-App
  $got = Wait-Until { ([regex]::Matches((LogText), "update downloaded $([regex]::Escape($newVer))")).Count -ge 2 } 90
  $null = Check 'S3 update-ready again (from the cache)' $got
  Quit-App $p
  $null = Check 'S3 installer step reached on quit (recorded, not run)' (Test-Path $fake)
  if (Test-Path $fake) {
    $rec = Get-Content $fake -Raw | ConvertFrom-Json
    $null = Check "S3 it is the verified $newVer Setup, silent" (($rec.version -eq $newVer) -and $rec.silent -and ((Split-Path $rec.installerPath -Leaf) -match "Setup-$newVer"))
    Copy-Item (Join-Path $NewDir 'win-unpacked\*') $install -Recurse -Force   # stand-in for the NSIS installer: new files over the old ones
  }

  '== S4: launch after the update'
  $before = ([regex]::Matches((SrvText), 'GET /HariAI-Setup')).Count
  $p = Start-App
  $null = Wait-Until { (LogText) -match "HariAI $([regex]::Escape($newVer)) started" } 40
  $null = Check "S4 app now reports $newVer" ((LogText) -match "HariAI $([regex]::Escape($newVer)) started")
  Start-Sleep -Seconds 8
  Quit-App $p
  $null = Check 'S4 no further download' (([regex]::Matches((SrvText), 'GET /HariAI-Setup')).Count -eq $before)
} finally {
  foreach ($s in @($srv, $pcm)) { if ($s -and -not $s.HasExited) { & taskkill /PID $s.Id /T /F | Out-Null } }
  Get-Process -Name 'HariAI' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$work*" } | Stop-Process -Force
}
''; '== RESULT'; $results
'-- updater.log (tail)'; Get-Content $updLog -Tail 14 -ErrorAction SilentlyContinue
'-- server.log'; Get-Content $srvLog -ErrorAction SilentlyContinue
if (-not $Keep) { Start-Sleep -Seconds 1; Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue } else { "kept: $work" }
if ($failed) { 'UPDATE TEST FAILED'; exit 1 } else { 'UPDATE TEST PASSED'; exit 0 }
