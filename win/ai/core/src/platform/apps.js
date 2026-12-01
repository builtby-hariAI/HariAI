// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/**
 * open_app never runs model text. The name is looked up in the installed-apps list (Start Menu shortcuts and App Paths-style
 * entries the user can see), and only the file found there is launched, with no arguments and no shell.
 * Shells, script hosts and system tools are refused even when they are installed.
 */
const DENY = new Set([
  'cmd', 'command', 'commandprompt', 'powershell', 'powershellise', 'windowspowershell', 'pwsh', 'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32',
  'regedit', 'reg', 'wmic', 'bash', 'wsl', 'sh', 'certutil', 'bitsadmin', 'msiexec', 'schtasks', 'sc', 'net', 'net1', 'taskkill', 'tasklist', 'shutdown',
  'mmc', 'msc', 'conhost', 'windowsterminal', 'terminal', 'wt', 'python', 'pythonw', 'node', 'java', 'javaw', 'cmstp', 'installutil', 'msbuild',
  'forfiles', 'pcalua', 'explorer', 'runas', 'runonce', 'control', 'taskmgr', 'diskpart', 'format', 'cipher', 'takeown', 'icacls', 'attrib', 'curl', 'ssh',
]);
const DENY_WORDS = /powershell|command prompt|windows terminal|script host|registry editor|task scheduler/i;

const norm = (s) => String(s).toLowerCase().replace(/\.(exe|lnk|com|bat|cmd)$/i, '').replace(/[^a-z0-9]+/g, '');

function startMenuRoots(env = process.env) {
  const roots = [];
  if (env.ProgramData) roots.push(path.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  if (env.APPDATA) roots.push(path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  return roots;
}

/** Installed apps = Start Menu shortcuts (.lnk), bounded walk, no symlinks. @returns {{name:string, file:string}[]} */
function listInstalledApps({ env = process.env, roots = startMenuRoots(env), readdir = fs.readdirSync, maxEntries = 5000 } = {}) {
  const out = []; let seen = 0;
  const stack = roots.map((r) => [r, 0]);
  while (stack.length) {
    const [dir, depth] = stack.pop();
    let ents;
    try { ents = readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (++seen > maxEntries) return out;
      if (e.isSymbolicLink && e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) stack.push([full, depth + 1]); } else if (/\.lnk$/i.test(e.name)) out.push({ name: e.name.replace(/\.lnk$/i, ''), file: full });
    }
  }
  return out;
}

/** True when the name (or the matched shortcut) is a shell, script host or system tool. */
const isDenied = (name) => DENY.has(norm(name)) || DENY_WORDS.test(String(name));

/**
 * @param {string} query what the model asked for
 * @param {{name:string,file:string}[]} apps installed-apps list
 * @returns {{name:string,file:string}}
 */
function resolveApp(query, apps) {
  const q = String(query || '').trim();
  if (!q || q.length > 80 || /[\\/:"'<>|&;%^`$*?\0\r\n]/.test(q)) throw new Error('that is not an app name');
  if (isDenied(q)) throw new Error('this kind of program is not allowed');
  const n = norm(q);
  if (!n) throw new Error('that is not an app name');
  const ok = apps.filter((a) => !isDenied(a.name));
  const exact = ok.filter((a) => norm(a.name) === n);
  const pick = exact.length ? exact : ok.filter((a) => norm(a.name).startsWith(n));
  const hits = pick.length ? pick : ok.filter((a) => norm(a.name).includes(n));
  const names = [...new Set(hits.map((h) => h.name))];
  if (!names.length) throw new Error('no installed app with that name');
  if (names.length > 1 && !exact.length) throw new Error(`more than one app matches (${names.slice(0, 4).join(', ')}); use the full name`);
  return hits[0];
}

module.exports = { listInstalledApps, resolveApp, isDenied, DENY };
