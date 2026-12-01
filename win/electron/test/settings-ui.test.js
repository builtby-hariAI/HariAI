// Built by Hari - MIT License
'use strict';
// Memory manager, assistant name, personality and the pairing screen: backend behaviour plus the wiring of the thin UI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Memory } = require('../../ai/core/src/memory');
const { buildSystemPrompt } = require('../../ai/core/src/persona');
const { SettingsStore } = require('../settings');
const { createShell } = require('../shell');
const { createPairing } = require('../pairing');
const { createSyncService } = require('../../services/sync');

const root = path.join(__dirname, '..', '..');
const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-sui-')); made.push(d); return d; };
const fakePcm = () => ({ on: false, async refresh() { return this.status(); }, status() { return { active: false, available: true }; }, isOn() { return false; }, async stats() { return null; }, async set() { throw new Error('PC Manager'); } });
const inertPlatform = { id: 'test', trash: {}, openApp: async () => ({}), openFile: async () => {}, frontmostApp: async () => '', findFiles: async () => ({ files: [] }) };

test('Memory: remove, replace and clear work on saved facts only, with the same secret and length rules as add', () => {
  const dir = tmp(); const m = new Memory(path.join(dir, 'memory.md'), undefined, () => [{ fact: 'Old imported fact', source: 'owner', date: '2020-01-01' }]);
  m.add('My dog is Rex', 'local'); m.add('I like tea', 'claude');
  assert.equal(m.replace('my dog is rex', 'My dog is Max').status, 'replaced');
  assert.deepEqual(m.list().filter((e) => !e.adopted).map((e) => [e.fact, e.source]).sort(), [['I like tea', 'claude'], ['My dog is Max', 'owner']]);
  assert.equal(m.replace('My dog is Max', 'my password is hunter2').status, 'rejected');
  assert.equal(m.replace('My dog is Max', 'I like tea').status, 'duplicate');
  assert.equal(m.replace('nope', 'x y z').status, 'missing');
  assert.equal(m.remove('I like tea').status, 'removed'); assert.equal(m.remove('I like tea').status, 'missing');
  assert.equal(m.remove('Old imported fact').status, 'imported');
  assert.equal(m.clear().removed, 1);
  assert.deepEqual(m.list().map((e) => e.fact), ['Old imported fact'], 'imported facts need the shell-level Clear all');
});

test('persona: assistant name, roast on/off and tone change the prompt; the default prompt is unchanged', () => {
  const base = buildSystemPrompt({ name: 'Sam' });
  assert.match(base, /You are Hari, the built-in assistant/); assert.match(base, /Friendly, quick and a bit cheeky\. Give Sam a light roast/);
  const p = buildSystemPrompt({ name: 'Sam', assistantName: 'Primus', roast: false, tone: 'no-nonsense' });
  assert.match(p, /You are Primus, the built-in assistant/); assert.match(p, /Direct and no-nonsense[^\n]*No roasts or teasing\./); assert.ok(!/light roast now and then/.test(p));
  assert.match(buildSystemPrompt({ name: 'Sam', tone: 'calm', roast: true }), /Calm, patient and gentle[^\n]*light roast/);
  assert.match(buildSystemPrompt({ name: 'Sam', assistantName: 'x<script>"' }), /You are xscript, the built-in/);
});

test('settings: assistant name defaults to HariAI and is cleaned; roast defaults on (friends); tone is one of three', () => {
  const dir = tmp(); const s = new SettingsStore(path.join(dir, 's.json'));
  assert.deepEqual([s.get().assistantName, s.get().roast, s.get().tone], ['HariAI', true, 'friendly']);
  assert.equal(s.set({ assistantName: '  Primus  ' }).assistantName, 'Primus');
  assert.equal(s.set({ assistantName: '<b>Max</b>' }).assistantName, 'bMaxb');
  assert.equal(s.set({ assistantName: '   ' }).assistantName, 'HariAI');
  assert.equal(s.set({ assistantName: 'x'.repeat(80) }).assistantName.length, 30);
  assert.equal(s.set({ tone: 'rude' }).tone, 'friendly'); assert.equal(s.set({ tone: 'no-nonsense', roast: false }).roast, false);
});

test('shell: the engine uses the assistant name, roast and tone; memoryBook edits, forgets and clears (imported facts too)', async () => {
  const dataDir = tmp(); const events = [];
  const shell = createShell({ dataDir, send: (c, p) => events.push(c), pcm: fakePcm(), platform: () => inertPlatform, findExe: () => null,
    crypt: { available: () => true, encrypt: (s) => Buffer.from('X' + s), decrypt: (b) => b.toString().slice(1) } });
  await shell.settings.set({ assistantName: 'Primus', roast: false, tone: 'calm', name: 'Sam' });
  const e1 = shell.getEngine(); const mem = e1.memory;
  mem.add('I live by the sea', 'local'); mem.add('I like jazz', 'local');
  const book = await shell.memoryBook.list();
  assert.deepEqual(book.map((b) => b.fact).sort(), ['I like jazz', 'I live by the sea']);
  assert.equal((await shell.memoryBook.edit('I like jazz', 'I like blues')).status, 'replaced');
  assert.equal((await shell.memoryBook.forget('I live by the sea')).status, 'removed');
  assert.deepEqual((await shell.memoryBook.list()).map((b) => b.fact), ['I like blues']);
  // imported facts (old Hari's Gift) are listed read-only and removed by Clear all
  fs.mkdirSync(path.join(dataDir, 'adopted'), { recursive: true }); fs.writeFileSync(path.join(dataDir, 'adopted', 'memory.enc'), 'x');
  const r = await shell.memoryBook.clear();
  assert.equal(r.removed, 1); assert.ok(!fs.existsSync(path.join(dataDir, 'adopted', 'memory.enc')));
  assert.deepEqual(await shell.memoryBook.list(), []);
  assert.ok(events.includes('memory:changed'));
  assert.notEqual(shell.getEngine(), e1, 'the engine is rebuilt (it caches imported facts)');
});

// ---- pairing: two real sync services over loopback
function device(name) {
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'notes'));
  const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath: path.join(dir, 'memory.md'), notesDir: path.join(dir, 'notes'), host: '127.0.0.1', enabled: false,
    settings: { allowlist: [], get: () => ({}), apply: () => {} } });
  const states = []; const p = createPairing({ getSync: () => svc, send: (c, s) => states.push(s), timeoutMs: 20000, settleMs: 3000 });
  const wait = async (stage, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (p.state().stage === stage) return p.state(); await new Promise((r) => setTimeout(r, 20)); } throw new Error(`never reached ${stage}; at ${p.state().stage}`); };
  return { svc, p, states, wait };
}

test('pairing: both screens show the SAME 6 digits, each person types the other screen\'s digits, and both devices end up paired', async () => {
  const A = device('Desk PC'); const B = device('Laptop');
  try {
    const h = await A.p.host(); assert.equal(h.stage, 'waiting'); assert.match(h.address, /^127\.0\.0\.1:\d+$/);
    await B.p.join(h.address);
    const sa = await A.wait('show'); const sb = await B.wait('show');
    assert.match(sa.code, /^\d{6}$/); assert.equal(sa.code, sb.code, 'same digits on both screens');
    assert.throws(() => B.p.confirm('12'), /6 digits/);            // too short: refused, attempt still open
    B.p.confirm(sa.code.slice(0, 3) + ' ' + sa.code.slice(3));      // the joining person types what the host screen shows
    const ca = await A.wait('confirm'); assert.equal(ca.peerName, 'Laptop');
    A.p.confirm(sb.code);                                           // the host person types what the other screen shows
    const da = await A.wait('done'); const db = await B.wait('done');
    assert.equal(da.name, 'Laptop'); assert.equal(db.name, 'Desk PC');
    assert.equal(A.svc.listPeers().length, 1); assert.equal(B.svc.listPeers().length, 1);
  } finally { A.p.cancel(); B.p.cancel(); await A.svc.stop(); await B.svc.stop(); }
});

test('pairing: wrong digits pair nothing and say so; cancel resets; a bad address is explained; confirm with nothing open is refused', async () => {
  const A = device('Desk PC'); const B = device('Laptop');
  try {
    const h = await A.p.host(); await B.p.join(h.address);
    const sa = await A.wait('show'); await B.wait('show');
    const wrong = sa.code === '000000' ? '111111' : '000000';
    B.p.confirm(wrong);
    const f = await B.wait('failed'); assert.match(f.message, /did not match/);
    assert.equal(A.svc.listPeers().length, 0); assert.equal(B.svc.listPeers().length, 0);
    assert.equal((await B.p.join('not an address')).stage, 'failed');
    assert.throws(() => B.p.confirm('123456'), /nothing to confirm/);
    assert.equal(A.p.cancel().stage, 'idle');
  } finally { A.p.cancel(); B.p.cancel(); await A.svc.stop(); await B.svc.stop(); }
});

test('wiring: new channels exist in routes and preload; every new UI string exists; UI files avoid innerHTML; names say which fact', async () => {
  const routes = fs.readFileSync(path.join(root, 'electron', 'routes.js'), 'utf8'); const pre = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8');
  for (const ch of ['memory:list', 'memory:edit', 'memory:forget', 'memory:clear', 'memory:changed', 'pairing:state', 'pairing:host', 'pairing:join', 'pairing:confirm', 'pairing:cancel']) { assert.ok(routes.includes(`'${ch}'`), ch); assert.ok(pre.includes(`'${ch}'`), ch); }
  const en = JSON.parse(fs.readFileSync(path.join(root, 'locales', 'en.json'), 'utf8'));
  for (const f of ['memorybook.js', 'assistant.js', 'devices.js']) {
    const src = fs.readFileSync(path.join(root, 'ui', f), 'utf8');
    assert.ok(!/innerHTML/.test(src), f);
    for (const m of src.matchAll(/\bt\(\s*'([a-z.-]+)'/g)) assert.ok(m[1] in en || m[1].endsWith('.'), `${f}: ${m[1]}`);
    for (const m of src.matchAll(/t\(\s*'((?:assistant\.tone|memory\.edit)\.)' \+/g)) assert.ok(m);
  }
  for (const id of ['friendly', 'calm', 'no-nonsense']) { assert.ok(`assistant.tone.${id}` in en && `assistant.tone.${id}.hint` in en); }
  for (const k of ['rejected', 'duplicate', 'missing']) assert.ok(`memory.edit.${k}` in en);
  const mb = fs.readFileSync(path.join(root, 'ui', 'memorybook.js'), 'utf8');
  assert.equal((mb.match(/'aria-label': name\(/g) || []).length, 2); assert.match(mb, /no\.focus\(\)/, 'Clear all opens with the safe choice focused');
  const ai = fs.readFileSync(path.join(root, 'ui', 'app.ai.js'), 'utf8');
  for (const m of ['mountMemory(', 'mountAssistant(', 'mountDevices(']) assert.ok(ai.includes(m), m);
  assert.ok(!fs.existsSync(path.join(root, 'ui', 'pairing.js')), 'the second pairing screen is gone');
  assert.ok(!ai.includes('mountPairing'), 'one Devices page only');
  const { describe } = await import(require('node:url').pathToFileURL(path.join(root, 'ui', 'devicestate.js')).href);
  for (const stage of ['waiting', 'show', 'confirm', 'checking', 'done', 'failed']) assert.ok(describe({ stage, role: 'host' }), stage);
  assert.equal(describe({ stage: 'idle' }), null);
});

test('send confirm card: the shell asks the window (names, sizes, device) and sends only after an explicit yes; silence and "no" send nothing', async () => {
  const dir = tmp(); const sent = []; const events = [];
  const nearby = { listPeers: async () => [{ id: 'p1', name: 'Hari Phone' }], send: async (files, peer) => { sent.push([files.map((f) => f.name), peer.name]); return { sent: files.length }; } };
  const mk = (ms) => createShell({ roots: [dir], dataDir: tmp(), send: (c, p) => events.push([c, p]), pcm: fakePcm(), platform: () => inertPlatform, findExe: () => null, nearby, askTimeoutMs: ms });
  const s = mk(5000); const docs = path.join(os.homedir(), 'Documents');
  const file = path.join(dir, 'a.txt'); fs.writeFileSync(file, 'hello');
  const ask = async () => { const end = Date.now() + 2000; while (Date.now() < end) { const e = events.filter(([c]) => c === 'send:ask').at(-1); if (e) return e[1]; await new Promise((r) => setTimeout(r, 10)); } throw new Error('no card'); };
  let p = s.getEngine().toolbox.call('send_file', { paths: [file], device: 'Hari Phone' });
  const card = await ask();
  assert.deepEqual([card.device, card.files], ['Hari Phone', [{ name: 'a.txt', size: 5 }]]);
  await s.send.answer(card.id, false); assert.equal((await p).ok, false); assert.equal(sent.length, 0);
  events.length = 0; p = s.getEngine().toolbox.call('send_file', { paths: [file], device: 'Hari Phone' });
  const c2 = await ask(); await s.send.answer(c2.id, 'yes'); assert.equal((await p).ok, false, 'only a real true sends'); assert.equal(sent.length, 0);
  events.length = 0; p = s.getEngine().toolbox.call('send_file', { paths: [file], device: 'Hari Phone' });
  const c3 = await ask(); await s.send.answer(c3.id, true); assert.equal((await p).ok, true); assert.deepEqual(sent, [[['a.txt'], 'Hari Phone']]);
  const quiet = mk(40);
  assert.equal((await quiet.getEngine().toolbox.call('send_file', { paths: [file], device: 'Hari Phone' })).ok, false, 'no answer in time = no');
  assert.equal(sent.length, 1);
  void docs;
  const src = fs.readFileSync(path.join(root, 'ui', 'sendask.js'), 'utf8'); const en = JSON.parse(fs.readFileSync(path.join(root, 'locales', 'en.json'), 'utf8'));
  for (const m of src.matchAll(/\bt\(\s*'(send\.[a-z.]+)'/g)) assert.ok(m[1] in en, m[1]);
  assert.match(src, /no\.focus\(\)/); assert.match(src, /Escape/); assert.ok(!/innerHTML/.test(src));
  assert.match(fs.readFileSync(path.join(root, 'ui', 'app.js'), 'utf8'), /mountSendAsk\(api\)/);
  for (const ch of ['send:answer', 'send:ask']) { assert.ok(fs.readFileSync(path.join(root, 'electron', 'routes.js'), 'utf8').includes(`'${ch}'`)); assert.ok(fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8').includes(`'${ch}'`)); }
});
