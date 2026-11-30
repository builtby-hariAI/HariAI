// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const C = require('../crypto');
const { mergeMemory } = require('../memory-merge');
const notesSync = require('../notes-sync');
const { createSyncService } = require('..');
const discovery = require('../discovery');

// ---------- helpers ----------
function device(name, { enabled = true, settings = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hari-sync-${name}-`));
  const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
  const memoryPath = path.join(dir, 'memory.md');
  const state = { ...settings };
  const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath, notesDir, host: '127.0.0.1', enabled, protocolVersion: 1,
    settings: { allowlist: ['theme', 'accent', 'apiToken'], get: () => state, apply: (p) => Object.assign(state, p) } });
  return { svc, dir, notesDir, memoryPath, state };
}
// Both people read the 6 digits off the OTHER device: B types what A shows, A types what B shows.
async function pair(A, B, { typed, typedBack } = {}) {
  await A.svc.start();
  let setCode; const codeP = new Promise((r) => (setCode = r));
  let setInit; const initP = new Promise((r) => (setInit = r));
  A.svc.openPairing({ onCode: setCode, approve: async () => (typedBack !== undefined ? typedBack : await initP), peerRole: 'satellite' });
  const res = await B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, onCode: setInit, promptCode: async () => typed || (await codeP), peerRole: 'hub' });
  return res;
}
const write = (d, rel, text, mtimeMs) => {
  const abs = path.join(d.notesDir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  if (mtimeMs) fs.utimesSync(abs, new Date(mtimeMs), new Date(mtimeMs));
};
const ls = (d) => fs.readdirSync(d.notesDir).sort();

// ---------- crypto ----------
function channelPair() {
  const k1 = crypto.randomBytes(32); const k2 = crypto.randomBytes(32);
  const stub = { close() {} };
  return [new C.SecureChannel(stub, k1, k2), new C.SecureChannel(stub, k2, k1)];
}

test('encryption round-trip: x25519 agreement, ciphertext hides plaintext, order preserved', () => {
  const a = C.newEphemeral(); const b = C.newEphemeral();
  assert.deepEqual(C.dh(a.privateKey, b.pub), C.dh(b.privateKey, a.pub));
  const [tx, rx] = channelPair();
  const f1 = tx.seal({ t: 'x', secret: 'meeting notes about tea' });
  assert.ok(!f1.toString('utf8').includes('tea'));
  assert.deepEqual(rx.open(f1), { t: 'x', secret: 'meeting notes about tea' });
  assert.deepEqual(rx.open(tx.seal({ n: 2 })), { n: 2 });
});

test('tamper detection: flipped bit, truncation, replay and reorder all fail', () => {
  let [tx, rx] = channelPair();
  const f = tx.seal({ a: 1 });
  const bad = Buffer.from(f); bad[3] ^= 1;
  assert.throws(() => rx.open(bad));
  [tx, rx] = channelPair();
  assert.throws(() => rx.open(tx.seal({ a: 1 }).subarray(0, 10)));
  [tx, rx] = channelPair();
  const f1 = tx.seal({ n: 1 }); const f2 = tx.seal({ n: 2 });
  assert.throws(() => rx.open(f2)); // out of order
  [tx, rx] = channelPair();
  const g = tx.seal({ n: 1 }); rx.open(g);
  assert.throws(() => rx.open(g)); // replay
  void f1;
});

test('wrong key cannot decrypt', () => {
  const [tx] = channelPair(); const [, other] = channelPair();
  assert.throws(() => other.open(tx.seal({ a: 1 })));
});

// ---------- pairing ----------
test('pairing handshake between two in-process peers, then an encrypted sync', async () => {
  const A = device('A'); const B = device('B');
  try {
    const res = await pair(A, B);
    assert.equal(res.name, 'A');
    assert.equal(A.svc.listPeers()[0].name, 'B');
    assert.equal(B.svc.listPeers().length, 1);
    // same pair key on both sides
    assert.equal(A.svc.store.getPeer(B.svc.deviceId).pairKey, B.svc.store.getPeer(A.svc.deviceId).pairKey);
    fs.writeFileSync(A.memoryPath, '- a fact (source: owner, date: 2026-11-01)\n');
    const sum = await B.svc.syncWith(A.svc.deviceId);
    assert.equal(sum.memoryChanged, true);
    assert.equal(fs.readFileSync(B.memoryPath, 'utf8'), fs.readFileSync(A.memoryPath, 'utf8'));
  } finally { await A.svc.stop(); await B.svc.stop(); }
});

test('wrong 6-digit code aborts pairing and nothing is stored', async () => {
  const A = device('A'); const B = device('B');
  try {
    await assert.rejects(pair(A, B, { typed: '000000x' }), /code mismatch/);
    assert.equal(A.svc.listPeers().length + B.svc.listPeers().length, 0);
  } finally { await A.svc.stop(); await B.svc.stop(); }
});

test('responder must verify the code: approving by device name alone (true) never pairs, a wrong code never pairs', async () => {
  for (const typedBack of [true, '000000', undefined]) {
    const A = device('A'); const B = device('B');
    try {
      await A.svc.start();
      let setCode; const codeP = new Promise((r) => (setCode = r));
      A.svc.openPairing({ onCode: setCode, approve: async ({ peerName, sas }) => { assert.equal(sas, undefined, 'the responder is not handed the code to echo back'); assert.ok(peerName); return typedBack; } });
      await assert.rejects(B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, promptCode: () => codeP }));
      assert.equal(A.svc.listPeers().length + B.svc.listPeers().length, 0, String(typedBack));
    } finally { await A.svc.stop(); await B.svc.stop(); }
  }
});

test('LAN transport binds the private LAN address only, never a wildcard', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-sync-lan-'));
  const mk = (lanIps) => createSyncService({ dataDir: path.join(dir, 'd'), deviceName: 'L', memoryPath: path.join(dir, 'm.md'), notesDir: dir, transport: 'lan', enabled: true, lanIps, settings: { allowlist: [], get: () => ({}), apply: () => {} } });
  const svc = mk(() => ['127.0.0.1']);
  await svc.start();
  try { assert.equal(svc._address().address, '127.0.0.1'); assert.notEqual(svc._address().address, '0.0.0.0'); } finally { await svc.stop(); }
  await assert.rejects(mk(() => []).start(), /no_lan_address/);
});

test('pairing window allows one attempt and declines are honoured', async () => {
  const A = device('A'); const B = device('B');
  try {
    await A.svc.start();
    let setCode; const codeP = new Promise((r) => (setCode = r));
    A.svc.openPairing({ onCode: setCode, approve: async () => '' });
    await assert.rejects(B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, promptCode: () => codeP }));
    assert.equal(A.svc.listPeers().length, 0);
    // window is now closed: a second try gets dropped
    await assert.rejects(B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, promptCode: () => '123456' }));
  } finally { await A.svc.stop(); await B.svc.stop(); }
});

test('SAS differs when a man-in-the-middle sits between the peers', () => {
  const i = C.newEphemeral(); const r = C.newEphemeral(); const m = C.newEphemeral();
  const n = crypto.randomBytes(16);
  const Ti = Buffer.concat([i.pub, n, m.pub, n]); // what the initiator sees
  const Tr = Buffer.concat([m.pub, n, r.pub, n]); // what the responder sees
  assert.notEqual(C.sasFromTranscript(Ti), C.sasFromTranscript(Tr));
  assert.match(C.sasFromTranscript(Ti), /^\d{6}$/);
});

test('sync is off by default; unpaired and unpaired-after-forget peers are refused', async () => {
  const off = device('Off', { enabled: false });
  await assert.rejects(off.svc.start(), /sync_disabled/);
  const A = device('A'); const B = device('B');
  try {
    await pair(A, B);
    A.svc.unpair(B.svc.deviceId);
    assert.equal(A.svc.listPeers().length, 0);
    await assert.rejects(B.svc.syncWith(A.svc.deviceId)); // A no longer knows B
    B.svc.forgetAll();
    assert.equal(B.svc.listPeers().length, 0);
  } finally { await A.svc.stop(); await B.svc.stop(); }
});

// ---------- memory merge ----------
test('memory merge: union, newest-first, duplicate resolution, idempotent and commutative', () => {
  const a = '# Memory\n- likes tea (source: owner, date: 2026-11-01)\n- has a cat (source: local, date: 2026-11-05)\n';
  const b = '- Likes  tea (source: claude, date: 2026-11-10)\n- works nights (source: claude, date: 2026-11-07)\n';
  const m = mergeMemory(a, b);
  assert.equal(m, '# Memory\n\n- Likes  tea (source: claude, date: 2026-11-10)\n- works nights (source: claude, date: 2026-11-07)\n- has a cat (source: local, date: 2026-11-05)\n');
  assert.equal(mergeMemory(b, a), m);
  assert.equal(mergeMemory(m, m), m);
  assert.equal(mergeMemory('', ''), '');
});

test('memory merge: same date prefers owner over claude over local; non-entry lines kept once', () => {
  const m = mergeMemory('- x (source: local, date: 2026-11-01)\nnote line\n', '- x (source: owner, date: 2026-11-01)\nnote line\n');
  assert.equal(m, 'note line\n\n- x (source: owner, date: 2026-11-01)\n');
});

// ---------- notes ----------
test('notes: new files copy both ways; unchanged-on-one-side updates propagate without conflicts', async () => {
  const A = device('A'); const B = device('B');
  try {
    await pair(A, B);
    write(A, 'a.md', 'from A'); write(B, 'sub/b.md', 'from B');
    await B.svc.syncWith(A.svc.deviceId);
    assert.equal(fs.readFileSync(path.join(B.notesDir, 'a.md'), 'utf8'), 'from A');
    assert.equal(fs.readFileSync(path.join(A.notesDir, 'sub', 'b.md'), 'utf8'), 'from B');
    write(A, 'a.md', 'A edited', Date.now() + 5000);
    const s = await B.svc.syncWith(A.svc.deviceId);
    assert.equal(s.conflicts, 0);
    assert.equal(fs.readFileSync(path.join(B.notesDir, 'a.md'), 'utf8'), 'A edited');
  } finally { await A.svc.stop(); await B.svc.stop(); }
});

test('notes: concurrent edits keep newest as the file and the loser as an identical conflict copy on both', async () => {
  const A = device('A'); const B = device('B');
  try {
    await pair(A, B);
    write(A, 'plan.md', 'v0'); await B.svc.syncWith(A.svc.deviceId);
    const t = Date.now();
    write(A, 'plan.md', 'edit on A', t + 10000);
    write(B, 'plan.md', 'edit on B', t + 20000); // B is newer, wins
    const s = await B.svc.syncWith(A.svc.deviceId);
    assert.equal(s.conflicts, 1);
    for (const d of [A, B]) {
      assert.equal(fs.readFileSync(path.join(d.notesDir, 'plan.md'), 'utf8'), 'edit on B');
      const copies = ls(d).filter((f) => f.includes('conflict'));
      assert.equal(copies.length, 1);
      assert.match(copies[0], /^plan \(conflict A \d{8}-\d{6}\)\.md$/);
      assert.equal(fs.readFileSync(path.join(d.notesDir, copies[0]), 'utf8'), 'edit on A');
    }
    assert.deepEqual(ls(A), ls(B));
  } finally { await A.svc.stop(); await B.svc.stop(); }
});

test('notes: planWants and path safety', () => {
  const h = (c) => c.repeat(64);
  const local = { 'x.md': { h: h('a'), m: 1, s: 1 } };
  assert.deepEqual(notesSync.planWants(local, { 'x.md': { h: h('b'), m: 2, s: 1 } }, { 'x.md': h('a') }), ['x.md']); // remote changed
  assert.deepEqual(notesSync.planWants(local, { 'x.md': { h: h('b'), m: 2, s: 1 } }, { 'x.md': h('b') }), []);      // local changed
  assert.deepEqual(notesSync.planWants(local, { 'x.md': { h: h('b'), m: 2, s: 1 } }, {}), ['x.md']);                 // both new: conflict
  const clean = notesSync.cleanManifest({ '../evil.md': { h: h('a'), m: 1, s: 1 }, 'actions.log': { h: h('a'), m: 1, s: 1 }, '.hidden.md': { h: h('a'), m: 1, s: 1 }, 'ok.md': { h: h('a'), m: 1, s: 1 } });
  assert.deepEqual(Object.keys(clean), ['ok.md']);
});

test('a malicious peer cannot write outside the notes folder or push a mismatching hash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-n-'));
  assert.equal(notesSync.applyFile(dir, '../x.md', Buffer.from('x'), { h: notesSync.sha(Buffer.from('x')), m: 1 }, {}, {}, {}), 'rejected');
  assert.equal(notesSync.applyFile(dir, 'x.md', Buffer.from('x'), { h: 'f'.repeat(64), m: 1 }, {}, {}, {}), 'rejected');
  assert.deepEqual(fs.readdirSync(dir), []);
});

// ---------- settings allowlist ----------
test('settings: only allowlisted, non-sensitive keys sync, newest wins', async () => {
  const now = Date.now();
  const A = device('A', { settings: { theme: { value: 'dark', updatedAt: now }, apiToken: { value: 'SECRET', updatedAt: now }, hidden: { value: 1, updatedAt: now } } });
  const B = device('B', { settings: { theme: { value: 'light', updatedAt: now - 1000 } } });
  try {
    await pair(A, B);
    await B.svc.syncWith(A.svc.deviceId);
    assert.equal(B.state.theme.value, 'dark');
    assert.equal(B.state.apiToken, undefined); // allowlisted by mistake but forbidden by name
    assert.equal(B.state.hidden, undefined);   // not allowlisted
  } finally { await A.svc.stop(); await B.svc.stop(); }
});

// ---------- discovery ----------
test('discovery beacon round-trips and rejects junk', async () => {
  const info = { id: 'a'.repeat(32), name: 'Desk', port: 4321 };
  assert.deepEqual(discovery.decode(discovery.encode(info)), { id: info.id, name: 'Desk', port: 4321 });
  assert.equal(discovery.decode(Buffer.from('{"service":"other"}')), null);
  assert.equal(discovery.decode(Buffer.from('nope')), null);
  const port = 41000 + Math.floor(Math.random() * 1000);
  const scanning = discovery.scan(400, { port, bindAddress: '127.0.0.1' });
  await new Promise((r) => setTimeout(r, 100));
  await discovery.announce(info, { target: '127.0.0.1', port });
  const found = await scanning;
  assert.equal(found.length, 1);
  assert.equal(found[0].port, 4321);
});
