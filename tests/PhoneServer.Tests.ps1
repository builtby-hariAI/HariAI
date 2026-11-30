# Built by Hari - MIT License
<#
    Function-level tests for the phone server's input checks. phone-server.ps1 starts a listener when run, so the
    functions are pulled out of the script with the PowerShell parser and defined here; nothing is started.
#>
$ErrorActionPreference = 'Stop'
$src = Join-Path (Split-Path -Parent $PSScriptRoot) 'health-shortcut\app\phone\phone-server.ps1'
$tokens = $null; $errs = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($src, [ref]$tokens, [ref]$errs)
if ($errs.Count) { throw "phone-server.ps1 does not parse: $($errs[0].Message)" }

$wanted = 'Test-Num', 'ConvertTo-HealthNum', 'ConvertTo-HealthPush', 'Test-HabitList', 'ConvertTo-LifeLog', 'Test-LanAddress'
foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    if ($f.Name -in $wanted) { . ([scriptblock]::Create($f.Extent.Text)) }
}
$lp = $ast.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$LifeProps' }, $true) | Select-Object -First 1
. ([scriptblock]::Create($lp.Extent.Text))

$script:fail = 0; $script:pass = 0
function Assert-Equal($name, $got, $want) {
    if ("$got" -ceq "$want") { $script:pass++ } else { $script:fail++; Write-Host "  FAIL $name : got '$got', wanted '$want'" -ForegroundColor Red }
}
function Push($json) { ConvertTo-HealthPush ($json | ConvertFrom-Json) }
$today = (Get-Date).ToString('yyyy-MM-dd')

# numbers sent as text by the iPhone Shortcut
Assert-Equal 'steps with thousands comma' (Push '{"steps":"8,421"}').body.steps 8421
Assert-Equal 'sleep with unit' (Push '{"sleep_hours":"7.4 hr"}').body.sleep_hours 7.4
Assert-Equal 'sleep h + min' (Push '{"sleep_hours":"7 h 30 min"}').body.sleep_hours 7.5
Assert-Equal 'sleep minutes' (Push '{"sleep_hours":"450 min"}').body.sleep_hours 7.5
Assert-Equal 'minutes are NOT converted for steps' (Push '{"steps":"450 min"}').body.steps 450
Assert-Equal 'kg becomes lb' (Push '{"weight_kg":100}').body.weight_lb 220.5
Assert-Equal 'date defaults to today' (Push '{"steps":5}').body.date $today
Assert-Equal 'kind' (Push '{"steps":5}').body.kind 'hg-health-push'

# refusals
Assert-Equal 'non-ASCII digits are a 400, not a crash' (Push '{"steps":"\u0663\u0665"}').ok $false
Assert-Equal 'unknown field' (Push '{"steps":5,"path":"C:\\x"}').ok $false
Assert-Equal 'steps out of range' (Push '{"steps":300000}').ok $false
Assert-Equal 'weight too high' (Push '{"weight_kg":400}').ok $false
Assert-Equal 'nothing to save' (Push ('{"date":"' + $today + '"}')).ok $false
Assert-Equal 'old date' (Push '{"steps":5,"date":"2001-01-01"}').ok $false
Assert-Equal 'future date' (Push ('{"steps":5,"date":"' + (Get-Date).AddDays(3).ToString('yyyy-MM-dd') + '"}')).ok $false
Assert-Equal 'text in a number field' (Push '{"steps":"lots"}').ok $false

# life log whitelist
Assert-Equal 'life log ok' (ConvertTo-LifeLog ('{"set":{"mood":4}}' | ConvertFrom-Json)).ok $true
Assert-Equal 'life log unknown prop' (ConvertTo-LifeLog ('{"set":{"evil":4}}' | ConvertFrom-Json)).ok $false
Assert-Equal 'life log text in number' (ConvertTo-LifeLog ('{"set":{"mood":"x"}}' | ConvertFrom-Json)).ok $false
Assert-Equal 'life log bad date' (ConvertTo-LifeLog ('{"date":"2026-1-1","set":{"mood":4}}' | ConvertFrom-Json)).ok $false

# only private-network addresses are answered
foreach ($a in '127.0.0.1', '192.168.1.20', '10.1.2.3', '172.16.0.9', '169.254.1.1', '::ffff:10.0.0.7') { Assert-Equal "LAN $a" (Test-LanAddress ([Net.IPAddress]::Parse($a))) $true }
foreach ($a in '8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:db8::1') { Assert-Equal "not LAN $a" (Test-LanAddress ([Net.IPAddress]::Parse($a))) $false }

Write-Host ("phone-server function tests: {0} passed, {1} failed" -f $script:pass, $script:fail)
if ($script:fail) { exit 1 }
exit 0
