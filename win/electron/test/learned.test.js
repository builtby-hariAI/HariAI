// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createShell } = require('../shell');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-learned-')); made.push(d); return d; };
const fakePcm = () => ({ on: false, async refresh() { return this.status(); }, status() { return { active: false, available: true }; }, isOn() { return false; }, async stats() { return null; }, async set() { throw new Error('PC Manager'); } });
const inertPlatform = { id: 'test', trash: {}, openApp: async () => ({}), openFile: async () => {}, frontmostApp: async () => '', findFiles: async () => ({ files: [] }) };
function make(extra = {}) {
  const events = [];
  const dataDir = tmp();
  const shell = createShell({ dataDir, send: (ch, p) => events.push([ch, p]), pcm: fakePcm(), platform: () => inertPlatform, findExe: () => null, askTimeoutMs: 40, ...extra });
  const remember = (fact) => shell.getEngine().toolbox.call('remember', { fact });
  const answerNext = async (yes) => { const ask = events.filter(([c]) => c === 'memory:ask').at(-1)[1]; await shell.memory.answer(ask.id, yes); };
  return { shell, events, dataDir, remember, answerNext, mem: () => shell.getEngine().memory.list().map((m) => m.fact) };
}

test('an unanswered "remember" waits in Learned today and is NOT saved to memory', async () => {
  const { shell, remember, mem, events } = make();
  const r = await remember('My dog is called Rex');
  assert.equal(r.result.status, 'declined');
  assert.deepEqual(mem(), []);
  const l = await shell.learned.list();
  assert.equal(l.length, 1); assert.equal(l[0].fact, 'My dog is called Rex'); assert.equal(l[0].today, true);
  assert.ok(events.some(([c, p]) => c === 'learned:changed' && p.count === 1));
});

test('"Ask me later" queues it; "No" drops it; "Yes" saves it straight away and queues nothing', async () => {
  const a = make({ askTimeoutMs: 5000 });
  let p = a.remember('I like green tea'); await new Promise((r) => setTimeout(r, 20)); await a.answerNext('later'); await p;
  assert.equal((await a.shell.learned.list()).length, 1); assert.deepEqual(a.mem(), []);
  const b = make({ askTimeoutMs: 5000 });
  p = b.remember('I live near the sea'); await new Promise((r) => setTimeout(r, 20)); await b.answerNext(false); await p;
  assert.equal((await b.shell.learned.list()).length, 0); assert.deepEqual(b.mem(), []);
  const c = make({ askTimeoutMs: 5000 });
  p = c.remember('My bike is blue'); await new Promise((r) => setTimeout(r, 20)); await c.answerNext(true); await p;
  assert.equal((await c.shell.learned.list()).length, 0); assert.deepEqual(c.mem(), ['My bike is blue']);
});

test('Keep saves to memory (source local) and removes the item; Forget removes without saving', async () => {
  const { shell, remember, mem } = make();
  await remember('I work on Tuesdays'); await remember('I do not like olives');
  const [a, b] = await shell.learned.list();
  const k = await shell.learned.keep(a.id);
  assert.equal(k.ok, true); assert.deepEqual(mem(), ['I work on Tuesdays']);
  assert.equal(shell.getEngine().memory.list()[0].source, 'local');
  assert.equal((await shell.learned.forget(b.id)).ok, true);
  assert.deepEqual(await shell.learned.list(), []); assert.deepEqual(mem(), ['I work on Tuesdays']);
  assert.equal((await shell.learned.keep(a.id)).ok, false, 'already gone');
});

test('Edit: Keep with new words saves the edited text, not the original', async () => {
  const { shell, remember, mem } = make();
  await remember('My sister is called Ann');
  const [it] = await shell.learned.list();
  const k = await shell.learned.keep(it.id, 'My sister is called Anna');
  assert.equal(k.ok, true); assert.deepEqual(mem(), ['My sister is called Anna']);
});

test('Edit that looks like a secret is refused, stays in the list, and can be fixed', async () => {
  const { shell, remember, mem } = make();
  await remember('The wifi is called Home');
  const [it] = await shell.learned.list();
  const bad = await shell.learned.keep(it.id, 'my password is hunter2');
  assert.equal(bad.ok, false); assert.match(bad.reason, /secret/); assert.deepEqual(mem(), []);
  assert.equal((await shell.learned.list()).length, 1);
  assert.equal((await shell.learned.keep(it.id, 'The wifi is called Home2')).ok, true);
});

test('secrets are never queued; duplicates of a pending or saved fact are not queued twice; the list is capped', async () => {
  const { shell, remember, mem } = make();
  await remember('my api key is sk-abcdefghijklmnop');
  assert.deepEqual(await shell.learned.list(), []);
  await remember('I like jazz'); await remember('i like jazz!');
  assert.equal((await shell.learned.list()).length, 1);
  await shell.learned.keep((await shell.learned.list())[0].id);
  await remember('I like jazz');
  assert.deepEqual(await shell.learned.list(), []); assert.equal(mem().length, 1);
  for (let i = 0; i < 60; i++) await remember(`Fact number ${i} about colour${i}`);
  assert.ok((await shell.learned.list()).length <= 50);
});

test('the waiting list is stored sealed with the OS login key and survives a restart; quitting with a question open queues it', async () => {
  const crypt = { available: () => true, encrypt: (s) => Buffer.from('X' + s), decrypt: (b) => b.toString().slice(1) };
  const dataDir = tmp();
  const mk = () => createShell({ dataDir, crypt, send: () => {}, pcm: fakePcm(), platform: () => inertPlatform, findExe: () => null, askTimeoutMs: 5000 });
  const s1 = mk();
  const p = s1.getEngine().toolbox.call('remember', { fact: 'I wake up at six' });
  await new Promise((r) => setTimeout(r, 20));
  await s1.shutdown(); await p;
  const raw = fs.readFileSync(path.join(dataDir, 'learned-pending.json'), 'utf8');
  assert.ok(raw.startsWith('HARIENC1:') && !raw.includes('six'), 'sealed on disk');
  const s2 = mk();
  assert.deepEqual((await s2.learned.list()).map((i) => i.fact), ['I wake up at six']);
  await s2.shutdown();
});

test('wiring: channels in routes, preload and events agree; the card has names for every button and uses only keys that exist', () => {
  const root = path.join(__dirname, '..', '..');
  const routes = fs.readFileSync(path.join(root, 'electron', 'routes.js'), 'utf8'); const pre = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8');
  for (const ch of ['learned:list', 'learned:keep', 'learned:forget', 'learned:changed']) { assert.ok(routes.includes(`'${ch}'`), ch); assert.ok(pre.includes(`'${ch}'`), ch); }
  const en = JSON.parse(fs.readFileSync(path.join(root, 'locales', 'en.json'), 'utf8'));
  const src = fs.readFileSync(path.join(root, 'ui', 'learned.js'), 'utf8') + fs.readFileSync(path.join(root, 'ui', 'memoryask.js'), 'utf8');
  for (const m of src.matchAll(/t\('((?:learned|memory\.ask)\.[a-z.]+)'/g)) assert.ok(m[1] in en, m[1]);
  assert.equal((src.match(/'aria-label': name\(/g) || []).length, 3, 'Keep, Edit and Forget each say which fact they are for');
  assert.ok(!/innerHTML/.test(src));
  assert.match(fs.readFileSync(path.join(root, 'ui', 'memorybook.js'), 'utf8'), /learnedUI\.mount\(root/);
});
