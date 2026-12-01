// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ui = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(ui, '..', 'locales', 'en.json'), 'utf8'));

test('every t(\'key\') in the new screens exists in locales/en.json (orb and actions fragments are merged in)', () => {
  const missing = [];
  for (const f of ['app.js', 'app.ai.js', 'chat.js', 'devices.js', 'persona.js', 'memoryask.js', 'orb.js', 'actions.js']) {
    const src = fs.readFileSync(path.join(ui, f), 'utf8');
    for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) if (!m[1].endsWith('.') && !(m[1] in en)) missing.push(`${f}: ${m[1]}`);
    for (const m of src.matchAll(/\btr\(\s*'([a-zA-Z0-9_.]+)'/g)) if (!m[1].endsWith('.') && !(m[1] in en)) missing.push(`${f}: ${m[1]}`);
  }
  for (const s of ['pending', 'approved', 'edited', 'rejected']) if (!(`persona.status.${s}` in en)) missing.push(`persona.status.${s}`);
  for (const s of ['vault', 'chat', 'text', 'interview']) if (!(`persona.type.${s}` in en)) missing.push(`persona.type.${s}`);
  for (const s of ['idle', 'listening', 'thinking', 'speaking', 'locked']) if (!(`orb.state.${s}` in en)) missing.push(`orb.state.${s}`);
  assert.deepEqual(missing, []);
  for (const f of ['orb.locale.json', 'actions.locale.json']) for (const k of Object.keys(JSON.parse(fs.readFileSync(path.join(ui, f), 'utf8')))) assert.ok(k in en, `${f}: ${k} is merged into en.json`);
});

test('app.html loads the voice scripts before app.js and every screen imports files that exist', () => {
  const html = fs.readFileSync(path.join(ui, 'app.html'), 'utf8');
  assert.ok(html.indexOf('/voice/orb-machine.js') > 0 && html.indexOf('/voice/orb-machine.js') < html.indexOf('app.js'));
  assert.ok(html.indexOf('/voice/mic-capture.js') < html.indexOf('app.js'));
  for (const f of ['app.js', 'app.ai.js', 'chat.js', 'devices.js', 'persona.js', 'memoryask.js', 'orb.js']) {
    const src = fs.readFileSync(path.join(ui, f), 'utf8');
    for (const m of src.matchAll(/(?:from |import\()'(\.\/[^']+)'/g)) assert.ok(fs.existsSync(path.join(ui, m[1])), `${f} -> ${m[1]}`);
    for (const m of src.matchAll(/import\('(\.\.\/vendor\/[^']+)'\)/g)) assert.ok(fs.existsSync(path.join(ui, m[1])), `${f} -> ${m[1]}`);
  }
});

test('mic gate: a quick tap released before start resolves leaves the mic closed and the engine cancelled', async () => {
  const { createMicGate } = await import(pathToFileURL(path.join(ui, 'micgate.js')).href);
  const log = [];
  let release;
  const api = { start: () => new Promise((r) => { release = () => r({ ok: true }); }), stop: async () => { log.push('api.stop'); return { ok: true, value: '' }; }, cancel: async () => { log.push('api.cancel'); } };
  const mic = { start: async () => { log.push('mic.start'); }, stop: () => { log.push('mic.stop'); } };
  const gate = createMicGate({ api, mic });
  const started = gate.start();            // press
  const stopped = gate.stop();             // released before api.start() resolved
  release();                               // now the engine answers
  assert.equal(await started, false);
  await stopped;
  assert.ok(!log.includes('mic.start'), 'the mic was never opened');
  assert.deepEqual(log.filter((x) => x.startsWith('api')), ['api.cancel', 'api.stop']);

  // normal hold: mic opens, stop closes it and returns the transcript
  const log2 = [];
  const gate2 = createMicGate({ api: { start: async () => ({ ok: true }), stop: async () => { log2.push('api.stop'); return { ok: true, value: 'hello' }; }, cancel: async () => log2.push('api.cancel') }, mic: { start: async () => log2.push('mic.start'), stop: () => log2.push('mic.stop') } });
  assert.equal(await gate2.start(), true);
  assert.equal((await gate2.stop()).value, 'hello');
  assert.deepEqual(log2, ['mic.start', 'mic.stop', 'api.stop']);

  // released while getUserMedia is still pending: mic closed again, engine cancelled
  const log3 = [];
  let micDone;
  const gate3 = createMicGate({ api: { start: async () => ({ ok: true }), stop: async () => ({ ok: true, value: '' }), cancel: async () => log3.push('api.cancel') }, mic: { start: () => new Promise((r) => { micDone = r; }), stop: () => log3.push('mic.stop') } });
  const s3 = gate3.start(); await new Promise((r) => setImmediate(r));
  const p3 = gate3.stop(); micDone();
  assert.equal(await s3, false); await p3;
  assert.ok(log3.filter((x) => x === 'mic.stop').length >= 2 && log3.includes('api.cancel'));

  // engine errors surface with their code
  const bad = createMicGate({ api: { start: async () => ({ ok: false, code: 'GAME_MODE', message: 'paused' }), stop: async () => ({ ok: true }), cancel: async () => {} }, mic });
  await assert.rejects(bad.start(), (e) => e.code === 'GAME_MODE');
});

test('orb: fixed name + aria-pressed (no double announcement); a locked orb stays focusable and says why; sound cues have one mute switch', () => {
  const src = fs.readFileSync(path.join(ui, 'orb.js'), 'utf8');
  assert.ok(/btn\.setAttribute\('aria-label', tr\('orb\.label'\)\)/.test(src), 'the name does not change with the state');
  assert.ok(/aria-pressed/.test(src) && /aria-disabled/.test(src) && !/btn\.disabled\s*=/.test(src));
  assert.ok(/orb\.state\.locked/.test(src));
  assert.ok(/o\.cues && o\.cues\(\)/.test(src), 'cues obey the mute switch');
  assert.ok(/hari-face/.test(src), 'the kit robot face is used when loaded');
});

test('phone and app pages carry the soft 26px grid under the haze; tokens follow the UX review', () => {
  const css = fs.readFileSync(path.join(ui, '..', 'vendor', 'hari-app-kit', 'ui', 'theme', 'hari-signature.css'), 'utf8');
  assert.ok(/--grid-size:26px/.test(css) && /--grid-soft:6%/.test(css));
  assert.ok(css.includes('--up:#0e7a4b') && css.includes('--dn:#c0362d'));
  assert.equal((css.match(/--bd-strong:#6f7aa8/g) || []).length, 1, 'darker control border (3:1), light');
  assert.ok((css.match(/--bd-strong:#7b84bd/g) || []).length >= 1, 'darker control border, dark');
  assert.equal((css.match(/#4b5daa/g) || []).length, 1, 'the haze colour is one token');
  const phone = fs.readFileSync(path.join(ui, '..', 'phone', 'index.html'), 'utf8');
  assert.ok(/26px 26px/.test(phone) && /var\(--a\) 6%/.test(phone));
});

test('app.js keeps only chat static: every other screen is a dynamic import, and locale + settings load together', () => {
  const src = fs.readFileSync(path.join(ui, 'app.js'), 'utf8');
  const staticImports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  for (const lazy of ['wizard', 'actions', 'nearby', 'settings', 'firstrun', 'memoryask', 'sendask', 'app.ai']) {
    assert.ok(!staticImports.some((s) => s.includes(`/${lazy}.js`)), `${lazy} must be dynamically imported`);
    assert.ok(src.includes(`/${lazy}.js')`), `${lazy} is still reachable`);
  }
  assert.ok(staticImports.includes('./chat.js'));
  assert.match(src, /Promise\.all\(\[loadLocale\([^)]*\), api\.settings\.get\(\)\]\)/);
});
