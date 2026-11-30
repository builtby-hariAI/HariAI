# Built by Hari - MIT License
# Registers the user task HariAI-Weekly (no admin): runs Run-Weekly.vbs hidden on the configured day/time
# (settings ui "ai.weekly.time", default "Sun 19:00"), then every hour until the end of the next day,
# with StartWhenAvailable (a PC that was off or asleep catches up). No logon trigger: nothing runs at sign-in.
# Legacy task names removed here so an old install does not run twice: HarisGift-Weekly (older builds).
# The script itself exits at once when the note
# exists, the switch is off, it is outside the window, or a game is running. Re-run this after changing the time.
$ErrorActionPreference = 'Stop'
$vbs = Join-Path $PSScriptRoot 'Run-Weekly.vbs'
$when = 'Sun 19:00'
try { $s = Get-Content -LiteralPath (Join-Path (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))) 'Start Here\app\settings.json') -Raw | ConvertFrom-Json; if ($s.ui.'ai.weekly.time') { $when = "$($s.ui.'ai.weekly.time')" } } catch { }
$map = @{ sun = 'Sunday'; mon = 'Monday'; tue = 'Tuesday'; wed = 'Wednesday'; thu = 'Thursday'; fri = 'Friday'; sat = 'Saturday' }
$day = 'Sunday'; $at = '19:00'
if ($when -match '^\s*([A-Za-z]{3})[a-z]*\s+(\d{1,2}:\d{2})\s*$' -and $map.ContainsKey($Matches[1].ToLower())) { $day = $map[$Matches[1].ToLower()]; $at = $Matches[2] }
$atTime = [datetime]::ParseExact($at.PadLeft(5, '0'), 'HH:mm', $null)
$left = [int](48 - $atTime.TimeOfDay.TotalHours)   # hourly until the end of the next day

$action = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\wscript.exe') -Argument ('"' + $vbs + '"')
$weekly = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $day -At $atTime
$rep = (New-ScheduledTaskTrigger -Once -At $atTime -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Hours $left)).Repetition
$weekly.Repetition = $rep
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew
$task = New-ScheduledTask -Action $action -Trigger @($weekly) -Principal $principal -Settings $settings -Description "{{AI_NAME}}: writes the 'your week' note to 05 Daily\Weekly with the local AI ($day $at, retried hourly until the end of the next day). Script: $PSScriptRoot\Write-WeeklyNote.ps1"
foreach ($legacy in @('HarisGift-Weekly')) { if (Get-ScheduledTask -TaskName $legacy -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $legacy -Confirm:$false } }
Register-ScheduledTask -TaskName 'HariAI-Weekly' -InputObject $task -Force | Out-Null
$t = Get-ScheduledTask -TaskName 'HariAI-Weekly'
[ordered]@{ ok = $true; task = $t.TaskName; state = "$($t.State)"; day = $day; at = $at; repeatHours = $left; next = "$((Get-ScheduledTaskInfo -TaskName 'HariAI-Weekly').NextRunTime)" } | ConvertTo-Json -Compress
