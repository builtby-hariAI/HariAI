# Built by Hari - MIT License
# wiki-lint.ps1: offline health check for the AI wiki (Karpathy "lint" pass).
# Lists broken [[links]], orphan wiki pages and pages missing from index.md,
# then writes "10 Wiki\lint-report.md" for you and your local AI to read.
# Run in the VS Code terminal from the {{AI_NAME}} folder:
#   powershell -ExecutionPolicy Bypass -File "10 Wiki/tools/wiki-lint.ps1"
# Read only: it changes nothing except lint-report.md.

$ErrorActionPreference = 'Stop'
$wikiRoot  = Split-Path -Parent $PSScriptRoot          # ...\10 Wiki
$vaultRoot = Split-Path -Parent $wikiRoot              # ...\Notes
$pagesDir  = Join-Path $wikiRoot 'wiki'
$indexPath = Join-Path $wikiRoot 'index.md'
$report    = Join-Path $wikiRoot 'lint-report.md'

# Every note name in the vault (links can point anywhere in the vault)
$allFiles = Get-ChildItem -Path $vaultRoot -Recurse -File |
    Where-Object { $_.FullName -notmatch '\\\.(obsidian|continue|git)\\' }
$names = @{}
foreach ($f in $allFiles) {
    $names[$f.BaseName.ToLower()] = $true
    $names[$f.Name.ToLower()] = $true
}

function Get-Links([string]$text) {
    $out = @()
    foreach ($m in [regex]::Matches($text, '\[\[([^\]]+)\]\]')) {
        $t = $m.Groups[1].Value.Split('|')[0].Split('#')[0].Trim()
        if ($t) { $out += ($t -replace '^.*/', '') }
    }
    return $out
}

$wikiPages = Get-ChildItem -Path $pagesDir -Recurse -Filter *.md | Where-Object { $_.Name -ne 'README.md' }
$scan = @($wikiPages) + @(Get-Item $indexPath)
$broken = @(); $inbound = @{}
foreach ($p in $scan) {
    $text = [IO.File]::ReadAllText($p.FullName)
    $text = [regex]::Replace($text, '(?s)```.*?```', '')   # ignore links inside code blocks
    $text = [regex]::Replace($text, '`[^`\n]*`', '')         # and inside inline code
    foreach ($l in (Get-Links $text)) {
        $key = $l.ToLower()
        if (-not $names.ContainsKey($key) -and -not $names.ContainsKey("$key.md")) {
            $broken += "- ``[[$l]]`` in ``$($p.Name)``"
        }
        if ($p.BaseName -ne $l) { $inbound[$key] = $true }
    }
}

$indexText = [IO.File]::ReadAllText($indexPath).ToLower()
$orphans = @(); $notInIndex = @()
foreach ($p in $wikiPages) {
    $k = $p.BaseName.ToLower()
    if (-not $inbound.ContainsKey($k)) { $orphans += "- [[$($p.BaseName)]]" }
    if (-not $indexText.Contains("[[$k")) { $notInIndex += "- [[$($p.BaseName)]]" }
}

$rawCount = (Get-ChildItem -Path (Join-Path $wikiRoot 'raw') -Recurse -File | Where-Object { $_.Name -ne 'README.md' }).Count
$none = '- none'
$lines = @(
    '---', 'type: report', 'summary: "Automatic health check of the wiki: broken links, orphan pages and pages missing from the index."', 'tags: [wiki, lint]', '---',
    '# Wiki lint report',
    "Made $(Get-Date -Format 'yyyy-MM-dd HH:mm') by tools/wiki-lint.ps1. Wiki pages: $($wikiPages.Count). Raw sources: $rawCount.",
    'Next: ask your local AI `/Wiki lint` to check contradictions and missing citations, and to suggest fixes.',
    '', "## Broken links ($($broken.Count))"
) + $(if ($broken) { $broken } else { $none }) + @(
    '', "## Orphan pages, nothing links to them ($($orphans.Count))"
) + $(if ($orphans) { $orphans } else { $none }) + @(
    '', "## Pages missing from index.md ($($notInIndex.Count))"
) + $(if ($notInIndex) { $notInIndex } else { $none })

[IO.File]::WriteAllText($report, ($lines -join "`n") + "`n", (New-Object Text.UTF8Encoding $false))
Write-Host "Lint report written: $report"
Write-Host "Broken links: $($broken.Count)  Orphans: $($orphans.Count)  Missing from index: $($notInIndex.Count)"
