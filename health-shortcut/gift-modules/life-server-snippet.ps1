# Built by Hari - MIT License
# PC Manager add-on (HariAI life tracking): life tracking backend (PowerShell 5.1). Contract: life-os-spec.md (PC Manager docs)
# Source of truth is the HariAI notes vault (Developer\{{AI_NAME}}). Nothing leaves 127.0.0.1.
#
# Routes (after the server's token/origin checks; bodies are capped at 4 KB by the server):
#   GET  /api/life/today[?date=YYYY-MM-DD]  -> { ok, date, exists, props, habits:[{id,name,done}], note, version }
#   POST /api/life/log    { date?, set:{prop:value}, habitsDone?:[ids], append?:"text" } -> today object (400 on unknown prop/bad type)
#   GET  /api/life/range?days=30            -> { ok, from, to, days:[{date, exists, props}] }
#   POST /api/life/car    { kind:"maintenance"|"coding", row:{date,mileage,what,cost,notes} }
#   GET  /api/life/money?months=3           -> { ok, months:[{month, spent, income, net, count, categories:[{category,spent,income,count}]}] }
#   GET  /api/life/imports                  -> { ok, enabled, running, waiting:[...], done:[...], lastRun }
#   POST /api/life/imports/run              -> runs the importers hidden (waits up to 45 s, else { state:"running" })
#   GET  /api/life/weekly/latest            -> { ok, available, path, week, text, props, modified }
#   GET  /api/life/version                  -> { ok, version, date, todayExists, importing }  (cheap; bumps on any life data change)
#   GET  /api/life/car                      -> { ok, maintenance:{file,version,rows}, coding:{...} }
#   POST /api/life/imports/plan             -> dry run: { result:{ plan:{ id, summary, transactions, months, newCategories, notes, files } } }
#   POST /api/life/imports/apply { planId } -> applies exactly the planned files (409 if a file changed since the plan)
#   Writes take an optional ifVersion (noteVersion / version from the GET) and answer 409 { conflict:true, ... } if the file
#   changed since. Every data file is copied to app\backups\life\<file name>\ before a write (newest 40 kept).
#
# Writes: atomic (temp + [IO.File]::Replace(..., [NullString]::Value)), UTF-8 without BOM, YAML front matter merged
# line by line (untouched lines and the note body stay byte-identical). One named mutex (Local\HarisGiftLifeWrite)
# serialises every writer, including the Python importers.
# Background (helper mode only, own runspace, one copy per session): version watcher (2 s), today's note created
# from the template at first access/midnight, gaming_minutes auto-filled from PC Manager's sessions (no titles, never
# overwrites a value they typed), and auto-import of files dropped in 00 Inbox\Imports (debounced until they stop growing).

$HGLifeCore = @'
function Get-HGLifeVault { Join-Path $State.DevDir '{{AI_NAME}}' }
function Get-HGLifeImpDir { Join-Path $State.DevDir 'AI\Life-Importers' }
function Get-HGLifeToday0 { (Get-Date).ToString('yyyy-MM-dd') }
function Get-HGLifeInv { [Globalization.CultureInfo]::InvariantCulture }
function Write-HGLifeLog([string]$m) { try { if (Get-Command Write-HGLog -ErrorAction SilentlyContinue) { Write-HGLog "life: $m" } } catch { } }

function Get-HGLifeSchema {
    [ordered]@{
        mood = @{ t = 'int'; min = 1; max = 5 }; energy = @{ t = 'int'; min = 1; max = 5 }; sleep_hours = @{ t = 'num'; min = 0; max = 24 }
        habits_done = @{ t = 'list' }
        workout = @{ t = 'text'; max = 80 }; workout_minutes = @{ t = 'int'; min = 0; max = 1440 }; weight_lb = @{ t = 'num'; min = 40; max = 900 }; steps = @{ t = 'int'; min = 0; max = 300000 }
        work_win = @{ t = 'text'; max = 300 }; learned = @{ t = 'text'; max = 300 }; study_minutes = @{ t = 'int'; min = 0; max = 1440 }
        gaming_minutes = @{ t = 'int'; min = 0; max = 1440 }; music_minutes = @{ t = 'int'; min = 0; max = 1440 }
        exercise = @{ t = 'bool' }
    }
}
function Test-HGLifeNum($v) { $v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal] -or $v -is [single] -or $v -is [int16] -or $v -is [byte] }

# ---------- settings (cached by file time) ----------
function Get-HGLifeSettingsUi {
    $p = Join-Path $State.AppDir 'settings.json'; $t = 0
    try { $t = ([IO.FileInfo]$p).LastWriteTimeUtc.Ticks } catch { }
    $e = $State.Cache['life-settings']
    if ($e -and $e.T -eq $t) { return $e.V }
    $ui = @{}
    try { $s = Get-HGSettings; if ($s -and $s.ui) { foreach ($k in @($s.ui.Keys)) { $ui[$k] = $s.ui[$k] } } } catch { }
    $State.Cache['life-settings'] = @{ T = $t; V = $ui }
    $ui
}
function Get-HGLifeSetting([string]$key, $default) {
    $ui = Get-HGLifeSettingsUi
    if ($ui.ContainsKey($key) -and $null -ne $ui[$key]) { return $ui[$key] }
    $default
}
function Test-HGLifeOn { $v = Get-HGLifeSetting 'life.enabled' $true; -not ($v -is [bool] -and -not $v) }

# ---------- dates ----------
function Test-HGLifeDate([string]$d) {
    if ($d -notmatch '^\d{4}-\d{2}-\d{2}$') { return $false }
    $x = [datetime]::MinValue
    if (-not [datetime]::TryParseExact($d, 'yyyy-MM-dd', (Get-HGLifeInv), [Globalization.DateTimeStyles]::None, [ref]$x)) { return $false }
    $x.Year -ge 2000 -and $x.Year -le 2100
}
function Get-HGLifeNotePath([string]$d) { Join-Path (Get-HGLifeVault) "05 Daily\$d.md" }

# ---------- YAML front matter (simple types only: numbers, text, true/false, short lists) ----------
function Split-HGLifeNote([string]$text) {
    $bom = ''
    if ($text.Length -gt 0 -and $text[0] -eq [char]0xFEFF) { $bom = [string][char]0xFEFF; $text = $text.Substring(1) }
    $nl = "`n"; if ($text.Contains("`r`n")) { $nl = "`r`n" }
    $m = [regex]::Match($text, '\A---[ \t]*\r?\n')
    if ($m.Success) {
        $rest = $text.Substring($m.Length)
        $c = [regex]::Match($rest, '(?m)^---[ \t]*(\r?\n|\z)')
        if ($c.Success) { return @{ bom = $bom; has = $true; open = $m.Value; fm = $rest.Substring(0, $c.Index); close = $c.Value; body = $rest.Substring($c.Index + $c.Length); nl = $nl } }
    }
    @{ bom = $bom; has = $false; open = "---$nl"; fm = ''; close = "---$nl"; body = $text; nl = $nl }
}
function Get-HGLifeFmLines([string]$fm) {
    $l = New-Object System.Collections.Generic.List[string]
    if ($fm.Length -eq 0) { return , $l }
    $parts = [regex]::Split($fm, '\r?\n')
    $n = $parts.Count; if ($parts[$n - 1] -eq '') { $n-- }
    for ($i = 0; $i -lt $n; $i++) { $l.Add($parts[$i]) }
    , $l
}
function Get-HGLifeFmEntries($lines) {
    $list = New-Object System.Collections.ArrayList; $cur = $null
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $l = $lines[$i]
        if ($l -match '^([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*:(.*)$') { $cur = @{ key = $Matches[1]; start = $i; end = $i; inline = $Matches[2] }; [void]$list.Add($cur) }
        elseif ($cur -and ($l -match '^[ \t]+\S' -or $l -match '^-([ \t]|$)')) { $cur.end = $i }
        elseif ($l.Trim() -ne '') { $cur = $null }
    }
    , $list
}
function ConvertFrom-HGLifeScalar([string]$s) {
    $s = $s.Trim()
    if ($s -eq '' -or $s -eq '~' -or $s -eq 'null') { return $null }
    if ($s.StartsWith('"')) {
        $e = $s.LastIndexOf('"')
        if ($e -gt 0) {
            $inner = $s.Substring(1, $e - 1)
            return [regex]::Replace($inner, '\\(u[0-9a-fA-F]{4}|.)', [Text.RegularExpressions.MatchEvaluator] { param($m) $g = $m.Groups[1].Value; if ($g.Length -eq 5) { [string][char][Convert]::ToInt32($g.Substring(1), 16) } elseif ($g -ceq 'n') { "`n" } elseif ($g -ceq 't') { "`t" } else { $g } })
        }
    }
    if ($s.StartsWith("'")) { $e = $s.LastIndexOf("'"); if ($e -gt 0) { return $s.Substring(1, $e - 1).Replace("''", "'") } }
    $s = ($s -replace '\s+#.*$', '').Trim()
    if ($s -ceq 'true' -or $s -ceq 'True') { return $true }
    if ($s -ceq 'false' -or $s -ceq 'False') { return $false }
    if ($s -match '^-?\d{1,9}$') { return [int]$s }
    if ($s -match '^-?\d+\.\d+$') { return [double]::Parse($s, (Get-HGLifeInv)) }
    $s
}
function Get-HGLifeEntryValue($lines, $e) {
    $inl = $e.inline.Trim()
    if ($inl.StartsWith('[')) {
        $end = $inl.LastIndexOf(']'); if ($end -lt 0) { $end = $inl.Length }
        $inner = $inl.Substring(1, [Math]::Max(0, $end - 1))
        $items = New-Object System.Collections.ArrayList
        foreach ($m in [regex]::Matches($inner, '"(?:[^"\\]|\\.)*"|''(?:[^'']|'''')*''|[^,]+')) { $v = ConvertFrom-HGLifeScalar $m.Value; if ($null -ne $v -and "$v" -ne '') { [void]$items.Add($v) } }
        return @{ v = @($items.ToArray()) }
    }
    if ($inl -ne '' -and $inl -notmatch '^[|>]') { return @{ v = (ConvertFrom-HGLifeScalar $inl) } }
    if ($e.end -gt $e.start) {
        $items = New-Object System.Collections.ArrayList; $isList = $false; $txt = New-Object System.Collections.ArrayList
        for ($i = $e.start + 1; $i -le $e.end; $i++) {
            $l = $lines[$i]
            if ($l -match '^\s*-\s*(.*)$') { $isList = $true; $v = ConvertFrom-HGLifeScalar $Matches[1]; if ($null -ne $v -and "$v" -ne '') { [void]$items.Add($v) } }
            else { [void]$txt.Add($l.Trim()) }
        }
        if ($isList) { return @{ v = @($items.ToArray()) } }
        if ($inl -match '^[|>]') { return @{ v = ($txt -join $(if ($inl.StartsWith('|')) { "`n" } else { ' ' })) } }
    }
    @{ v = $null }
}
function Read-HGLifeFm([string]$text) {
    $sp = Split-HGLifeNote $text
    $lines = Get-HGLifeFmLines $sp.fm
    $out = [ordered]@{}
    $ents = Get-HGLifeFmEntries $lines
    foreach ($e in $ents) { $out[$e.key] = (Get-HGLifeEntryValue $lines $e).v }
    $out
}
function Format-HGLifeStr([string]$s) {
    $s = ($s -replace '[\x00-\x1F\x7F]', ' ').Trim()
    if ($s -match '^[A-Za-z][A-Za-z0-9 ,.()!?''/&+=-]*$' -and $s -notmatch '^(true|false|null|yes|no|on|off|y|n)$' -and -not $s.EndsWith(' ')) { return $s }
    '"' + $s.Replace('\', '\\').Replace('"', '\"') + '"'
}
function Format-HGLifeNum($v) {
    if ($v -is [int] -or $v -is [long] -or $v -is [int16] -or $v -is [byte]) { return "$v" }
    $d = [Math]::Round([double]$v, 2)
    if ($d -eq [Math]::Floor($d) -and [Math]::Abs($d) -lt 1e9) { return ([long]$d).ToString((Get-HGLifeInv)) }
    $d.ToString('0.##', (Get-HGLifeInv))
}
function ConvertTo-HGLifeYamlLines([string]$key, $v) {
    $o = New-Object System.Collections.Generic.List[string]
    if ($null -eq $v) { $o.Add("${key}:") }
    elseif ($v -is [bool]) { $o.Add("${key}: " + $(if ($v) { 'true' } else { 'false' })) }
    elseif (Test-HGLifeNum $v) { $o.Add("${key}: " + (Format-HGLifeNum $v)) }
    elseif ($v -is [array] -or $v -is [System.Collections.IList]) {
        $arr = @($v)
        if ($arr.Count -eq 0) { $o.Add("${key}: []") } else { $o.Add("${key}:"); foreach ($i in $arr) { $o.Add('  - ' + $(if (Test-HGLifeNum $i) { Format-HGLifeNum $i } else { Format-HGLifeStr "$i" })) } }
    }
    else { $o.Add("${key}: " + (Format-HGLifeStr "$v")) }
    , $o
}
# $updates: ordered key -> value (value $null = clear). Returns the new full text; body untouched except $appendLine.
function Set-HGLifeNoteText([string]$text, $updates, [string]$appendLine) {
    $sp = Split-HGLifeNote $text
    $lines = Get-HGLifeFmLines $sp.fm
    foreach ($k in @($updates.Keys)) {
        $new = ConvertTo-HGLifeYamlLines $k $updates[$k]
        $ents = Get-HGLifeFmEntries $lines; $ent = $null
        foreach ($x in $ents) { if ($x.key -eq $k) { $ent = $x; break } }
        if ($ent) { $lines.RemoveRange($ent.start, $ent.end - $ent.start + 1); $lines.InsertRange($ent.start, $new) }
        else { $at = $lines.Count; while ($at -gt 0 -and $lines[$at - 1].Trim() -eq '') { $at-- }; $lines.InsertRange($at, $new) }
    }
    $nl = $sp.nl
    $fm = ''; if ($lines.Count) { $fm = ($lines -join $nl) + $nl }
    $body = $sp.body
    if ($appendLine) {
        $item = '- ' + $appendLine
        $m = [regex]::Match($body, '(?m)^## Notes and ideas[^\r\n]*\r?\n')
        if ($m.Success) {
            $secStart = $m.Index + $m.Length
            $nx = [regex]::Match($body.Substring($secStart), '(?m)^#{1,2} ')
            $secEnd = if ($nx.Success) { $secStart + $nx.Index } else { $body.Length }
            $sec = $body.Substring($secStart, $secEnd - $secStart)
            $trim = $sec.TrimEnd("`r", "`n", ' ', "`t"); $tail = $sec.Substring($trim.Length)
            $lastNl = $trim.LastIndexOf("`n")
            if ($trim.Length -eq 0) { $trim = $item }
            elseif ($trim.Substring($lastNl + 1).Trim() -eq '-') { $trim = $trim.Substring(0, $lastNl + 1) + $item }   # fill the empty "-" placeholder
            else { $trim = $trim + $nl + $item }
            if (-not $tail) { $tail = $nl }
            $body = $body.Substring(0, $secStart) + $trim + $tail + $body.Substring($secEnd)
        } else {
            if ($body.Length -and -not $body.EndsWith("`n")) { $body += $nl }
            $body += $item + $nl
        }
    }
    if (-not $sp.has) { return $sp.bom + "---$nl" + $fm + "---$nl" + $body }
    $sp.bom + $sp.open + $fm + $sp.close + $body
}

# ---------- template ----------
function Get-HGLifeIsoWeek([datetime]$d) { $thu = $d.Date.AddDays(3 - (([int]$d.DayOfWeek + 6) % 7)); @($thu.Year, [int]([Math]::Floor(($thu.DayOfYear - 1) / 7) + 1)) }
function Convert-HGLifeMoment([string]$fmt, [datetime]$d) {
    $ci = [Globalization.CultureInfo]::GetCultureInfo('en-US')
    [regex]::Replace($fmt, '\[([^\]]*)\]|YYYY|GGGG|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|HH|mm|ss|WW|W', [Text.RegularExpressions.MatchEvaluator] {
        param($m)
        if ($m.Groups[1].Success) { return $m.Groups[1].Value }
        switch -CaseSensitive ($m.Value) {
            'YYYY' { $d.ToString('yyyy', $ci) } 'GGGG' { "$((Get-HGLifeIsoWeek $d)[0])" } 'YY' { $d.ToString('yy', $ci) }
            'MMMM' { $d.ToString('MMMM', $ci) } 'MMM' { $d.ToString('MMM', $ci) } 'MM' { $d.ToString('MM', $ci) } 'M' { "$($d.Month)" }
            'Do' { $n = $d.Day; $sfx = if ($n % 100 -in 11, 12, 13) { 'th' } elseif ($n % 10 -eq 1) { 'st' } elseif ($n % 10 -eq 2) { 'nd' } elseif ($n % 10 -eq 3) { 'rd' } else { 'th' }; "$n$sfx" }
            'DD' { $d.ToString('dd', $ci) } 'D' { "$($d.Day)" } 'dddd' { $d.ToString('dddd', $ci) } 'ddd' { $d.ToString('ddd', $ci) }
            'HH' { $d.ToString('HH', $ci) } 'mm' { $d.ToString('mm', $ci) } 'ss' { $d.ToString('ss', $ci) }
            'WW' { '{0:00}' -f (Get-HGLifeIsoWeek $d)[1] } 'W' { "$((Get-HGLifeIsoWeek $d)[1])" }
            default { $m.Value }
        }
    })
}
function New-HGLifeNoteText([string]$date) {
    $d = [datetime]::ParseExact($date, 'yyyy-MM-dd', (Get-HGLifeInv))
    $tp = Join-Path (Get-HGLifeVault) 'Templates\Daily Note.md'
    $t = $null; try { if ([IO.File]::Exists($tp)) { $t = [IO.File]::ReadAllText($tp, [Text.Encoding]::UTF8) } } catch { }
    if (-not $t) { $t = "---`ndate: {{date}}`ntags: [daily]`n---`n# {{date:dddd, MMMM D}}`n`n## Notes and ideas (dump anything here)`n-`n" }
    if ($t.Length -and $t[0] -eq [char]0xFEFF) { $t = $t.Substring(1) }
    $now = Get-Date
    [regex]::Replace($t, '\{\{\s*(date|time|title)(?::([^}]*))?\s*\}\}', [Text.RegularExpressions.MatchEvaluator] {
        param($m)
        $kind = $m.Groups[1].Value; $f = $m.Groups[2].Value
        if ($kind -eq 'title') { return $date }
        if ($kind -eq 'time') { if (-not $f) { $f = 'HH:mm' }; return (Convert-HGLifeMoment $f $now) }
        if (-not $f) { return $date }
        Convert-HGLifeMoment $f $d
    })
}

# ---------- locking + atomic save ----------
function Invoke-HGLifeLocked([scriptblock]$sb) {
    $mx = New-Object Threading.Mutex($false, 'Local\HarisGiftLifeWrite'); $got = $false
    try {
        try { $got = $mx.WaitOne(10000) } catch [Threading.AbandonedMutexException] { $got = $true }
        if (-not $got) { throw 'Life data is busy, try again in a moment.' }
        & $sb
    } finally { if ($got) { try { $mx.ReleaseMutex() } catch { } }; $mx.Dispose() }
}
function Save-HGLifeText([string]$path, [string]$text) {
    $dir = Split-Path -Parent $path
    if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
    if (Get-Command Save-HGFileAtomic -ErrorAction SilentlyContinue) { Save-HGFileAtomic $path $text; return }
    $tmp = "$path.tmp-$PID"
    [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [NullString]::Value) } else { [IO.File]::Move($tmp, $path) }
}
function Read-HGLifeText([string]$path) {
    if (-not [IO.File]::Exists($path)) { return $null }
    for ($i = 0; $i -lt 4; $i++) { try { return [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) } catch [IO.FileNotFoundException] { return $null } catch { Start-Sleep -Milliseconds 60 } }
    [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
}
function Step-HGLifeVersion { $State.LifeVersion = [long]$State.LifeVersion + 1 }

# ---------- notes ----------
# props of one daily note (only known schema props, non-empty), cached by file time
function Get-HGLifeNoteProps([string]$date) {
    $p = Get-HGLifeNotePath $date
    $fi = New-Object IO.FileInfo($p)
    if (-not $fi.Exists) { return $null }
    $k = "life-note|$date"; $e = $State.Cache[$k]
    if ($e -and $e.T -eq $fi.LastWriteTimeUtc.Ticks -and $e.L -eq $fi.Length) { return $e.V }
    $fm = Read-HGLifeFm (Read-HGLifeText $p)
    $props = [ordered]@{}
    foreach ($key in (Get-HGLifeSchema).Keys) {
        if (-not $fm.Contains($key)) { continue }
        $v = $fm[$key]
        if ($key -eq 'habits_done') { $props[$key] = @(@($v) | Where-Object { $null -ne $_ -and "$_" -ne '' } | ForEach-Object { "$_" }); continue }
        if ($null -eq $v -or ($v -is [string] -and $v -eq '')) { continue }
        $props[$key] = $v
    }
    $State.Cache[$k] = @{ T = $fi.LastWriteTimeUtc.Ticks; L = $fi.Length; V = $props }
    $props
}
function Get-HGLifeHabits {
    $s = Get-HGLifeSetting 'life.habits' $null
    $out = New-Object System.Collections.ArrayList
    if ($s -is [array] -and @($s).Count -gt 0) {
        foreach ($h in @($s)) {
            if ($h -is [string]) { $id = ($h.ToLower() -replace '[^a-z0-9]+', '-').Trim('-'); if ($id) { [void]$out.Add([ordered]@{ id = $id; name = $h }) } }
            elseif ($h -and $h.id) { [void]$out.Add([ordered]@{ id = "$($h.id)"; name = $(if ($h.name) { "$($h.name)" } else { "$($h.id)" }) }) }
        }
        if ($out.Count) { return $out.ToArray() }
    }
    $p = Join-Path (Get-HGLifeVault) '02 Areas\Health\Habits.md'
    $fi = New-Object IO.FileInfo($p)
    if ($fi.Exists) {
        $e = $State.Cache['life-habits']
        if ($e -and $e.T -eq $fi.LastWriteTimeUtc.Ticks) { return $e.V }
        $sp = Split-HGLifeNote (Read-HGLifeText $p); $lines = Get-HGLifeFmLines $sp.fm
        $ents = Get-HGLifeFmEntries $lines; $ent = $null
        foreach ($x in $ents) { if ($x.key -eq 'habits') { $ent = $x; break } }
        if ($ent) {
            $cur = $null
            for ($i = $ent.start + 1; $i -le $ent.end; $i++) {
                $l = $lines[$i]
                if ($l -match '^\s*-\s*\{(.*)\}\s*$') { $cur = [ordered]@{}; foreach ($kv in ($Matches[1] -split ',')) { if ($kv -match '^\s*(\w+)\s*:\s*(.*)$') { $cur[$Matches[1]] = ConvertFrom-HGLifeScalar $Matches[2] } }; [void]$out.Add($cur); $cur = $null }
                elseif ($l -match '^\s*-\s*(\w+)\s*:\s*(.*)$') { $cur = [ordered]@{}; $cur[$Matches[1]] = ConvertFrom-HGLifeScalar $Matches[2]; [void]$out.Add($cur) }
                elseif ($cur -and $l -match '^\s+(\w+)\s*:\s*(.*)$') { $cur[$Matches[1]] = ConvertFrom-HGLifeScalar $Matches[2] }
            }
        }
        $clean = @($out | Where-Object { $_.id -and "$($_.id)" -match '^[a-z0-9][a-z0-9-]{0,39}$' } | ForEach-Object { [ordered]@{ id = "$($_.id)"; name = $(if ($_.name) { "$($_.name)" } else { "$($_.id)" }) } })
        if ($clean.Count) { $State.Cache['life-habits'] = @{ T = $fi.LastWriteTimeUtc.Ticks; V = $clean }; return $clean }
    }
    @(@('water', 'Drink water'), @('workout', 'Workout'), @('read', 'Read 20 min'), @('code', 'Code 30 min'), @('sleep-by-1', 'Sleep by 1 AM'), @('no-phone-in-bed', 'No phone in bed') | ForEach-Object { [ordered]@{ id = $_[0]; name = $_[1] } })
}
function Get-HGLifeTodayObj([string]$date) {
    $props = Get-HGLifeNoteProps $date
    $exists = $null -ne $props
    if (-not $exists) { $props = [ordered]@{} }
    $done = @(); if ($props.Contains('habits_done')) { $done = @($props['habits_done']) }
    $habits = @(Get-HGLifeHabits | ForEach-Object { [ordered]@{ id = $_.id; name = $_.name; done = ($done -contains $_.id) } })
    [ordered]@{ ok = $true; date = $date; exists = $exists; props = $props; habits = $habits; note = "05 Daily/$date.md"; noteVersion = (Get-HGLifeFileVersion (Get-HGLifeNotePath $date)); version = [long]$State.LifeVersion }
}
# per-file version for ifVersion checks: "<utc ticks>-<length>", or "none" when the file does not exist yet
function Get-HGLifeFileVersion([string]$path) { $fi = New-Object IO.FileInfo($path); if ($fi.Exists) { "$($fi.LastWriteTimeUtc.Ticks)-$($fi.Length)" } else { 'none' } }
# rolling backup before every write: app\backups\life\<file name>\<time><ext>, newest 40 kept
function Backup-HGLifeFile([string]$path) {
    try {
        if (-not [IO.File]::Exists($path)) { return }
        $d = Join-Path $State.AppDir ('backups\life\' + [IO.Path]::GetFileName($path))
        if (-not [IO.Directory]::Exists($d)) { [void][IO.Directory]::CreateDirectory($d) }
        [IO.File]::Copy($path, (Join-Path $d ((Get-Date).ToString('yyyyMMdd-HHmmss-fff') + [IO.Path]::GetExtension($path))), $true)
        $old = @((New-Object IO.DirectoryInfo($d)).GetFiles() | Sort-Object Name)
        if ($old.Count -gt 40) { $old | Select-Object -First ($old.Count - 40) | ForEach-Object { Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction SilentlyContinue; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($_.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') } }
    } catch { Write-HGLifeLog "backup $path : $($_.Exception.Message)" }
}
# create the note from the template if missing (returns $true if it created it)
function Initialize-HGLifeNote([string]$date) {
    $p = Get-HGLifeNotePath $date
    if ([IO.File]::Exists($p)) { return $false }
    $made = Invoke-HGLifeLocked { if ([IO.File]::Exists($p)) { $false } else { Save-HGLifeText $p (New-HGLifeNoteText $date); $true } }
    if ($made) { Step-HGLifeVersion; Write-HGLifeLog "created daily note $date" }
    [bool]$made
}
# internal write (no validation): updates = ordered key->value
# returns 'ok', or 'conflict' when $ifVersion is given and the note changed since it was read
function Set-HGLifeProps([string]$date, $updates, [string]$appendLine, [string]$ifVersion = '') {
    $p = Get-HGLifeNotePath $date
    $res = Invoke-HGLifeLocked {
        if ($ifVersion -and (Get-HGLifeFileVersion $p) -ne $ifVersion) { 'conflict' }
        else {
            $t = Read-HGLifeText $p
            if ($null -eq $t) { $t = New-HGLifeNoteText $date }
            $n = Set-HGLifeNoteText $t $updates $appendLine
            if ($n -cne $t) { Backup-HGLifeFile $p; Save-HGLifeText $p $n }
            'ok'
        }
    }
    $State.Cache.Remove("life-note|$date")
    if ($res -eq 'ok') { Step-HGLifeVersion }
    "$res"
}

# ---------- validation ----------
function Test-HGLifeValue([string]$name, $v, $habitIds) {
    $sc = (Get-HGLifeSchema)[$name]
    if ($null -eq $v) { return @{ ok = $true; v = $null } }
    switch ($sc.t) {
        'int' { if ((Test-HGLifeNum $v) -and [Math]::Floor([double]$v) -eq [double]$v -and [double]$v -ge $sc.min -and [double]$v -le $sc.max) { return @{ ok = $true; v = [int]$v } }; return @{ ok = $false; e = "$name must be a whole number from $($sc.min) to $($sc.max)" } }
        'num' { if ((Test-HGLifeNum $v) -and [double]$v -ge $sc.min -and [double]$v -le $sc.max) { return @{ ok = $true; v = [Math]::Round([double]$v, 2) } }; return @{ ok = $false; e = "$name must be a number from $($sc.min) to $($sc.max)" } }
        'bool' { if ($v -is [bool]) { return @{ ok = $true; v = $v } }; return @{ ok = $false; e = "$name must be true or false" } }
        'text' {
            if ($v -isnot [string]) { return @{ ok = $false; e = "$name must be text" } }
            $s = ($v -replace '[\x00-\x1F\x7F]', ' ' -replace '\s+', ' ').Trim()
            if ($s.Length -gt $sc.max) { return @{ ok = $false; e = "$name is too long (max $($sc.max) characters)" } }
            if ($s -eq '') { return @{ ok = $true; v = $null } }
            return @{ ok = $true; v = $s }
        }
        'list' {
            if ($v -isnot [array]) { return @{ ok = $false; e = "$name must be a list of habit ids" } }
            $ids = New-Object System.Collections.ArrayList
            foreach ($i in @($v)) {
                if ($i -isnot [string] -or $i -notin $habitIds) { return @{ ok = $false; e = "Unknown habit: $i" } }
                if (-not $ids.Contains($i)) { [void]$ids.Add($i) }
            }
            return @{ ok = $true; v = @($ids.ToArray()) }
        }
    }
    @{ ok = $false; e = "Unknown property: $name" }
}
function Invoke-HGLifeLog($body) {
    if (-not (Test-HGLifeOn)) { return [ordered]@{ ok = $false; disabled = $true; message = 'Life tracking is off in Settings.'; code = 403 } }
    if (-not $body -or $body -isnot [System.Management.Automation.PSCustomObject]) { return [ordered]@{ ok = $false; message = 'Nothing to log.'; code = 400 } }
    foreach ($p in $body.PSObject.Properties) { if ($p.Name -notin 'date', 'set', 'habitsDone', 'append', 'ifVersion') { return [ordered]@{ ok = $false; message = "Unknown field: $($p.Name)"; code = 400 } } }
    $date = Get-HGLifeToday0
    if ($null -ne $body.date) { if ($body.date -isnot [string] -or -not (Test-HGLifeDate $body.date)) { return [ordered]@{ ok = $false; message = 'date must be YYYY-MM-DD'; code = 400 } }; $date = $body.date }
    $schema = Get-HGLifeSchema; $habitIds = @(Get-HGLifeHabits | ForEach-Object { $_.id })
    $upd = [ordered]@{}
    if ($null -ne $body.set) {
        if ($body.set -isnot [System.Management.Automation.PSCustomObject]) { return [ordered]@{ ok = $false; message = 'set must be an object'; code = 400 } }
        foreach ($p in $body.set.PSObject.Properties) {
            if (-not $schema.Contains($p.Name)) { return [ordered]@{ ok = $false; message = "Unknown property: $($p.Name)"; code = 400 } }
            $r = Test-HGLifeValue $p.Name $p.Value $habitIds
            if (-not $r.ok) { return [ordered]@{ ok = $false; message = $r.e; code = 400 } }
            $upd[$p.Name] = $r.v
        }
    }
    if ($null -ne $body.habitsDone) {
        $r = Test-HGLifeValue 'habits_done' @($body.habitsDone) $habitIds
        if ($body.habitsDone -isnot [array]) { $r = @{ ok = $false; e = 'habitsDone must be a list of habit ids' } }
        if (-not $r.ok) { return [ordered]@{ ok = $false; message = $r.e; code = 400 } }
        $upd['habits_done'] = $r.v
    }
    $app = $null
    if ($null -ne $body.append) {
        if ($body.append -isnot [string]) { return [ordered]@{ ok = $false; message = 'append must be text'; code = 400 } }
        $app = ($body.append -replace '[\x00-\x1F\x7F]', ' ' -replace '\s+', ' ').Trim()
        if ($app.Length -gt 500) { return [ordered]@{ ok = $false; message = 'append is too long (max 500 characters)'; code = 400 } }
    }
    if ($upd.Count -eq 0 -and -not $app) { return [ordered]@{ ok = $false; message = 'Nothing to log.'; code = 400 } }
    $ifv = ''
    if ($null -ne $body.ifVersion) { if ($body.ifVersion -isnot [string] -or $body.ifVersion -notmatch '^(none|\d{1,20}-\d{1,12})$') { return [ordered]@{ ok = $false; message = 'ifVersion must be the noteVersion from GET /api/life/today'; code = 400 } }; $ifv = $body.ifVersion }
    $res = $null
    try { $res = Set-HGLifeProps $date $upd $app $ifv } catch { Write-HGLifeLog "log $date : $($_.Exception.Message)"; return [ordered]@{ ok = $false; message = "Couldn't save the note. $($_.Exception.Message)"; code = 500 } }
    $o = Get-HGLifeTodayObj $date
    if ($res -eq 'conflict') { $o.ok = $false; $o['conflict'] = $true; $o['message'] = 'The note changed since you opened it. Here is the latest; try again.'; $o['code'] = 409 }
    $o
}
function Get-HGLifeRange($ctx) {
    $days = 30; $q = "$($ctx.Request.QueryString['days'])"
    if ($q) { $n = 0; if (-not [int]::TryParse($q, [ref]$n) -or $n -lt 1 -or $n -gt 400) { return [ordered]@{ ok = $false; message = 'days must be 1 to 400'; code = 400 } }; $days = $n }
    $today = (Get-Date).Date
    $list = New-Object System.Collections.ArrayList
    for ($i = $days - 1; $i -ge 0; $i--) {
        $d = $today.AddDays(-$i).ToString('yyyy-MM-dd')
        $p = Get-HGLifeNoteProps $d
        [void]$list.Add([ordered]@{ date = $d; exists = ($null -ne $p); props = $(if ($p) { $p } else { [ordered]@{} }) })
    }
    [ordered]@{ ok = $true; from = $today.AddDays(1 - $days).ToString('yyyy-MM-dd'); to = $today.ToString('yyyy-MM-dd'); days = @($list.ToArray()); version = [long]$State.LifeVersion }
}

# ---------- car ----------
function Format-HGLifeCell($v) { ("$v" -replace '[\x00-\x1F\x7F]', ' ' -replace '\s+', ' ').Trim().Replace('|', '\|') }
function Invoke-HGLifeCar($body) {
    if (-not (Test-HGLifeOn)) { return [ordered]@{ ok = $false; disabled = $true; message = 'Life tracking is off in Settings.'; code = 403 } }
    if (-not $body -or $body.kind -notin 'maintenance', 'coding' -or $body.row -isnot [System.Management.Automation.PSCustomObject]) { return [ordered]@{ ok = $false; message = 'Send { kind: "maintenance" or "coding", row: {...} }'; code = 400 } }
    foreach ($p in $body.PSObject.Properties) { if ($p.Name -notin 'kind', 'row', 'ifVersion') { return [ordered]@{ ok = $false; message = "Unknown field: $($p.Name)"; code = 400 } } }
    $ifv = ''
    if ($null -ne $body.ifVersion) { if ($body.ifVersion -isnot [string] -or $body.ifVersion -notmatch '^(none|\d{1,20}-\d{1,12})$') { return [ordered]@{ ok = $false; message = 'ifVersion must be the version from GET /api/life/car'; code = 400 } }; $ifv = $body.ifVersion }
    $r = $body.row
    foreach ($p in $r.PSObject.Properties) { if ($p.Name -notin 'date', 'mileage', 'what', 'cost', 'notes') { return [ordered]@{ ok = $false; message = "Unknown field: row.$($p.Name)"; code = 400 } } }
    $date = Get-HGLifeToday0
    if ($null -ne $r.date) { if ($r.date -isnot [string] -or -not (Test-HGLifeDate $r.date)) { return [ordered]@{ ok = $false; message = 'row.date must be YYYY-MM-DD'; code = 400 } }; $date = $r.date }
    $mi = ''
    if ($null -ne $r.mileage) { if (-not (Test-HGLifeNum $r.mileage) -or [double]$r.mileage -lt 0 -or [double]$r.mileage -gt 2000000 -or [Math]::Floor([double]$r.mileage) -ne [double]$r.mileage) { return [ordered]@{ ok = $false; message = 'row.mileage must be a whole number'; code = 400 } }; $mi = "$([long]$r.mileage)" }
    if ($r.what -isnot [string] -or -not $r.what.Trim()) { return [ordered]@{ ok = $false; message = 'row.what is needed (what was done)'; code = 400 } }
    $what = Format-HGLifeCell $r.what; if ($what.Length -gt 120) { return [ordered]@{ ok = $false; message = 'row.what is too long (max 120)'; code = 400 } }
    $cost = ''
    if ($null -ne $r.cost) { if (-not (Test-HGLifeNum $r.cost) -or [double]$r.cost -lt 0 -or [double]$r.cost -gt 1000000) { return [ordered]@{ ok = $false; message = 'row.cost must be a number'; code = 400 } }; $cost = ([double]$r.cost).ToString('0.00', (Get-HGLifeInv)) }
    $notes = ''
    if ($null -ne $r.notes) { if ($r.notes -isnot [string]) { return [ordered]@{ ok = $false; message = 'row.notes must be text'; code = 400 } }; $notes = Format-HGLifeCell $r.notes; if ($notes.Length -gt 300) { return [ordered]@{ ok = $false; message = 'row.notes is too long (max 300)'; code = 400 } } }
    $name = if ($body.kind -eq 'coding') { 'Coding log.md' } else { 'Maintenance log.md' }
    $path = Join-Path (Get-HGLifeVault) "02 Areas\Car\$name"
    $row = "| $date | $mi | $what | $cost | $notes |"
    $res = $null
    try {
        $res = Invoke-HGLifeLocked {
            if ($ifv -and (Get-HGLifeFileVersion $path) -ne $ifv) { return 'conflict' }
            $t = Read-HGLifeText $path
            if ($null -eq $t) {
                $title = if ($body.kind -eq 'coding') { 'Coding log' } else { 'Maintenance log' }
                $t = "---`ntags: [car, log]`narea: Car`n---`n# $title`n`nMy car. PC Manager adds rows here, or add them by hand. Newest at the bottom. See [[Car]].`n`n| Date | Mileage | What | Cost | Notes |`n|---|---|---|---|---|`n"
            }
            $nl = "`n"; if ($t.Contains("`r`n")) { $nl = "`r`n" }
            $h = [regex]::Match($t, '(?m)^\|\s*Date\s*\|\s*Mileage\s*\|\s*What\s*\|\s*Cost\s*\|\s*Notes\s*\|[^\r\n]*\r?\n')
            if ($h.Success) {
                $pos = $h.Index + $h.Length
                while ($pos -lt $t.Length) {
                    $e = $t.IndexOf("`n", $pos); $line = if ($e -lt 0) { $t.Substring($pos) } else { $t.Substring($pos, $e - $pos) }
                    if (-not $line.TrimStart().StartsWith('|')) { break }
                    if ($e -lt 0) { $t += $nl; $pos = $t.Length; break }
                    $pos = $e + 1
                }
                $t = $t.Substring(0, $pos) + $row + $nl + $t.Substring($pos)
            } else {
                if (-not $t.EndsWith("`n")) { $t += $nl }
                $t += $nl + '| Date | Mileage | What | Cost | Notes |' + $nl + '|---|---|---|---|---|' + $nl + $row + $nl
            }
            Backup-HGLifeFile $path
            Save-HGLifeText $path $t
            'ok'
        }
    } catch { return [ordered]@{ ok = $false; message = "Couldn't save the car log. $($_.Exception.Message)"; code = 500 } }
    if ("$res" -eq 'conflict') { $c = Get-HGLifeCarLog $body.kind; return [ordered]@{ ok = $false; conflict = $true; message = 'The car log changed since you opened it. Here is the latest; try again.'; log = $c; code = 409 } }
    Step-HGLifeVersion
    [ordered]@{ ok = $true; kind = "$($body.kind)"; file = "02 Areas/Car/$name"; version = (Get-HGLifeFileVersion $path); row = [ordered]@{ date = $date; mileage = $(if ($mi) { [long]$mi } else { $null }); what = $r.what.Trim(); cost = $(if ($cost) { [double]$cost } else { $null }); notes = $(if ($null -ne $r.notes) { "$($r.notes)".Trim() } else { '' }) } }
}
# GET /api/life/car -> both logs: { file, version, rows (newest first, max 100) }
function Get-HGLifeCarLog([string]$kind) {
    $name = if ($kind -eq 'coding') { 'Coding log.md' } else { 'Maintenance log.md' }
    $path = Join-Path (Get-HGLifeVault) "02 Areas\Car\$name"
    $rows = New-Object System.Collections.ArrayList
    $t = Read-HGLifeText $path
    if ($t) {
        $h = [regex]::Match($t, '(?m)^\|\s*Date\s*\|\s*Mileage\s*\|\s*What\s*\|\s*Cost\s*\|\s*Notes\s*\|[^\r\n]*\r?\n')
        if ($h.Success) {
            foreach ($line in ($t.Substring($h.Index + $h.Length) -split '\r?\n')) {
                if (-not $line.TrimStart().StartsWith('|')) { break }
                if ($line -match '^\s*\|[\s:|-]*$') { continue }
                $cells = @([regex]::Split($line.Trim().Trim('|'), '(?<!\\)\|') | ForEach-Object { $_.Trim().Replace('\|', '|') })
                if ($cells.Count -lt 3 -or -not ($cells -join '')) { continue }
                $mi = $null; $n = 0L; if ([long]::TryParse(($cells[1] -replace '[, ]', ''), [ref]$n)) { $mi = $n }
                $c = $null; $x = 0.0; if ($cells.Count -gt 3 -and [double]::TryParse(($cells[3] -replace '[$, ]', ''), [Globalization.NumberStyles]::Float, (Get-HGLifeInv), [ref]$x)) { $c = $x }
                [void]$rows.Add([ordered]@{ date = $cells[0]; mileage = $mi; what = $cells[2]; cost = $c; notes = $(if ($cells.Count -gt 4) { $cells[4] } else { '' }) })
            }
        }
    }
    $arr = @($rows.ToArray()); [array]::Reverse($arr)
    [ordered]@{ kind = $(if ($kind -eq 'coding') { 'coding' } else { 'maintenance' }); file = "02 Areas/Car/$name"; exists = ($null -ne $t); version = (Get-HGLifeFileVersion $path); rows = @($arr | Select-Object -First 100) }
}

# ---------- money ----------
function Get-HGLifeMoney($ctx) {
    $months = 3; $q = "$($ctx.Request.QueryString['months'])"
    if ($q) { $n = 0; if (-not [int]::TryParse($q, [ref]$n) -or $n -lt 1 -or $n -gt 36) { return [ordered]@{ ok = $false; message = 'months must be 1 to 36'; code = 400 } }; $months = $n }
    $dir = Join-Path (Get-HGLifeVault) '02 Areas\Money\Transactions'
    $first = (Get-Date -Day 1).Date
    $out = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $months; $i++) {
        $m = $first.AddMonths(-$i).ToString('yyyy-MM')
        $f = Join-Path $dir "$m.csv"
        $fi = New-Object IO.FileInfo($f)
        $o = [ordered]@{ month = $m; exists = $fi.Exists; spent = 0.0; income = 0.0; net = 0.0; count = 0; categories = @() }
        if ($fi.Exists) {
            $k = "life-money|$m"; $e = $State.Cache[$k]
            if ($e -and $e.T -eq $fi.LastWriteTimeUtc.Ticks -and $e.L -eq $fi.Length) { $o = $e.V }
            else {
                $cats = @{}
                $rows = @(); try { $rows = @((Read-HGLifeText $f) -split "\r?\n" | Where-Object { $_.Trim() } | ConvertFrom-Csv) } catch { }
                foreach ($r in $rows) {
                    $a = 0.0
                    if (-not [double]::TryParse("$($r.amount)", [Globalization.NumberStyles]::Float, (Get-HGLifeInv), [ref]$a)) { continue }
                    $c = "$($r.category)".Trim(); if (-not $c) { $c = 'Other' }
                    if (-not $cats.ContainsKey($c)) { $cats[$c] = [ordered]@{ category = $c; spent = 0.0; income = 0.0; count = 0 } }
                    if ($a -lt 0) { $cats[$c].spent += - $a; $o.spent += - $a } else { $cats[$c].income += $a; $o.income += $a }
                    $cats[$c].count++; $o.count++
                }
                foreach ($c in $cats.Values) { $c.spent = [Math]::Round($c.spent, 2); $c.income = [Math]::Round($c.income, 2) }
                $o.categories = @($cats.Values | Sort-Object { - $_.spent }, { $_.category })
                $o.spent = [Math]::Round($o.spent, 2); $o.income = [Math]::Round($o.income, 2); $o.net = [Math]::Round($o.income - $o.spent, 2)
                $State.Cache[$k] = @{ T = $fi.LastWriteTimeUtc.Ticks; L = $fi.Length; V = $o }
            }
        }
        [void]$out.Add($o)
    }
    # budgets (02 Areas\Money\budgets.csv: category,monthly_budget) and the "at this pace" month-end projection
    $budgets = Get-HGLifeBudgets
    $overD = [double](Get-HGLifeSetting 'life.money.overDollars' 20); $overP = [double](Get-HGLifeSetting 'life.money.overPct' 10)
    $isOver = { param($spent, $budget) $null -ne $budget -and $budget -gt 0 -and ($spent - $budget) -ge $overD -and (($spent - $budget) / $budget * 100) -ge $overP }
    $now = Get-Date; $dim = [DateTime]::DaysInMonth($now.Year, $now.Month); $pace = $dim / [double]$now.Day
    $res = New-Object System.Collections.ArrayList
    foreach ($o in $out) {
        $cur = $o.month -eq $now.ToString('yyyy-MM')
        $cats = New-Object System.Collections.ArrayList; $seen = @{}
        foreach ($c in $o.categories) {
            $b = $budgets[$c.category]; $seen[$c.category] = 1
            $x = [ordered]@{ category = $c.category; spent = $c.spent; income = $c.income; count = $c.count; budget = $b; left = $(if ($null -ne $b) { [Math]::Round($b - $c.spent, 2) } else { $null }); over = [bool](& $isOver $c.spent $b) }
            if ($cur) { $pj = [Math]::Round($c.spent * $pace, 2); $x['projected'] = $pj; $x['projectedOver'] = [bool](& $isOver $pj $b) }
            [void]$cats.Add($x)
        }
        foreach ($k in ($budgets.Keys | Sort-Object)) {
            if ($seen.ContainsKey($k)) { continue }
            $x = [ordered]@{ category = $k; spent = 0.0; income = 0.0; count = 0; budget = $budgets[$k]; left = $budgets[$k]; over = $false }
            if ($cur) { $x['projected'] = 0.0; $x['projectedOver'] = $false }
            [void]$cats.Add($x)
        }
        $tb = $null; if ($budgets.Count) { $tb = [Math]::Round([double]($budgets.Values | Measure-Object -Sum).Sum, 2) }
        $m = [ordered]@{ month = $o.month; exists = $o.exists; spent = $o.spent; income = $o.income; net = $o.net; count = $o.count; budget = $tb; over = [bool](& $isOver $o.spent $tb); categories = @($cats.ToArray()) }
        if ($cur) { $m['daysElapsed'] = $now.Day; $m['daysInMonth'] = $dim; $m['projectedSpent'] = [Math]::Round($o.spent * $pace, 2); $m['projectedOver'] = [bool](& $isOver $m.projectedSpent $tb) }
        [void]$res.Add($m)
    }
    [ordered]@{ ok = $true; currency = "$(Get-HGLifeSetting 'energy.currency' '$')"; sign = 'amount < 0 is money out (spent), > 0 is money in'; overRule = [ordered]@{ dollars = $overD; percent = $overP }; months = @($res.ToArray()); version = [long]$State.LifeVersion }
}
function Get-HGLifeBudgets {
    $f = Join-Path (Get-HGLifeVault) '02 Areas\Money\budgets.csv'
    $fi = New-Object IO.FileInfo($f); $b = @{}
    if (-not $fi.Exists) { return $b }
    $e = $State.Cache['life-budgets']
    if ($e -and $e.T -eq $fi.LastWriteTimeUtc.Ticks -and $e.L -eq $fi.Length) { return $e.V }
    try {
        foreach ($r in @((Read-HGLifeText $f) -split "\r?\n" | Where-Object { $_.Trim() -and -not $_.TrimStart().StartsWith('#') } | ConvertFrom-Csv)) {
            $c = "$($r.category)".Trim(); $v = 0.0
            if ($c -and [double]::TryParse(("$($r.monthly_budget)" -replace '[$, ]', ''), [Globalization.NumberStyles]::Float, (Get-HGLifeInv), [ref]$v) -and $v -gt 0) { $b[$c] = [Math]::Round($v, 2) }
        }
    } catch { }
    $State.Cache['life-budgets'] = @{ T = $fi.LastWriteTimeUtc.Ticks; L = $fi.Length; V = $b }
    $b
}

# ---------- imports ----------
function Get-HGLifeImportsDir { Join-Path (Get-HGLifeVault) '00 Inbox\Imports' }
function Get-HGLifeImportKind([string]$name) {
    $n = $name.ToLower()
    if ($n -match '^health-push-.*\.json$') { return 'health-push' }
    if ($n -match '^export(\s*\(\d+\))?\.(zip|xml)$' -or $n -match 'apple.?health|health.?export') { return 'apple-health' }
    if ($n -match '\.csv$') { return 'bank-csv' }
    if ($n -match '^(streaming_?history|streaminghistory)' -and $n -match '\.json$') { return 'spotify' }
    if ($n -match '\.zip$' -and $n -match 'spotify|my_spotify') { return 'spotify' }
    'unknown'
}
function Test-HGLifeImportFile([IO.FileInfo]$f) { -not ($f.Name.StartsWith('.') -or $f.Name -ieq 'README.md' -or $f.Name -match '\.(crdownload|part|partial|tmp|download)$' -or $f.Name -match '^~\$' -or ($f.Attributes -band [IO.FileAttributes]::Hidden)) }
function Get-HGLifeImportProc { $p = $State.LifeImportProc; if ($p) { try { if (-not $p.HasExited) { return $p } } catch { } }; $null }
function Get-HGLifeImports {
    $dir = Get-HGLifeImportsDir
    $waiting = @(); $done = @()
    $last = $null; try { $last = Read-HGJsonFile (Join-Path (Get-HGLifeImpDir) 'state\last-run.json') } catch { }
    $stat = @{}; if ($last -and $last.files) { foreach ($x in @($last.files)) { $stat["$($x.name)"] = $x } }
    if ([IO.Directory]::Exists($dir)) {
        $waiting = @((New-Object IO.DirectoryInfo($dir)).GetFiles() | Where-Object { Test-HGLifeImportFile $_ } | Sort-Object LastWriteTime | ForEach-Object {
                $s = $stat[$_.Name]
                [ordered]@{ name = $_.Name; kind = (Get-HGLifeImportKind $_.Name); sizeKB = [Math]::Round($_.Length / 1KB, 1); modified = $_.LastWriteTime.ToString('s'); status = $(if ($s) { "$($s.status)" } else { 'waiting' }); message = $(if ($s) { "$($s.message)" } else { $null }) } })
        $dd = Join-Path $dir 'Done'
        if ([IO.Directory]::Exists($dd)) {
            $done = @((New-Object IO.DirectoryInfo($dd)).GetFiles() | Where-Object { Test-HGLifeImportFile $_ } | Sort-Object LastWriteTime -Descending | Select-Object -First 50 | ForEach-Object {
                    [ordered]@{ name = $_.Name; kind = (Get-HGLifeImportKind ($_.Name -replace '^\d{8}-\d{6}_', '')); sizeKB = [Math]::Round($_.Length / 1KB, 1); processed = $_.LastWriteTime.ToString('s'); status = 'done' } })
        }
    }
    $en = Get-HGLifeSetting 'life.imports.enabled' $true
    $run = [bool](Get-HGLifeImportProc)
    $prog = $null; if ($run) { try { $prog = Read-HGJsonFile (Join-Path (Get-HGLifeImpDir) 'state\progress.json') } catch { } }
    [ordered]@{ ok = $true; enabled = -not ($en -is [bool] -and -not $en); auto = $true; running = $run; progress = $prog; folder = $dir; waiting = $waiting; done = $done; plan = (Get-HGLifeImportPlan); lastRun = $last; version = [long]$State.LifeVersion }
}
function Start-HGLifeImport([int]$waitMs = 45000, [string]$reason = 'manual', [string]$cmd = 'run --json') {
    $en = Get-HGLifeSetting 'life.imports.enabled' $true
    if (($en -is [bool] -and -not $en) -or -not (Test-HGLifeOn)) { return [ordered]@{ ok = $false; disabled = $true; message = 'Imports are off in Settings.'; code = 403 } }
    if (Get-HGLifeImportProc) { return [ordered]@{ ok = $true; state = 'running'; message = 'Already importing.' } }
    $imp = Get-HGLifeImpDir
    $py = Join-Path $imp '.venv\Scripts\python.exe'; $script = Join-Path $imp 'run_importers.py'
    if (-not (Test-Path -LiteralPath $py) -or -not (Test-Path -LiteralPath $script)) { return [ordered]@{ ok = $false; message = 'The importers are not installed (Developer\AI\Life-Importers).'; code = 500 } }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $py; $psi.Arguments = '"' + $script + '" ' + $cmd + ' --vault "' + (Get-HGLifeVault) + '"'
    $psi.WorkingDirectory = $imp; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $psi.EnvironmentVariables['PYTHONIOENCODING'] = 'utf-8'; $psi.EnvironmentVariables['PYTHONDONTWRITEBYTECODE'] = '1'
    $p = [System.Diagnostics.Process]::Start($psi)
    $State.LifeImportProc = $p
    $State.LifeImportOut = $p.StandardOutput.ReadToEndAsync(); $State.LifeImportErr = $p.StandardError.ReadToEndAsync()
    Write-HGLifeLog "import started ($reason) pid $($p.Id)"
    if (-not $p.WaitForExit($waitMs)) { return [ordered]@{ ok = $true; state = 'running'; message = 'Working on it in the background. Check back in a bit.' } }
    $p.WaitForExit()
    $out = ''; try { $out = $State.LifeImportOut.Result } catch { }
    $err = ''; try { $err = $State.LifeImportErr.Result } catch { }
    $State.LifeImportProc = $null
    Step-HGLifeVersion
    $j = Get-HGLastJson $out
    if ($p.ExitCode -ne 0 -and -not $j) { $et = "$err" -replace '\s+', ' '; if ($et.Length -gt 400) { $et = $et.Substring($et.Length - 400) }; Write-HGLifeLog "import exit $($p.ExitCode): $et"; return [ordered]@{ ok = $false; state = 'error'; message = 'The importer stopped with an error. Details are in server.log.'; code = 500 } }
    Write-HGLifeLog "import done ($reason): $(if ($j) { $j.summary } else { 'no summary' })"
    if ($j -and $j.cmd -eq 'apply' -and -not $j.ok) { return [ordered]@{ ok = $false; state = 'done'; message = "$($j.summary)"; result = $j; code = 409 } }
    [ordered]@{ ok = $true; state = 'done'; result = $j }
}
function Get-HGLifeImportPlan {
    $d = Join-Path (Get-HGLifeImpDir) 'state\plans'
    if (-not [IO.Directory]::Exists($d)) { return $null }
    $f = (New-Object IO.DirectoryInfo($d)).GetFiles('*.json') | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $f) { return $null }
    $pl = Read-HGJsonFile $f.FullName
    if ($pl -and $pl.expires -and [datetime]$pl.expires -gt (Get-Date)) { return $pl }
    $null
}

# ---------- weekly ----------
function Get-HGLifeWeekly {
    $dir = Join-Path (Get-HGLifeVault) '05 Daily\Weekly'
    $f = $null
    if ([IO.Directory]::Exists($dir)) { $f = (New-Object IO.DirectoryInfo($dir)).GetFiles('*.md') | Where-Object { $_.Name -match '^\d{4}-W\d{2}\.md$' } | Sort-Object Name -Descending | Select-Object -First 1 }
    if (-not $f) { return [ordered]@{ ok = $true; available = $false; message = 'No weekly note yet. The first one shows up Sunday evening.' } }
    $k = 'life-weekly'; $e = $State.Cache[$k]
    if ($e -and $e.N -eq $f.FullName -and $e.T -eq $f.LastWriteTimeUtc.Ticks) { return $e.V }
    $text = Read-HGLifeText $f.FullName
    $sp = Split-HGLifeNote $text
    $props = Read-HGLifeFm $text
    $bodyText = $sp.body; if ($bodyText.Length -gt 20000) { $bodyText = $bodyText.Substring(0, 20000) }
    $v = [ordered]@{ ok = $true; available = $true; path = "05 Daily/Weekly/$($f.Name)"; week = $f.BaseName; modified = $f.LastWriteTime.ToString('s'); props = $props; text = $bodyText }
    $State.Cache[$k] = @{ N = $f.FullName; T = $f.LastWriteTimeUtc.Ticks; V = $v }
    $v
}

# ---------- version (cheap change counter) ----------
function Get-HGLifeSignature {
    $v = Get-HGLifeVault
    $sb = New-Object System.Text.StringBuilder
    foreach ($d in @('05 Daily', '05 Daily\Weekly', '02 Areas\Money\Transactions', '00 Inbox\Imports', '00 Inbox\Imports\Done')) {
        $di = New-Object IO.DirectoryInfo((Join-Path $v $d))
        if (-not $di.Exists) { [void]$sb.Append("$d|-;"); continue }
        foreach ($f in $di.EnumerateFiles()) { [void]$sb.Append($f.Name).Append('|').Append($f.LastWriteTimeUtc.Ticks).Append('|').Append($f.Length).Append(';') }
    }
    foreach ($f in @('02 Areas\Health\Habits.md', '02 Areas\Car\Maintenance log.md', '02 Areas\Car\Coding log.md')) {
        $fi = New-Object IO.FileInfo((Join-Path $v $f)); if ($fi.Exists) { [void]$sb.Append($f).Append('|').Append($fi.LastWriteTimeUtc.Ticks).Append(';') }
    }
    $s = New-Object IO.FileInfo((Join-Path $State.AppDir 'settings.json')); if ($s.Exists) { [void]$sb.Append('s|').Append($s.LastWriteTimeUtc.Ticks) }
    [void]$sb.Append('|d').Append((Get-HGLifeToday0))
    $sb.ToString()
}
function Update-HGLifeVersion([double]$minSec = 1) {
    $at = $State.LifeSigAt
    if ($at -and ([DateTime]::UtcNow - $at).TotalSeconds -lt $minSec) { return }
    $State.LifeSigAt = [DateTime]::UtcNow
    $sig = Get-HGLifeSignature
    if ($null -eq $State.LifeVersion) { $State.LifeVersion = [long]1 }
    if ($State.LifeSig -and $State.LifeSig -ne $sig) { Step-HGLifeVersion }
    $State.LifeSig = $sig
}

# ---------- automatic fill: gaming minutes from PC Manager's sessions (no titles) ----------
function Get-HGLifeGamingByDay {
    $byDay = @{}
    $s = $null; try { $s = Read-HGJsonFile (Get-HGTelePath 'sessions.json') } catch { }
    foreach ($x in @($s)) {
        if (-not $x -or -not $x.start) { continue }
        $dt = [DateTimeOffset]::MinValue
        if (-not [DateTimeOffset]::TryParse("$($x.start)", (Get-HGLifeInv), [Globalization.DateTimeStyles]::None, [ref]$dt)) { continue }
        $k = $dt.LocalDateTime.ToString('yyyy-MM-dd'); $byDay[$k] = [double]$byDay[$k] + [double]$x.durationMin
    }
    $live = $null; try { $live = Read-HGJsonFile (Get-HGTelePath 'live.json') } catch { }
    if ($live -and $live.session -and $live.session.active -and $live.session.start) {
        $dt = [DateTimeOffset]::MinValue
        if ([DateTimeOffset]::TryParse("$($live.session.start)", (Get-HGLifeInv), [Globalization.DateTimeStyles]::None, [ref]$dt)) { $k = $dt.LocalDateTime.ToString('yyyy-MM-dd'); $byDay[$k] = [double]$byDay[$k] + [double]$live.session.minutes }
    }
    $byDay
}
function Update-HGLifeAutoFill {
    if (-not (Test-HGLifeOn)) { return }
    $stateFile = Join-Path $State.AppDir 'cache\life-auto.json'
    $rec = @{}; try { $j = Read-HGJsonFile $stateFile; if ($j) { foreach ($p in $j.PSObject.Properties) { $rec[$p.Name] = $p.Value } } } catch { }
    $byDay = Get-HGLifeGamingByDay
    $changed = $false
    foreach ($d in @((Get-Date).AddDays(-1).ToString('yyyy-MM-dd'), (Get-HGLifeToday0))) {
        $mins = [int][Math]::Round([double]$byDay[$d])
        if ($mins -le 0) { continue }
        $props = Get-HGLifeNoteProps $d
        if ($null -eq $props) { continue }
        $cur = $props['gaming_minutes']; $key = "$d|gaming_minutes"
        if ($null -ne $cur -and -not (Test-HGLifeNum $cur)) { continue }
        $mine = $rec.ContainsKey($key) -and $null -ne $cur -and [double]$cur -eq [double]$rec[$key]
        if (($null -eq $cur -or $mine) -and ($null -eq $cur -or [int]$cur -ne $mins)) {
            [void](Set-HGLifeProps $d ([ordered]@{ gaming_minutes = $mins }) $null)
            $rec[$key] = $mins; $changed = $true
        }
    }
    if ($changed) {
        $keep = [ordered]@{}; $cut = (Get-Date).AddDays(-14).ToString('yyyy-MM-dd')
        foreach ($k in ($rec.Keys | Sort-Object)) { if ($k.Substring(0, 10) -ge $cut) { $keep[$k] = $rec[$k] } }
        try { Save-HGLifeText $stateFile (ConvertTo-Json -InputObject $keep -Compress) } catch { }
    }
}

# ---------- routing ----------
function Invoke-HGExtraRouteLife($ctx, $method, $ep, $body) {
    if (-not $ep.StartsWith('life/')) { return $false }
    $sub = $ep.Substring(5)
    $r = $null
    if ($method -eq 'GET') {
        switch ($sub) {
            'today' {
                $d = "$($ctx.Request.QueryString['date'])"
                if ($d) { if (-not (Test-HGLifeDate $d)) { $r = [ordered]@{ ok = $false; message = 'date must be YYYY-MM-DD'; code = 400 }; break } }
                else { $d = Get-HGLifeToday0; if (Test-HGLifeOn) { try { [void](Initialize-HGLifeNote $d) } catch { Write-HGLifeLog "create today: $($_.Exception.Message)" } } }
                $r = Get-HGLifeTodayObj $d
            }
            'range' { $r = Get-HGLifeRange $ctx }
            'money' { $r = Get-HGLifeMoney $ctx }
            'imports' { $r = Get-HGLifeImports }
            'car' { $r = [ordered]@{ ok = $true; maintenance = (Get-HGLifeCarLog 'maintenance'); coding = (Get-HGLifeCarLog 'coding'); version = [long]$State.LifeVersion } }
            'weekly/latest' { $r = Get-HGLifeWeekly }
            'version' { if (-not $State.LifeMonitor) { Update-HGLifeVersion 1 }; if ($null -eq $State.LifeVersion) { $State.LifeVersion = [long]1 }; $d = Get-HGLifeToday0; $r = [ordered]@{ ok = $true; version = [long]$State.LifeVersion; date = $d; todayExists = [IO.File]::Exists((Get-HGLifeNotePath $d)); importing = [bool](Get-HGLifeImportProc) } }
        }
    } elseif ($method -eq 'POST') {
        switch ($sub) {
            'log' { $r = Invoke-HGLifeLog $body }
            'car' { $r = Invoke-HGLifeCar $body }
            'imports/run' { $r = Start-HGLifeImport 45000 'manual' 'run --json' }
            'imports/plan' { $r = Start-HGLifeImport 45000 'plan' 'plan --json' }
            'imports/apply' {
                $pid0 = $null; if ($body -and $body.planId -is [string] -and $body.planId -match '^[0-9a-f]{12}$') { $pid0 = $body.planId }
                if (-not $pid0) { $r = [ordered]@{ ok = $false; message = 'Send { planId } from /api/life/imports/plan'; code = 400 } } else { $r = Start-HGLifeImport 45000 'apply' ('apply --plan ' + $pid0 + ' --json') }
            }
        }
    }
    if ($null -eq $r) { return $false }
    $code = 200
    if ($r -is [System.Collections.IDictionary] -and $r.Contains('code')) { $code = [int]$r['code']; $r.Remove('code') }
    Send-HGJson $ctx $r $code
    $true
}
'@
. ([scriptblock]::Create($HGLifeCore))

# Background loop: own runspace, one copy per user session (named mutex), helper mode only.
if ((Get-Variable -Name Helper -ValueOnly -ErrorAction SilentlyContinue) -and -not $State.LifeMonitor) {
    try {
        $hgLifeDeps = ''
        foreach ($fn in 'Write-HGLog', 'Save-HGFileAtomic', 'Read-HGJsonFile', 'Get-HGTelePath', 'Get-HGSettings', 'Get-HGSettingsPath', 'Get-HGLastJson') {
            $c = Get-Command $fn -CommandType Function -ErrorAction SilentlyContinue
            if ($c) { $hgLifeDeps += "function $fn {`n$($c.Definition)`n}`n" }
        }
        $hgLifeRs = [runspacefactory]::CreateRunspace(); $hgLifeRs.ApartmentState = 'STA'; $hgLifeRs.Open()
        $hgLifeRs.SessionStateProxy.SetVariable('State', $State)
        $hgLifePs = [powershell]::Create(); $hgLifePs.Runspace = $hgLifeRs
        [void]$hgLifePs.AddScript($hgLifeDeps + $HGLifeCore + @'

$mx = New-Object Threading.Mutex($false, 'Local\HarisGift-LifeAuto')
if (-not $mx.WaitOne(0)) { return }
$State.LifeMonitor = $true
$tick = 0; $lastDay = ''; $seen = @{}; $skip = @{}
Start-Sleep -Seconds 5
while ($true) {
    try { Update-HGLifeVersion 0 } catch { }
    try {
        $today = Get-HGLifeToday0
        if ($today -ne $lastDay -or ($tick % 30) -eq 0) {
            if (Test-HGLifeOn) { try { [void](Initialize-HGLifeNote $today) } catch { Write-HGLifeLog "auto create: $($_.Exception.Message)" } }
            $lastDay = $today
        }
        if (($tick % 30) -eq 1) { try { Update-HGLifeAutoFill } catch { Write-HGLifeLog "auto fill: $($_.Exception.Message)" } }
        if (($tick % 3) -eq 2) {
            # auto-import: a file must keep the same size and time for 10 s (and open for reading) before it is processed
            $en = Get-HGLifeSetting 'life.imports.enabled' $true
            $dir = Get-HGLifeImportsDir
            if ((Test-HGLifeOn) -and -not ($en -is [bool] -and -not $en) -and [IO.Directory]::Exists($dir) -and -not (Get-HGLifeImportProc)) {
                $ready = $false; $now = [DateTime]::UtcNow; $names = @{}
                foreach ($f in (New-Object IO.DirectoryInfo($dir)).GetFiles()) {
                    if (-not (Test-HGLifeImportFile $f)) { continue }
                    $sig = "$($f.Length)|$($f.LastWriteTimeUtc.Ticks)"; $names[$f.Name] = 1
                    if ($skip[$f.Name] -eq $sig) { continue }
                    $s = $seen[$f.Name]
                    if (-not $s -or $s.sig -ne $sig) { $seen[$f.Name] = @{ sig = $sig; since = $now }; continue }
                    if (($now - $s.since).TotalSeconds -lt 10) { continue }
                    $open = $false; try { $fs = [IO.File]::Open($f.FullName, 'Open', 'Read', 'Read'); $fs.Dispose(); $open = $true } catch { }
                    if ($open) { $ready = $true }
                }
                foreach ($k in @($seen.Keys)) { if (-not $names.ContainsKey($k)) { $seen.Remove($k); $skip.Remove($k) } }
                if ($ready) {
                    $r = Start-HGLifeImport 1800000 'auto' 'run --auto --json'
                    # anything still in the drop folder afterwards (unknown type, failed) is skipped until it changes
                    foreach ($f in (New-Object IO.DirectoryInfo($dir)).GetFiles()) { if (Test-HGLifeImportFile $f) { $skip[$f.Name] = "$($f.Length)|$($f.LastWriteTimeUtc.Ticks)" } }
                }
            }
        }
    } catch { try { Write-HGLifeLog "monitor: $($_.Exception.Message)" } catch { } }
    $tick++
    Start-Sleep -Seconds 2
}
'@)
        $State.LifeMonitorHandle = @{ PS = $hgLifePs; Handle = $hgLifePs.BeginInvoke() }
        Write-HGLog 'life monitor started'
    } catch { Write-HGLog "life monitor: $($_.Exception.Message)" }
}
