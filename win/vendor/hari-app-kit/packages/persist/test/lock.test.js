// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fsNode = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { acquireLock, withLock, LockedError, readJson, writeJson } = require('../src');
const { MemFs } = require('./memfs');

const L = path.resolve('/data/.lock');

test('second writer is refused with LockedError naming the holder; release frees it', async () => {
  const fs = new MemFs();
  const a = await acquireLock(L, { fs, heartbeat: false, pid: 111, host: 'h', isAlive: () => true });
  await assert.rejects(acquireLock(L, { fs, heartbeat: false, pid: 222, host: 'h', isAlive: () => true }), (e) => e instanceof LockedError && e.holder.pid === 111);
  await a.release();
  const b = await acquireLock(L, { fs, heartbeat: false, pid: 222, host: 'h', isAlive: () => true });
  await b.release();
  assert.equal(fs.files.size, 0);
});

test('stale lock: dead PID on this host is reclaimed; live PID is not', async () => {
  const fs = new MemFs();
  fs.set(L, JSON.stringify({ pid: 999, host: 'h', nonce: 'dead' }));
  const l = await acquireLock(L, { fs, heartbeat: false, host: 'h', isAlive: () => false });
  assert.notEqual(JSON.parse(fs.text(L)).nonce, 'dead');
  await l.release();
  fs.set(L, JSON.stringify({ pid: 999, host: 'h', nonce: 'live' }));
  await assert.rejects(acquireLock(L, { fs, heartbeat: false, host: 'h', isAlive: () => true }), LockedError);
});

test('stale lock: untouched for staleMs is reclaimed even if the PID looks alive (hung owner / PID reuse); garbage lockfiles too', async () => {
  let now = 1_000_000; const fs = new MemFs(() => now);
  fs.set(L, JSON.stringify({ pid: 5, host: 'other-host', nonce: 'x' }));
  await assert.rejects(acquireLock(L, { fs, heartbeat: false, now: () => now, staleMs: 30000 }), LockedError); // other host, fresh
  now += 31000;
  await (await acquireLock(L, { fs, heartbeat: false, now: () => now, staleMs: 30000 })).release();
  fs.set(L, '\u0000\u0000garbage');
  now += 31000;
  await (await acquireLock(L, { fs, heartbeat: false, now: () => now, staleMs: 30000 })).release();
});

test('release never deletes a lock that now belongs to someone else', async () => {
  const fs = new MemFs();
  const a = await acquireLock(L, { fs, heartbeat: false });
  fs.set(L, JSON.stringify({ pid: 1, host: 'x', nonce: 'someone-else' }));
  await a.release();
  assert.ok(fs.files.size === 1);
});

test('waitMs polls until the holder releases', async () => {
  const fs = new MemFs(); let polls = 0;
  const a = await acquireLock(L, { fs, heartbeat: false, host: 'h', isAlive: () => true });
  const b = await acquireLock(L, { fs, heartbeat: false, host: 'h', isAlive: () => true, waitMs: 1000, pollMs: 1, sleep: async () => { if (++polls === 3) await a.release(); } });
  assert.equal(polls, 3); await b.release();
});

test('real processes: 4 writers x 25 read-modify-write cycles under the lock lose no updates', async () => {
  const dir = fsNode.mkdtempSync(path.join(os.tmpdir(), 'persist-l-'));
  const counter = path.join(dir, 'counter.json');
  await writeJson(counter, { n: 0 });
  const worker = path.join(__dirname, 'worker.js');
  const run = () => new Promise((res, rej) => {
    const p = spawn(process.execPath, [worker, dir, '25'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let e = ''; p.stderr.on('data', (d) => { e += d; });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error('worker failed: ' + e))));
  });
  await Promise.all([run(), run(), run(), run()]);
  assert.equal((await readJson(counter)).data.n, 100);
  assert.ok(!fsNode.existsSync(path.join(dir, '.lock')));
  fsNode.rmSync(dir, { recursive: true, force: true });
});

test('withLock releases on throw', async () => {
  const fs = new MemFs();
  await assert.rejects(withLock(L, async () => { throw new Error('boom'); }, { fs, heartbeat: false }), /boom/);
  assert.equal(fs.files.size, 0);
});
