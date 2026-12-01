// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fsNode = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { atomicWrite, readWithRecovery, writeJson, readJson, NotFoundError, CorruptError, WriteError, SealError, plainSealer } = require('../src');
const { MemFs, Crash } = require('./memfs');

const F = path.resolve('/data/settings.json');
const OLD = { v: 1, name: 'old', list: [1, 2, 3], unicode: 'café ✓' };
const NEW = { v: 2, name: 'new value that is a bit longer', list: [4, 5, 6, 7], unicode: '✓ done' };
const NEW_TEXT = Buffer.from(JSON.stringify(NEW, null, 2) + '\n'); // offsets below are BYTE offsets (UTF-8 multi-byte included)

test('real fs: round trip, keeps exactly one .bak, no temp files left', async () => {
  const dir = fsNode.mkdtempSync(path.join(os.tmpdir(), 'persist-'));
  const f = path.join(dir, 'a.json');
  await writeJson(f, { n: 1 }); await writeJson(f, { n: 2 }); await writeJson(f, { n: 3 });
  assert.deepEqual((await readJson(f)).data, { n: 3 });
  assert.deepEqual(JSON.parse(fsNode.readFileSync(f + '.bak', 'utf8')), { n: 2 });
  assert.deepEqual(fsNode.readdirSync(dir).sort(), ['a.json', 'a.json.bak']);
  fsNode.rmSync(dir, { recursive: true, force: true });
});

test('kill mid-write at EVERY byte offset: always the old or the new file, never a torn one', async () => {
  for (let k = 0; k <= NEW_TEXT.length; k++) {
    const fs = new MemFs();
    await writeJson(F, OLD, { fs });
    fs.crashAfterBytes = k;
    let crashed = false;
    try { await writeJson(F, NEW, { fs }); } catch (e) { crashed = true; assert.ok(e instanceof WriteError && e.cause instanceof Crash); }
    assert.equal(crashed, k < NEW_TEXT.length, `offset ${k}`);
    fs.crashAfterBytes = Infinity;
    const r = await readJson(F, { fs });
    assert.deepEqual(r.data, crashed ? OLD : NEW, `offset ${k}`);
  }
});

test('kill at EVERY mutating step (open, copy, rename, ...): old or new, readable', async () => {
  let n = 0;
  for (;; n++) {
    const fs = new MemFs();
    await writeJson(F, OLD, { fs });
    fs.ops = 0; fs.crashAtOp = n;
    let crashed = false;
    try { await writeJson(F, NEW, { fs }); } catch { crashed = true; }
    fs.crashAtOp = Infinity;
    const r = await readJson(F, { fs });
    assert.ok([OLD.v, NEW.v].includes(r.data.v), `step ${n}`);
    assert.deepEqual(r.data, r.data.v === 1 ? OLD : NEW);
    if (!crashed) break;
    assert.ok(n < 20);
  }
  assert.ok(n >= 3);
});

test('a torn live file (legacy non-atomic writer) at EVERY offset recovers from .bak', async () => {
  for (let k = 0; k < NEW_TEXT.length; k++) {
    const fs = new MemFs();
    await writeJson(F, OLD, { fs }); await writeJson(F, NEW, { fs }); // main=NEW, bak=OLD
    fs.set(F, NEW_TEXT.subarray(0, k));                              // someone tore the main file
    const r = await readJson(F, { fs });
    if (k < NEW_TEXT.length - 1) assert.deepEqual([r.source, r.recovered, r.data], ['backup', true, OLD], `offset ${k}`);
    else assert.deepEqual(r.data, NEW); // only the trailing newline missing: still valid JSON
  }
});

test('missing main with .bak present (crash between steps) recovers', async () => {
  const fs = new MemFs();
  await writeJson(F, OLD, { fs }); await writeJson(F, NEW, { fs });
  await fs.unlink(F);
  const r = await readJson(F, { fs });
  assert.equal(r.source, 'backup'); assert.deepEqual(r.data, OLD);
});

test('typed errors: NotFoundError and CorruptError', async () => {
  const fs = new MemFs();
  await assert.rejects(readWithRecovery(F, { fs }), (e) => e instanceof NotFoundError && e.code === 'E_NOT_FOUND');
  fs.set(F, '{bad'); fs.set(F + '.bak', '{also bad');
  await assert.rejects(readJson(F, { fs }), (e) => e instanceof CorruptError && e.code === 'E_CORRUPT' && !!e.causes.main && !!e.causes.backup);
});

test('Windows: EBUSY/EPERM on rename is retried with backoff, then succeeds', async () => {
  const fs = new MemFs(); const sleeps = [];
  await writeJson(F, OLD, { fs });
  fs.fail('rename', 'EBUSY', 2);
  await writeJson(F, NEW, { fs, platform: 'win32', sleep: async (ms) => sleeps.push(ms) });
  assert.deepEqual((await readJson(F, { fs })).data, NEW);
  assert.equal(sleeps.length, 2); assert.ok(sleeps[1] > sleeps[0]);
  fs.fail('copyFile', 'EPERM', 1); fs.fail('rename', 'EPERM', 1);
  await writeJson(F, OLD, { fs, platform: 'win32', sleep: async () => {} });
  assert.deepEqual((await readJson(F, { fs })).data, OLD);
});

test('Windows: retries exhausted -> WriteError, old file intact, temp cleaned up', async () => {
  const fs = new MemFs();
  await writeJson(F, OLD, { fs });
  fs.fail('rename', 'EBUSY', 999);
  await assert.rejects(writeJson(F, NEW, { fs, platform: 'win32', retries: 3, sleep: async () => {} }), (e) => e instanceof WriteError && e.fsCode === 'EBUSY');
  assert.equal(fs.calls.rename, 1 + 4); // first write + 1 try + 3 retries
  assert.deepEqual((await readJson(F, { fs })).data, OLD);
  assert.deepEqual([...fs.files.keys()].map((k) => path.basename(k)).sort(), ['settings.json', 'settings.json.bak']);
});

test('non-Windows: EPERM is a real error and is NOT retried', async () => {
  const fs = new MemFs(); let slept = 0;
  fs.fail('rename', 'EPERM', 1);
  await assert.rejects(writeJson(F, NEW, { fs, platform: 'linux', sleep: async () => { slept++; } }), WriteError);
  assert.equal(slept, 0);
});

test('sealer hook: ciphertext on disk, plaintext back; bad bytes fall back to .bak; bad sealer is a SealError', async () => {
  const fs = new MemFs();
  const xor = { seal: (b) => Buffer.from(b.map((x) => x ^ 0x5a)), open: (b) => { if (b[0] !== (0x7b ^ 0x5a)) throw new Error('bad key'); return Buffer.from(b.map((x) => x ^ 0x5a)); } };
  await writeJson(F, OLD, { fs, sealer: xor }); await writeJson(F, NEW, { fs, sealer: xor });
  assert.notEqual(fs.text(F)[0], '{');
  assert.deepEqual((await readJson(F, { fs, sealer: xor })).data, NEW);
  fs.set(F, 'garbage');
  assert.equal((await readJson(F, { fs, sealer: xor })).source, 'backup');
  await assert.rejects(writeJson(F, NEW, { fs, sealer: {} }), SealError);
  await writeJson(F, NEW, { fs, sealer: plainSealer });
});

test('a transient read failure is retried, and if it persists it is an IoError: never silently served from a stale .bak', async () => {
  const fs = new MemFs();
  await writeJson(F, OLD, { fs }); await writeJson(F, NEW, { fs });
  fs.fail('readFile', 'EBUSY', 2);
  const r = await readJson(F, { fs, platform: 'win32', sleep: async () => {} });
  assert.deepEqual([r.source, r.data], ['main', NEW]);
  fs.fail('readFile', 'EBUSY', 999);
  await assert.rejects(readJson(F, { fs, platform: 'win32', retries: 2, sleep: async () => {} }), (e) => e.code === 'E_IO' && e.fsCode === 'EBUSY');
});

test('files are created owner-only (0o600); a rewrite keeps the existing mode; an explicit mode wins', async () => {
  const mem = new MemFs(); const modes = [];
  const orig = mem.open.bind(mem); mem.open = (p, flags, m) => { if (String(p).endsWith('.tmp')) modes.push(m); return orig(p, flags, m); };
  await atomicWrite(F, 'one', { fs: mem });
  assert.equal(modes.at(-1), 0o600, 'default is owner-only, not 0o666');
  await atomicWrite(F, 'two', { fs: mem, mode: 0o640 });
  assert.equal(modes.at(-1), 0o640);
});

test('real fs (POSIX): new file is 0600 and a restrictive mode survives a rewrite', { skip: process.platform === 'win32' }, async () => {
  const dir = fsNode.mkdtempSync(path.join(os.tmpdir(), 'persist-mode-'));
  const f = path.join(dir, 'm.txt');
  await atomicWrite(f, 'a');
  assert.equal(fsNode.statSync(f).mode & 0o777, 0o600);
  fsNode.chmodSync(f, 0o400);
  await atomicWrite(f, 'b');
  assert.equal(fsNode.statSync(f).mode & 0o777, 0o400);
  fsNode.rmSync(dir, { recursive: true, force: true });
});
