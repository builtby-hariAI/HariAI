// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalize, SettingsStore, KeyVault } = require('../settings');
const { resolveAppPath, CSP } = require('../protocol');
const { buildRoutes } = require('../routes');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-t-')); made.push(d); return d; };

test('settings: defaults keep Claude off and the brain local; bad values are clamped', () => {
  const d = normalize();
  assert.equal(d.claudeEnabled, false);
  assert.equal(d.brain, 'local');
  assert.equal(d.firstRunDone, false);
  const bad = normalize({ theme: 'neon', brain: 'claude', claudeEnabled: false, idleMinutes: 9999, evil: 1, name: 'x'.repeat(99) });
  assert.equal(bad.theme, 'system');
  assert.equal(bad.brain, 'local', 'Claude brain needs claudeEnabled');
  assert.equal(bad.idleMinutes, 240);
  assert.equal(bad.name.length, 40);
  assert.ok(!('evil' in bad));
});

test('settings: store persists atomically and survives a damaged file', () => {
  const dir = tmp(); const file = path.join(dir, 's.json');
  const s = new SettingsStore(file);
  s.set({ name: 'Sam', claudeEnabled: true, brain: 'claude' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).brain, 'claude');
  assert.equal(new SettingsStore(file).get().name, 'Sam');
  fs.writeFileSync(file, '{not json');
  assert.equal(new SettingsStore(file).get().name, '');
});

test('key vault: key is encrypted on disk and never lands in settings.json', () => {
  const dir = tmp();
  const crypt = { available: () => true, encrypt: (s) => Buffer.from(s.split('').reverse().join('')), decrypt: (b) => b.toString().split('').reverse().join('') };
  const v = new KeyVault(path.join(dir, 'claude.key'), crypt);
  const s = new SettingsStore(path.join(dir, 'settings.json'));
  v.set('sk-ant-secret-123'); s.set({ claudeEnabled: true });
  assert.equal(v.get(), 'sk-ant-secret-123');
  assert.ok(!fs.readFileSync(path.join(dir, 'claude.key')).toString().includes('sk-ant-secret'));
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('sk-ant'));
  v.clear(); assert.equal(v.has(), false);
  assert.throws(() => new KeyVault(path.join(dir, 'k2'), { ...crypt, available: () => false }).set('abc'), /Secure storage/);
});

test('protocol: only ui/, vendor/ and locales/ resolve, and never outside the root', () => {
  const root = path.resolve('/app/win');
  assert.ok(resolveAppPath(root, 'hari://app/ui/app.html').endsWith(path.join('ui', 'app.html')));
  assert.ok(resolveAppPath(root, 'hari://app/locales/en.json'));
  for (const bad of ['hari://app/electron/main.js', 'hari://app/ui/../electron/main.js', 'hari://app/%2e%2e/x', 'hari://app/ui/..%2f..%2fpackage.json',
    'hari://other/ui/app.html', 'https://app/ui/app.html', 'hari://app/', 'hari://app/ui\\x', 'hari://app/package.json']) {
    assert.equal(resolveAppPath(root, bad), null, bad);
  }
  assert.match(CSP, /default-src 'none'/);
  assert.match(CSP, /script-src 'self'(;|$)/, 'no inline or remote scripts');
  assert.ok(!/https?:/.test(CSP), 'no remote origin allowed');
});

test('preload channels match routes exactly', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const used = new Set([...src.matchAll(/(?:call|listen)\('([a-zA-Z:]+)'\)/g)].map((m) => m[1]));
  const { EVENTS } = require('../routes');
  const routes = Object.keys(buildRoutes(new Proxy({}, { get: () => new Proxy(() => {}, { get: () => () => {} }) })));
  for (const r of routes) assert.ok(used.has(r), `preload is missing ${r}`);
  for (const u of used) assert.ok(routes.includes(u) || EVENTS.includes(u), `preload has unknown channel ${u}`);
});

test('window is locked down: sandbox, isolation, no node, show when ready, throttling on', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  for (const needle of ['sandbox: true', 'contextIsolation: true', 'nodeIntegration: false', 'backgroundThrottling: true', 'show: false', "once('ready-to-show'", 'setPermissionRequestHandler']) {
    assert.ok(src.includes(needle), needle);
  }
  assert.ok(!/setLoginItemSettings|openAtLogin/.test(src), 'nothing at sign-in');
});

test('every UI string key used by the app, chat, AI plugin and wizard exists in en.json', () => {
  const ui = path.join(__dirname, '..', '..', 'ui');
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'locales', 'en.json'), 'utf8'));
  const missing = [];
  for (const f of ['app.js', 'chat.js', 'app.ai.js']) {
    const src = fs.readFileSync(path.join(ui, f), 'utf8');
    for (const m of src.matchAll(/\bt\(\s*['`]([a-zA-Z0-9_.]+)['`]/g)) if (!(m[1] in en)) missing.push(`${f}: ${m[1]}`);
    for (const m of src.matchAll(/t\(st\.\w+ \? '([\w.]+)' : '([\w.]+)'\)|t\(\s*\w+ \? '([\w.]+)' : '([\w.]+)'/g)) for (const k of m.slice(1)) if (k && !(k in en)) missing.push(`${f}: ${k}`);
  }
  assert.deepEqual(missing, []);
});
