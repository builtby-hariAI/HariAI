// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const adopt = require('..');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-adopt-')); made.push(d); return d; };
// stand-in for DPAPI: reversible and clearly NOT plain text
const crypt = { available: () => true, encrypt: (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)), decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8') };
function handoff() {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'vault', 'Daily'), { recursive: true });
  fs.mkdirSync(path.join(d, 'vault', '.obsidian'), { recursive: true });
  fs.writeFileSync(path.join(d, adopt.MARKER), JSON.stringify({ kind: 'hariai-handoff', version: 1, createdAt: '2026-11-30T00:00:00Z' }));
  fs.writeFileSync(path.join(d, 'vault', 'Daily', '2026-01-01.md'), 'SECRET-NOTE-TEXT walked the dog');
  fs.writeFileSync(path.join(d, 'vault', 'memory.md'), '- likes tea (source: owner, date: 2026-01-02)\n- not a memory line\n');
  fs.writeFileSync(path.join(d, 'vault', '.obsidian', 'app.json'), '{}');
  fs.writeFileSync(path.join(d, 'vault', 'image.png'), 'x');
  return d;
}

test('no handoff folder: nothing happens and nothing is written', async () => {
  const data = tmp();
  assert.equal((await adopt.run({ dataDir: data, crypt, dirs: [path.join(tmp(), 'none')] })).status, 'nothing-to-adopt');
  assert.deepEqual(fs.readdirSync(data), []);
});

test('marker must be the hariai-handoff v1 file', () => {
  const d = tmp(); fs.writeFileSync(path.join(d, adopt.MARKER), JSON.stringify({ kind: 'other', version: 1 }));
  assert.equal(adopt.findHandoff([d]), null);
});

test('adopts notes + memory, encrypted at rest, originals untouched, runs once', async () => {
  const src = handoff(); const data = tmp();
  const r = await adopt.run({ dataDir: data, crypt, dirs: [src] });
  assert.equal(r.status, 'adopted'); assert.equal(r.notes, 2); assert.equal(r.memoryFacts, 1);
  const all = [];
  const walk = (p) => { for (const n of fs.readdirSync(p, { withFileTypes: true })) { if (n.isDirectory()) walk(path.join(p, n.name)); else all.push(path.join(p, n.name)); } };
  walk(data);
  for (const f of all) assert.ok(!/SECRET-NOTE-TEXT|likes tea|2026-01-01/.test(fs.readFileSync(f, 'latin1') + f), 'plaintext leak in ' + f);
  const back = adopt.loadAdopted({ dataDir: data, crypt });
  assert.deepEqual(back.notes.map((n) => n.path), ['Daily/2026-01-01.md', 'memory.md']);
  assert.match(back.notes[0].text, /SECRET-NOTE-TEXT/);
  assert.deepEqual(back.facts, [{ fact: 'likes tea', source: 'owner', date: '2026-01-02' }]);
  assert.ok(fs.existsSync(path.join(src, 'vault', 'memory.md')), 'original kept');
  assert.equal((await adopt.run({ dataDir: data, crypt, dirs: [src] })).status, 'already-done');
});

test('without secure storage nothing is written in plain text and it retries next launch', async () => {
  const src = handoff(); const data = tmp();
  const r = await adopt.run({ dataDir: data, crypt: { available: () => false }, dirs: [src] });
  assert.equal(r.status, 'waiting-secure-storage'); assert.deepEqual(fs.readdirSync(data), []);
  assert.equal((await adopt.run({ dataDir: data, crypt, dirs: [src] })).status, 'adopted');
});

test('candidate folders: PC Manager userData names; dev override only with HARIAI_DEV=1', () => {
  const c = adopt.candidateDirs({ APPDATA: 'C:\\R' }, 'C:\\H');
  assert.ok(c[0].endsWith(path.join('pc-manager', 'HariAI-handoff')) && c[1].endsWith(path.join('PC Manager', 'HariAI-handoff')));
  assert.equal(adopt.candidateDirs({ APPDATA: 'C:\\R', HARIAI_DEV_HANDOFF_DIR: 'X' }, 'C:\\H').length, 2);
  assert.equal(adopt.candidateDirs({ APPDATA: 'C:\\R', HARIAI_DEV: '1', HARIAI_DEV_HANDOFF_DIR: 'X' }, 'C:\\H').length, 3);
});
