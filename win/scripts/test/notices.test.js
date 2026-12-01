// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { judge, run, collect } = require('../third-party-notices');

test('judge: MIT/Apache/ISC/BSD/OFL pass; GPL, AGPL, NC, UNLICENSED, unknown and empty fail; LGPL passes with a flag', () => {
  for (const ok of ['MIT', 'Apache-2.0', 'ISC', 'BSD-3-Clause', '0BSD', 'OFL-1.1', 'MIT OR GPL-3.0', '(MIT OR CC0-1.0)', 'Apache-2.0 AND MIT', 'BlueOak-1.0.0']) assert.equal(judge(ok).ok, true, ok);
  for (const bad of ['GPL-3.0', 'GPL-2.0-only', 'AGPL-3.0-or-later', 'GPL-3.0-or-later', 'CC-BY-NC-4.0', 'CC-BY-NC-SA-4.0', 'UNLICENSED', 'UNKNOWN', 'SEE LICENSE IN LICENSE.txt', '', undefined, 'MIT AND GPL-3.0', 'Non-Commercial']) assert.equal(judge(bad).ok, false, String(bad));
  assert.deepEqual([judge('LGPL-3.0-or-later').ok, judge('LGPL-3.0-or-later').lgpl], [true, true]);
  assert.equal(judge('Apache-2.0 AND LGPL-3.0-or-later').lgpl, true);
});

function fakeApp(deps) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-notice-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0', dependencies: Object.fromEntries(Object.keys(deps).map((d) => [d, '1.0.0'])) }));
  for (const [name, lic] of Object.entries(deps)) {
    const d = path.join(root, 'node_modules', name); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name, version: '1.0.0', license: lic }));
    fs.writeFileSync(path.join(d, 'LICENSE'), `${name} licence text`);
  }
  for (const d of ['electron', 'ai', 'services', 'ui', 'locales', 'vendor', 'phone']) fs.mkdirSync(path.join(root, d), { recursive: true });
  return root;
}

test('the build gate fails on a GPL / NC / UNLICENSED dependency, and on a missing (uncheckable) one', () => {
  for (const lic of ['GPL-3.0', 'AGPL-3.0', 'CC-BY-NC-4.0', 'UNLICENSED']) {
    const root = fakeApp({ fine: 'MIT', evil: lic });
    try { const r = run({ rootDir: root, write: false }); assert.equal(r.ok, false, lic); assert.match(r.problems.join('\n'), /evil@1\.0\.0/); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
  const root = fakeApp({ fine: 'MIT' });
  try {
    assert.equal(run({ rootDir: root, write: false }).ok, true);
    fs.rmSync(path.join(root, 'node_modules', 'fine'), { recursive: true });
    const r = run({ rootDir: root, write: false }); assert.equal(r.ok, false); assert.match(r.problems.join(' '), /not installed/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the build gate fails when kokoro-js, phonemizer, eSpeak, F5-TTS or a wake-word model is in the bundled tree, or a nested node_modules', () => {
  for (const bad of [['ai', 'voice', 'node_modules'], ['vendor', 'kokoro-js'], ['ui', 'phonemizer'], ['ai', 'espeak-ng-data'], ['ai', 'F5-TTS'], ['ai', 'openwakeword'], ['ai', 'hey-hari.ppn']]) {
    const root = fakeApp({ fine: 'MIT' });
    try {
      const p = path.join(root, ...bad); fs.mkdirSync(bad[bad.length - 1].includes('.') ? path.dirname(p) : p, { recursive: true }); if (bad[bad.length - 1].includes('.')) fs.writeFileSync(p, '');
      const r = run({ rootDir: root, write: false }); assert.equal(r.ok, false, bad.join('/'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('the real HariAI tree passes the gate and the notices file lists packages with their licence text and the optional downloads separately', () => {
  const win = path.join(__dirname, '..', '..');
  const r = run({ rootDir: win, write: false });
  assert.deepEqual(r.problems, []);
  assert.ok(r.count >= 3, 'electron-updater and its dependencies are counted');
  const { render } = require('../third-party-notices');
  const txt = render(collect(win).list);
  assert.match(txt, /electron-updater/); assert.match(txt, /Optional downloads \(NOT in the installer/);
  assert.match(txt, /eSpeak NG[^\n]*\n\s+Licence: GPL-3\.0/); assert.match(txt, /separate program/);
  const before = txt.split('== Optional downloads')[0];
  assert.ok(!/espeak|kokoro/i.test(before.replace(/^.*Generated.*$/m, '')), 'GPL parts are only in the optional section');
});

test('wiring: dist scripts run the gate first, the app ships legal/, About gets a Licenses card, the file is generated (not committed)', () => {
  const win = path.join(__dirname, '..', '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(win, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['predist:win'], /third-party-notices/); assert.match(pkg.scripts['predist:win:dir'], /third-party-notices/);
  assert.match(fs.readFileSync(path.join(win, 'electron-builder.yml'), 'utf8'), /legal\/\*\*\/\*/);
  assert.match(fs.readFileSync(path.join(win, '.gitignore'), 'utf8'), /^legal\/$/m);
  assert.match(fs.readFileSync(path.join(win, 'ui', 'settings.js'), 'utf8'), /mountLicenses\(/);
  const en = JSON.parse(fs.readFileSync(path.join(win, 'locales', 'en.json'), 'utf8'));
  for (const m of fs.readFileSync(path.join(win, 'ui', 'licenses.js'), 'utf8').matchAll(/'(licenses\.[a-z.]+)'/g)) assert.ok(m[1] in en, m[1]);
});
