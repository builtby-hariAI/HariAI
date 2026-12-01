// Built by Hari - MIT License
'use strict';
// Build-time licence gate + notices file for HariAI (win/).
//   node scripts/third-party-notices.js            writes legal/THIRD-PARTY-NOTICES.txt (shown in Settings > About > Licenses and shipped in the app)
//   node scripts/third-party-notices.js --check    checks only
// FAILS (exit 1) when anything that ships in the app is GPL / AGPL / non-commercial (NC) / UNLICENSED / unknown, or when a path that must
// never ship is in the bundled tree (kokoro-js, phonemizer, eSpeak NG, F5-TTS, wake-word models, any nested node_modules in our own folders).
// LGPL is not a failure but is listed as a warning (needs a notice and a replaceable library).
// What "ships" = production dependencies of package.json (resolved through node_modules, exactly what electron-builder packs)
// + the folders in electron-builder.yml `files` + the vendored kit. Components downloaded later on the user's PC are listed separately
// and are not part of the installer.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'legal', 'THIRD-PARTY-NOTICES.txt');

const BAD = [/(^|[^L])A?GPL/i, /\bAGPL/i, /(^|[-_ .])NC([-_ .]|$)/i, /non[- ]?commercial/i, /^UNLICENSED$/i, /^UNKNOWN$/i, /^SEE LICENSE/i, /^NONE$/i];
const NEVER_SHIP_NAMES = /(^|[\\/])(kokoro-js|phonemizer|espeak[\w-]*|sharp|onnxruntime-node|f5-?tts|openwakeword|wakeword)([\\/]|\.|$)|\.ppn$/i;
const OWN_DIRS = ['electron', 'ai', 'services', 'ui', 'locales', 'vendor', 'phone'];

/** SPDX-ish expression -> {ok, lgpl, reason}. "A OR B" is fine if either side is; "A AND B" needs both. */
function judge(expr) {
  const e = String(expr || '').trim().replace(/^\(|\)$/g, '');
  if (!e) return { ok: false, reason: 'no licence declared' };
  if (/\sOR\s/i.test(e)) { const parts = e.split(/\s+OR\s+/i).map(judge); return parts.some((p) => p.ok) ? { ok: true, lgpl: parts.every((p) => p.lgpl) } : parts[0]; }
  if (/\sAND\s/i.test(e)) { const parts = e.split(/\s+AND\s+/i).map(judge); const bad = parts.find((p) => !p.ok); return bad || { ok: true, lgpl: parts.some((p) => p.lgpl) }; }
  if (/^\(?\s*LGPL/i.test(e) || /^LGPL/i.test(e)) return { ok: true, lgpl: true };
  for (const re of BAD) if (re.test(e)) return { ok: false, reason: `licence "${e}" is not allowed in the app` };
  return { ok: true };
}

function licenceOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && pkg.license.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type || l).join(' OR ');
  return '';
}

function findPkgDir(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const p = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(p, 'package.json'))) return p;
    const up = path.dirname(dir); if (up === dir) return null; dir = up;
  }
}

/** Production dependency closure (dependencies + optionalDependencies that are installed on this machine). */
function collect(rootDir = ROOT) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const seen = new Map(); const missing = [];
  const queue = Object.keys(rootPkg.dependencies || {}).map((n) => [n, rootDir, false]);
  while (queue.length) {
    const [name, from, optional] = queue.shift();
    const dir = findPkgDir(name, from);
    if (!dir) { if (!optional) missing.push(name); continue; }
    if (seen.has(dir)) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    seen.set(dir, { name: pkg.name || name, version: pkg.version, licence: licenceOf(pkg), dir, repo: typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository && pkg.repository.url) || pkg.homepage || '' });
    for (const d of Object.keys(pkg.dependencies || {})) queue.push([d, dir, false]);
    for (const d of Object.keys(pkg.optionalDependencies || {})) queue.push([d, dir, true]);
  }
  return { list: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)), missing };
}

function licenceText(dir) {
  const f = fs.readdirSync(dir).find((n) => /^(licen[sc]e|copying|notice)(\.(md|txt))?$/i.test(n));
  if (!f) return '';
  try { return fs.readFileSync(path.join(dir, f), 'utf8').trim().slice(0, 12000); } catch { return ''; }
}

/** Names that must never be in what we ship: walks OUR folders only (not node_modules of dependencies). */
function scanTree(rootDir = ROOT) {
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > 8) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      const rel = path.relative(rootDir, full);
      if (e.name === 'node_modules') { hits.push(`${rel}: a node_modules folder inside our own code would be packaged`); continue; }
      if (e.name === 'test') continue;                       // never packaged ("!**/test/**")
      if (NEVER_SHIP_NAMES.test(e.name)) hits.push(`${rel}: must never ship (GPL / non-commercial component)`);
      if (e.isDirectory()) walk(full, depth + 1);
    }
  };
  for (const d of OWN_DIRS) walk(path.join(rootDir, d), 0);
  const yml = path.join(rootDir, 'electron-builder.yml');
  if (fs.existsSync(yml)) for (const l of fs.readFileSync(yml, 'utf8').split('\n')) if (/^\s*-\s*(from|"?[^#]*)/.test(l) && NEVER_SHIP_NAMES.test(l.replace(/#.*/, ''))) hits.push(`electron-builder.yml: ${l.trim()}`);
  return hits;
}

const OTHER = [
  ['Electron and Chromium', 'MIT and many others (see LICENSES.chromium.html next to the app)', 'electronjs.org'],
  ['Inter (font)', 'SIL OFL 1.1 (vendor/hari-app-kit/ui/theme/fonts/OFL-Inter.txt)', 'rsms.me/inter'],
  ['hari-app-kit (vendored UI, updater, face)', 'MIT, Built by Hari', 'github.com/builtby-hariAI'],
];
const ON_DEMAND = [
  ['whisper.cpp (speech recognition engine)', 'MIT', 'github.com/ggml-org/whisper.cpp', 'downloaded on request, verified by SHA-256, stored in your app data folder'],
  ['Whisper models (ggml)', 'MIT', 'huggingface.co/ggerganov/whisper.cpp', 'downloaded on request'],
  ['Kokoro-82M voice model (ONNX)', 'Apache-2.0', 'huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX', 'only if you install the natural voice'],
  ['kokoro-js', 'Apache-2.0', 'npmjs.com/package/kokoro-js', 'only if you install the natural voice; installed by npm on your PC, never part of the installer'],
  ['eSpeak NG (inside the phonemizer package used by kokoro-js)', 'GPL-3.0', 'github.com/espeak-ng/espeak-ng', 'only if you install the natural voice. It runs as a separate program on your PC; it is not part of HariAI and is not linked into it'],
];

function render(list) {
  const L = [];
  L.push('HariAI third-party notices', 'HariAI itself: MIT License, Built by Hari.', '',
    'Generated at build time by scripts/third-party-notices.js from the packages that are bundled in this app.', '');
  L.push('== Always in the app ==', '');
  for (const [n, l, s] of OTHER) L.push(`${n}\n  Licence: ${l}\n  Source: ${s}`, '');
  L.push('== npm packages in the app ==', '');
  for (const p of list) {
    L.push(`${p.name} ${p.version}\n  Licence: ${p.licence}${p.repo ? `\n  Source: ${p.repo}` : ''}`);
    const txt = licenceText(p.dir); if (txt) L.push('', txt.split('\n').map((x) => '  ' + x).join('\n'));
    L.push('');
  }
  L.push('== Optional downloads (NOT in the installer; fetched on your PC only when you ask) ==', '');
  for (const [n, l, s, w] of ON_DEMAND) L.push(`${n}\n  Licence: ${l}\n  Source: ${s}\n  Note: ${w}`, '');
  return L.join('\n');
}

function run({ rootDir = ROOT, check = false, write = true } = {}) {
  const { list, missing } = collect(rootDir);
  const problems = [...scanTree(rootDir)]; const warnings = [];
  for (const m of missing) problems.push(`${m}: dependency is not installed (run npm ci first), so its licence cannot be checked`);
  for (const p of list) {
    const j = judge(p.licence);
    if (!j.ok) problems.push(`${p.name}@${p.version}: ${j.reason}`);
    else if (j.lgpl) warnings.push(`${p.name}@${p.version}: LGPL, needs the notice and a replaceable library`);
  }
  if (!problems.length && write && !check) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, render(list)); }
  return { ok: problems.length === 0, problems, warnings, count: list.length, out: OUT };
}

module.exports = { judge, licenceOf, collect, scanTree, render, run, OUT };

if (require.main === module) {
  const r = run({ check: process.argv.includes('--check') });
  for (const w of r.warnings) console.warn('warning: ' + w);
  if (!r.ok) { console.error('LICENCE CHECK FAILED:\n  ' + r.problems.join('\n  ')); process.exit(1); }
  console.log(`licence check passed: ${r.count} bundled packages${process.argv.includes('--check') ? '' : '; wrote ' + path.relative(ROOT, r.out)}`);
}
