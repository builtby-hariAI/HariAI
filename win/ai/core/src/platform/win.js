// Built by Hari - MIT License
'use strict';
const { execFile, spawn } = require('node:child_process');
const { walkFind, RUNNABLE } = require('./common');
const { listInstalledApps, resolveApp } = require('./apps');

const run = (file, args, env) => new Promise((resolve, reject) => {
  execFile(file, args, { windowsHide: true, timeout: 30000, env: { ...process.env, ...env }, cwd: process.env.SystemRoot || undefined },
    (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim())));
});
const ps = (script, env) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], env);

const TRASH_SCRIPT = `
Add-Type -AssemblyName Microsoft.VisualBasic
$p = $env:HARI_P
if (Test-Path -LiteralPath $p -PathType Container) {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
} else {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
}`;

/**
 * Restore from the Recycle Bin by ORIGINAL path. Matches the bin item whose original folder equals the target's folder and whose
 * name equals the target's name (the bin shows names without extension when "hide extensions" is on, so the extension of the stored
 * item is compared too). If several match, the most recently deleted one is restored. Refuses to overwrite an existing target.
 */
const RESTORE_SCRIPT = `
$t = $env:HARI_P
if (Test-Path -LiteralPath $t) { throw 'target already exists' }
$sh = New-Object -ComObject Shell.Application
$bin = $sh.NameSpace(10)
$leaf = Split-Path $t -Leaf
$dir = (Split-Path $t -Parent).TrimEnd('\\')
$base = [IO.Path]::GetFileNameWithoutExtension($leaf)
$ext = [IO.Path]::GetExtension($leaf)
$match = @($bin.Items() | Where-Object {
  $loc = ([string]$bin.GetDetailsOf($_, 1)).TrimEnd('\\')
  ($loc -ieq $dir) -and (($_.Name -ieq $leaf) -or (($_.Name -ieq $base) -and ([IO.Path]::GetExtension([string]$_.Path) -ieq $ext)))
})
if ($match.Count -eq 0) { throw 'not in Recycle Bin' }
$item = $match | Sort-Object { try { [datetime]$_.ExtendedProperty('System.Recycle.DateDeleted') } catch { [datetime]::MinValue } } | Select-Object -Last 1
$verb = $item.Verbs() | Where-Object { ($_.Name -replace '&','') -match 'Restore|Undelete' } | Select-Object -First 1
if (-not $verb) { throw 'no restore verb' }
$verb.DoIt()
for ($i = 0; $i -lt 20; $i++) { if (Test-Path -LiteralPath $t) { break }; Start-Sleep -Milliseconds 250 }
if (-not (Test-Path -LiteralPath $t)) { throw 'restore failed' }`;

const FRONT_SCRIPT = `
Add-Type @'
using System; using System.Runtime.InteropServices;
public class HariFg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); }
'@
$pid2 = 0
[void][HariFg]::GetWindowThreadProcessId([HariFg]::GetForegroundWindow(), [ref]$pid2)
(Get-Process -Id $pid2).ProcessName`;

/** Windows adapter. All methods are overridable for tests. */
function createWinPlatform(overrides = {}) {
  return {
    id: 'win',
    /** Resolves the name against the installed-apps list, then launches that shortcut: no cmd, no shell, no arguments. */
    async openApp(name) {
      const app = resolveApp(name, (overrides.listApps || listInstalledApps)());
      const launch = overrides.launch || ((file) => new Promise((resolve, reject) => {
        // explorer opens the .lnk exactly like a double-click; the path comes from our own list, never from the model.
        const p = spawn('explorer.exe', [file], { shell: false, windowsHide: true, detached: true, stdio: 'ignore' });
        p.once('error', reject); p.unref(); setTimeout(resolve, 150);
      }));
      await launch(app.file);
      return { undo: null }; // cannot know if it was already running
    },
    async openFile(p) {
      if (RUNNABLE.test(p)) throw new Error('refusing to launch executable/script files');
      await run('explorer.exe', [p]).catch(() => { /* explorer returns 1 on success */ });
    },
    async frontmostApp() { return ps(FRONT_SCRIPT); },
    async findFiles(o) { return walkFind(o); },
    trash: {
      async moveToTrash(p) { await ps(TRASH_SCRIPT, { HARI_P: p }); return { handle: null }; },
      async restore(p) { await ps(RESTORE_SCRIPT, { HARI_P: p }); },
    },
    ...overrides,
  };
}
module.exports = { createWinPlatform };
