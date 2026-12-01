// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createVoiceService, NATURAL_LICENCE } = require('../voice');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-nv-')); made.push(d); return d; };
function make(runNpm) {
  const dir = tmp();
  class FakeEngine extends EventEmitter {
    constructor(o) { super(); this.o = o; this.dirs = {}; this.life = { unload: async () => {} }; }
    status() { return { sttInstalled: false }; } async stopListening() { return ''; } async shutdown() {}
  }
  const svc = createVoiceService({ appData: dir, VoiceEngine: FakeEngine, models: { manifest: { whisper: { defaultModel: 'base.en' } } }, whisperAsset: () => null, kokoroWorker: 'w.mjs', runNpm });
  return { dir, svc };
}
const fakeInstall = (dir) => async () => { const m = path.join(dir, 'voice', 'node_modules', 'kokoro-js'); fs.mkdirSync(m, { recursive: true }); fs.writeFileSync(path.join(m, 'package.json'), '{}'); };

test('natural voice: refuses to install until the licence screen was accepted, and downloads nothing', async () => {
  let npm = 0; const { svc } = make(async () => { npm++; });
  for (const bad of [undefined, false, 'yes', 1]) await assert.rejects(svc.installNatural({ acceptedLicence: bad }), (e) => e.code === 'LICENCE_REQUIRED');
  assert.equal(npm, 0);
  assert.match(NATURAL_LICENCE, /eSpeak NG, GPL-3/); assert.match(NATURAL_LICENCE, /separate program/);
});

test('natural voice: installs into <appData>/voice with a clear step-by-step progress, then the engine uses the worker as a child program', async () => {
  const d = tmp(); const events = []; let args;
  const { svc, dir } = make(async (a) => { args = a; await fakeInstall(d)(); });
  // point the fake at the service's own folder
  const svc2 = createVoiceService({ appData: d, VoiceEngine: svc.engine.constructor, models: { manifest: { whisper: { defaultModel: 'base.en' } } }, whisperAsset: () => null, kokoroWorker: 'w.mjs', runNpm: async (a) => { args = a; await fakeInstall(d)(); } });
  assert.equal(svc2.status().kokoroInstalled, false);
  const st = await svc2.installNatural({ acceptedLicence: true, onProgress: (p) => events.push(p), tick: 5 });
  assert.equal(st.kokoroInstalled, true);
  assert.deepEqual(events.map((e) => e.state).filter((s, i, a) => a.indexOf(s) === i), ['preparing', 'downloading', 'checking', 'done']);
  assert.ok(events.every((e) => e.part === 'natural' && e.steps === 3 && typeof e.elapsedMs === 'number'));
  assert.ok(args.includes('kokoro-js@1.2.1') && args.includes(path.join(d, 'voice')), 'installs into <appData>/voice only');
  assert.deepEqual(svc2.engine.o.kokoro.args, ['w.mjs']);
  assert.ok(fs.existsSync(path.join(d, 'voice', 'natural-voice-consent.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'voice', 'node_modules')), 'nothing else was touched');
});

test('natural voice: a failed install keeps the Windows voice, reports it, and can be retried', async () => {
  const d = tmp(); const events = []; let n = 0;
  const svc = createVoiceService({ appData: d, VoiceEngine: class extends EventEmitter { constructor(o) { super(); this.o = o; this.dirs = {}; this.life = { unload: async () => {} }; } status() { return {}; } async stopListening() { return ''; } async shutdown() {} },
    models: { manifest: { whisper: {} } }, whisperAsset: () => null, kokoroWorker: 'w.mjs',
    runNpm: async () => { if (++n === 1) throw Object.assign(new Error('npm was not found'), { code: 'NO_NPM' }); await fakeInstall(d)(); } });
  await assert.rejects(svc.installNatural({ acceptedLicence: true, onProgress: (p) => events.push(p), tick: 1000 }), /npm was not found/);
  const last = events.at(-1);
  assert.equal(last.state, 'failed'); assert.equal(last.fallback, 'windows'); assert.equal(last.code, 'NO_NPM');
  assert.equal(svc.engine.o.kokoro, null, 'engine still has no Kokoro: it speaks with the OS voice');
  assert.match(svc.status().naturalError, /npm was not found/); assert.equal(svc.status().naturalInstalling, false);
  const st = await svc.installNatural({ acceptedLicence: true });   // retry works
  assert.equal(st.kokoroInstalled, true); assert.equal(st.naturalError, '');
});

test('natural voice: a second click while installing joins the same job (one npm run)', async () => {
  const d = tmp(); let n = 0; let release;
  const gate = new Promise((r) => { release = r; });
  const svc = createVoiceService({ appData: d, VoiceEngine: class extends EventEmitter { constructor(o) { super(); this.o = o; this.dirs = {}; this.life = { unload: async () => {} }; } status() { return {}; } async stopListening() { return ''; } async shutdown() {} },
    models: { manifest: { whisper: {} } }, whisperAsset: () => null, kokoroWorker: 'w.mjs', runNpm: async () => { n++; await gate; await fakeInstall(d)(); } });
  const a = svc.installNatural({ acceptedLicence: true }); const b = svc.installNatural({ acceptedLicence: true });
  assert.equal(a, b); assert.equal(svc.status().naturalInstalling, true);
  release(); await a; assert.equal(n, 1);
});

test('natural voice: never packaged. The installer config keeps node_modules of kokoro-js / phonemizer out, and the app has no kokoro dependency', () => {
  const root = path.join(__dirname, '..', '..');
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
  assert.match(yml, /!ai\/\*\*\/node_modules\/\*\*/); assert.match(yml, /!services\/\*\*\/node_modules\/\*\*/);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) assert.ok(!/kokoro|phonemizer|espeak|sharp|onnx/i.test(dep), dep);
  assert.ok(!fs.existsSync(path.join(root, 'ai', 'voice', 'node_modules')));
});

test('natural voice card: UI strings exist, the licence line matches the service, the card needs the licence click before it calls install', () => {
  const root = path.join(__dirname, '..', '..');
  const en = JSON.parse(fs.readFileSync(path.join(root, 'locales', 'en.json'), 'utf8'));
  const src = fs.readFileSync(path.join(root, 'ui', 'naturalvoice.js'), 'utf8') + fs.readFileSync(path.join(root, 'ui', 'naturalvoice-state.js'), 'utf8');
  for (const k of new Set([...src.matchAll(/'(voice\.natural\.[a-z.]+)'/g)].map((m) => m[1]))) assert.ok(k in en, k);
  assert.equal(en['voice.natural.licence'], NATURAL_LICENCE);
  const card = fs.readFileSync(path.join(root, 'ui', 'naturalvoice.js'), 'utf8');
  assert.equal((card.match(/installNatural\(/g) || []).length, 1, 'installNatural is called from one place only (the licence "I understand" button)');
  assert.ok(/onclick: \(\) => run\(\)/.test(card) && /acceptedLicence: true/.test(card));
  assert.ok(!/innerHTML/.test(card));
});

test('natural voice progress view: steps, elapsed clock, fallback and done states', async () => {
  const { view, clock } = await import(path.join(__dirname, '..', '..', 'ui', 'naturalvoice-state.js').replace(/\\/g, '/').replace(/^/, 'file:///'));
  assert.equal(clock(65000), '1:05');
  const w = view({ part: 'natural', state: 'downloading', step: 2, steps: 3, elapsedMs: 42000 });
  assert.deepEqual([w.phase, w.key, w.vars.time, w.value, w.max, w.busy], ['working', 'voice.natural.step.downloading', '0:42', 2, 3, true]);
  assert.equal(view({ part: 'natural', state: 'failed', message: 'x' }).phase, 'failed');
  assert.equal(view({ part: 'natural', state: 'done' }).phase, 'done');
  assert.equal(view(null, { kokoroInstalled: true }).phase, 'done');
  assert.equal(view(null, {}).phase, 'idle');
});
