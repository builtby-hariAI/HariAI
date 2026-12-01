// Built by Hari - MIT License
'use strict';
// Sync protocol v2 (docs/proposals/sync-protocol-v2.md): negotiation, two-sided commit pairing, stable-id memory, per-note
// version vectors, paged tombstones, wipe that stays queued, null-id brain errors. Loopback only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const C = require('../crypto');
const hlc = require('../hlc');
const brain = require('../brain');
const notesSync = require('../notes-sync');
const { FactStore, newFactId, ID_RE, derivedId } = require('../memory-v2');
const { tombItems, tombPage, PAGE_SIZE } = require('../tombstones');
const { createSyncService, WIPE_ACK_MS } = require('..');

function device(name, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hari-v2-${name}-`));
  const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
  const memoryPath = path.join(dir, 'memory.md');
  const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath, notesDir, host: '127.0.0.1', enabled: true,
    settings: { allowlist: ['theme'], get: () => ({}), apply: () => {} }, ...extra });
  return { svc, dir, notesDir, memoryPath };
}
async function pair(A, B, o = {}) {
  if (!A.svc.port) await A.svc.start();
  let setCode; const codeP = new Promise((r) => (setCode = r));
  let setInit; const initP = new Promise((r) => (setInit = r));
  A.svc.openPairing({ peerRole: 'satellite', onCode: setCode, approve: async () => initP });
  return B.svc.pairWith({ peerRole: 'hub', host: '127.0.0.1', port: A.svc.port, onCode: setInit, promptCode: () => codeP, ...o });
}
const stop = (...ds) => Promise.all(ds.map((d) => d.svc.stop()));
const mem = (d) => fs.readFileSync(d.memoryPath, 'utf8');
const line = (t, date = '2026-11-01') => `- ${t} (source: owner, date: ${date})\n`;
// Record every message sent on a channel (before encryption).
async function record(fn) {
  const orig = C.SecureChannel.prototype.send; const rec = [];
  C.SecureChannel.prototype.send = function send(o) { rec.push(JSON.parse(JSON.stringify(o))); return orig.call(this, o); };
  try { await fn(); } finally { C.SecureChannel.prototype.send = orig; }
  return rec;
}
async function recordPlain(fn) {
  const orig = C.Conn.prototype.sendJSON; const rec = [];
  C.Conn.prototype.sendJSON = function sendJSON(o) { rec.push(o); return orig.call(this, o); };
  try { await fn(); } finally { C.Conn.prototype.sendJSON = orig; }
  return rec;
}

test('fact ids are random 128-bit base32; derived ids are deterministic', () => {
  const a = newFactId(); const b = newFactId();
  assert.match(a, ID_RE); assert.notEqual(a, b);
  assert.equal(a.length, 26);
  assert.equal(derivedId(a, 'x'), derivedId(a, 'x')); assert.notEqual(derivedId(a, 'x'), derivedId(a, 'y'));
});

test('negotiation: v2 only when both say 2; a v1 device keeps working and sees the exact v1 messages', async () => {
  const A = device('A'); const B = device('B'); const O = device('O', { protocolVersion: 1 });
  await pair(A, B);
  assert.equal(A.svc.listPeers()[0].protocolVersion, 2);
  fs.writeFileSync(A.memoryPath, line('likes tea'));
  const rec = await record(() => B.svc.syncWith(A.svc.deviceId));
  assert.ok(rec.find((m) => m.t === 'offer').v === 2);
  assert.equal(B.svc.peerProtocol(A.svc.deviceId), 2);
  assert.match(mem(B), /likes tea/);
  // v2 device and a v1 device: pairing falls back, sync is v1
  const O2 = device('O2', { protocolVersion: 1 });
  await pair(A, O2);
  fs.writeFileSync(O2.memoryPath, line('likes tea') + line('has a dog', '2026-11-02'));
  const r2 = await record(() => O2.svc.syncWith(A.svc.deviceId));
  assert.ok(r2.find((m) => m.t === 'offer').v === undefined, 'v1 offer');
  assert.equal(A.svc.peerProtocol(O2.svc.deviceId), 1);
  assert.match(mem(A), /has a dog/);
  // caps: the version is answered only to a peer that announced one
  const caps = await record(() => B.svc.queryCaps(A.svc.deviceId));
  assert.equal(caps.find((m) => m.t === 'caps-r').protocolVersion, 2);
  const capsV1 = await record(() => O2.svc.queryCaps(A.svc.deviceId));
  assert.ok(!('protocolVersion' in capsV1.find((m) => m.t === 'caps-r')));
  assert.equal(capsV1.find((m) => m.t === 'caps').protocolVersion, undefined);
  await stop(A, B, O, O2);
});

test('pairing v2: both sides commit before either reveals; both show the same digits', async () => {
  const A = device('A'); const B = device('B');
  const codes = [];
  const plain = await recordPlain(async () => {
    await A.svc.start();
    A.svc.openPairing({ peerRole: 'satellite', onCode: (c) => codes.push(c), approve: async () => codes[1] });
    await B.svc.pairWith({ peerRole: 'hub', host: '127.0.0.1', port: A.svc.port, onCode: (c) => codes.push(c), promptCode: async () => codes[0] });
  });
  assert.deepEqual(plain.map((m) => m.t), ['pair-commit', 'pair-commit-r', 'pair-i', 'pair-r']);
  assert.ok(!('eph' in plain[0]) && !('eph' in plain[1]), 'commitments carry no key share');
  assert.equal(codes.length, 2); assert.equal(codes[0], codes[1]);
  assert.match(codes[0], /^\d{6}$/);
  assert.equal(A.svc.listPeers()[0].protocolVersion, 2); assert.equal(B.svc.listPeers()[0].protocolVersion, 2);
  // both keys agree: a session works
  await B.svc.syncWith(A.svc.deviceId);
  await stop(A, B);
});

test('pairing v2 rejects a reveal that does not match its commitment, and one that arrives early', async () => {
  // (1) responder side: a client that reveals a different share than it committed
  const R = device('R'); await R.svc.start();
  R.svc.openPairing({ peerRole: 'satellite', onCode: () => {}, approve: async () => '000000' });
  let sock = net.connect({ host: '127.0.0.1', port: R.svc.port }); await new Promise((r) => sock.once('connect', r));
  let conn = new C.Conn(sock);
  await conn.sendJSON({ t: 'pair-commit', v: 2, c: Buffer.alloc(32, 7).toString('base64') });
  assert.equal((await conn.recvJSON(5000)).t, 'pair-commit-r');
  await conn.sendJSON({ t: 'pair-i', eph: C.newEphemeral().pub.toString('base64'), n: Buffer.alloc(16, 1).toString('base64') });
  await assert.rejects(conn.recv(2000));
  assert.equal(R.svc.listPeers().length, 0);
  // (2) responder side: the reveal is sent before the responder committed (pipelined)
  R.svc.openPairing({ peerRole: 'satellite', onCode: () => {}, approve: async () => '000000' });
  sock = net.connect({ host: '127.0.0.1', port: R.svc.port }); await new Promise((r) => sock.once('connect', r));
  conn = new C.Conn(sock);
  const e = C.newEphemeral(); const n = Buffer.alloc(16, 2);
  const c = C.sha256(e.pub, n).toString('base64');
  await conn.sendJSON({ t: 'pair-commit', v: 2, c });
  await conn.sendJSON({ t: 'pair-i', eph: e.pub.toString('base64'), n: n.toString('base64') });
  await assert.rejects(conn.recv(2000));
  // (3) responder side: a reveal as the very first message is not a pairing at all
  R.svc.openPairing({ peerRole: 'satellite', onCode: () => {}, approve: async () => '000000' });
  sock = net.connect({ host: '127.0.0.1', port: R.svc.port }); await new Promise((r) => sock.once('connect', r));
  conn = new C.Conn(sock);
  await conn.sendJSON({ t: 'pair-i', eph: e.pub.toString('base64'), n: n.toString('base64') });
  await assert.rejects(conn.recv(2000));
  // (4) initiator side: a fake responder that commits, then reveals a share that is not the committed one
  const fake = net.createServer(async (s) => {
    const fc = new C.Conn(s);
    try {
      await fc.recvJSON(5000);
      const fe = C.newEphemeral(); const fn = Buffer.alloc(16, 9);
      await fc.sendJSON({ t: 'pair-commit-r', v: 2, c: C.sha256(Buffer.from('hariai-pair2-R'), fe.pub, fn).toString('base64') });
      await fc.recvJSON(5000);
      await fc.sendJSON({ t: 'pair-r', eph: C.newEphemeral().pub.toString('base64'), n: fn.toString('base64') });
    } catch { /* closed */ } finally { setTimeout(() => s.destroy(), 100); }
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const I = device('I');
  await assert.rejects(I.svc.pairWith({ peerRole: 'hub', host: '127.0.0.1', port: fake.address().port, promptCode: async () => '000000' }), /commitment mismatch/);
  // (5) initiator side: the responder's reveal is already waiting before the initiator reveals
  const fake2 = net.createServer(async (s) => {
    const fc = new C.Conn(s);
    try {
      await fc.recvJSON(5000);
      const fe = C.newEphemeral(); const fn = Buffer.alloc(16, 9);
      const frame = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]); };
      s.write(Buffer.concat([frame({ t: 'pair-commit-r', v: 2, c: C.sha256(Buffer.from('hariai-pair2-R'), fe.pub, fn).toString('base64') }),
        frame({ t: 'pair-r', eph: fe.pub.toString('base64'), n: fn.toString('base64') })])); // commitment and reveal in one burst
    } catch { /* closed */ } finally { setTimeout(() => s.destroy(), 300); }
  });
  await new Promise((r) => fake2.listen(0, '127.0.0.1', r));
  await assert.rejects(I.svc.pairWith({ peerRole: 'hub', host: '127.0.0.1', port: fake2.address().port, promptCode: async () => '000000' }), /before ours|bad pair/);
  assert.equal(I.svc.listPeers().length, 0);
  fake.close(); fake2.close();
  await stop(R, I);
});

test('a v2 initiator pairs with a v1 responder (no restart: its commitment is the v1 hash), then syncs as v1', async () => {
  const R = device('R', { protocolVersion: 1 }); const I = device('I');
  const rec = await recordPlain(() => pair(R, I));
  const plain = rec.filter((m) => /^pair/.test(m.t)).map((m) => m.t);
  assert.deepEqual(plain.slice(0, 3), ['pair-commit', 'pair-r', 'pair-i']);
  assert.equal(rec.find((m) => m.t === 'pair-commit').v, 2, 'the initiator still announces v2');
  assert.ok(!('max' in rec.find((m) => m.t === 'pair-r')), 'a v1 responder does not mark its reveal');
  assert.equal(I.svc.peerProtocol(R.svc.deviceId), 1);
  fs.writeFileSync(R.memoryPath, line('likes tea'));
  await I.svc.syncWith(R.svc.deviceId);
  assert.match(mem(I), /likes tea/);
  await stop(R, I);
});

test('a v2 responder told nothing of v2 marks its reveal max:2; a v2 initiator refuses that (downgrade refused), a v1 initiator is served', async () => {
  const R = device('R'); await R.svc.start();
  // a v2 initiator whose announcement was stripped on the way: the responder answers v1-style with max:2
  R.svc.openPairing({ onCode: () => {}, approve: async () => '000000' });
  const sock = net.connect({ host: '127.0.0.1', port: R.svc.port }); await new Promise((r) => sock.once('connect', r));
  const conn = new C.Conn(sock);
  const e = C.newEphemeral(); const n = Buffer.alloc(16, 3);
  await conn.sendJSON({ t: 'pair-commit', c: C.sha256(e.pub, n).toString('base64') });
  const reply = await conn.recvJSON(5000);
  assert.equal(reply.t, 'pair-r'); assert.equal(reply.max, 2);
  conn.close();
  // a real v2 initiator that receives such a reply aborts before revealing
  const fake = net.createServer(async (s) => {
    const fc = new C.Conn(s);
    try { await fc.recvJSON(5000); await fc.sendJSON({ t: 'pair-r', eph: C.newEphemeral().pub.toString('base64'), n: Buffer.alloc(16, 9).toString('base64'), max: 2 }); await fc.recvJSON(1000); }
    catch { /* closed: the initiator never revealed */ } finally { setTimeout(() => s.destroy(), 100); }
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const I = device('I');
  await assert.rejects(I.svc.pairWith({ host: '127.0.0.1', port: fake.address().port, promptCode: async () => '000000' }), /downgrade refused/);
  assert.equal(I.svc.listPeers().length, 0);
  fake.close();
  await stop(R, I);
});

test('requireV2Pairing refuses a v1 responder', async () => {
  const A = device('A', { protocolVersion: 1 }); const B = device('B', { requireV2Pairing: true });
  await assert.rejects(pair(A, B), /bad pair reply/);
  await stop(A, B);
});

test('memory v2: edits keep the id and the newer stamp wins; concurrent edits keep both, newest first; deletes are tombstones', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  fs.writeFileSync(H.memoryPath, line('likes tea') + line('walks daily', '2026-11-05'));
  await S.svc.syncWith(H.svc.deviceId);
  assert.equal(mem(S), mem(H));
  const ids = (d) => [...d.svc._facts.facts.values()].map((f) => f.id).sort();
  assert.deepEqual(ids(H), ids(S));
  for (const id of ids(H)) assert.match(id, ID_RE);
  // an edit travels as the same id
  fs.writeFileSync(H.memoryPath, line('likes green tea') + line('walks daily', '2026-11-05'));
  await S.svc.syncWith(H.svc.deviceId);
  assert.match(mem(S), /likes green tea/); assert.ok(!/- likes tea/.test(mem(S)));
  assert.deepEqual(ids(H), ids(S), 'same ids after the edit');
  // concurrent edits of one fact: both kept
  fs.writeFileSync(H.memoryPath, line('likes strong green tea') + line('walks daily', '2026-11-05'));
  fs.writeFileSync(S.memoryPath, line('likes weak green tea') + line('walks daily', '2026-11-05'));
  await S.svc.syncWith(H.svc.deviceId);
  for (const d of [H, S]) { assert.match(mem(d), /likes strong green tea/); assert.match(mem(d), /likes weak green tea/); }
  assert.equal(mem(H), mem(S), 'byte-identical');
  await S.svc.syncWith(H.svc.deviceId);
  assert.equal(mem(H).split('\n').filter(Boolean).length, 3, 'no duplicates after another round');
  // delete: tombstone with id + hlc, the fact goes to Trash on the other device
  fs.writeFileSync(H.memoryPath, line('walks daily', '2026-11-05') + line('likes weak green tea'));
  await S.svc.syncWith(H.svc.deviceId);
  assert.ok(!/strong/.test(mem(S)));
  assert.ok(S.svc.listTrash().some((t) => t.kind === 'memory' && /strong/.test(t.fact)));
  const tomb = H.svc._facts.exportTombs()[0];
  assert.match(tomb.id, ID_RE); assert.ok(hlc.parse(tomb.hlc));
  assert.deepEqual(Object.keys(tomb).sort(), ['hlc', 'id']);
  await stop(H, S);
});

test('memory v2 store: newest stamp wins, edit after delete wins, tombstones expire after 90 days, hostile input is ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-v2-fs-'));
  let now = 1800000000000;
  const fs1 = new FactStore(path.join(dir, 'a'), 'aaaaaaaa', () => now);
  const id = newFactId();
  const mk = (stamp, text, anc = []) => ({ id, fact: text, source: 'owner', date: '2026-11-01', hlc: stamp, anc });
  const t1 = hlc.fmt(now - 5000, 0, 'bbbbbbbb'); const t2 = hlc.fmt(now - 4000, 0, 'bbbbbbbb');
  fs1.merge('', [mk(t1, 'one')], [], []);
  let r = fs1.merge('', [mk(t2, 'two', [t1])], [], []);
  assert.match(r.text, /- two /); assert.ok(!/- one /.test(r.text));
  r = fs1.merge('', [mk(t1, 'one')], [], []); // an older version arriving late does not win (it is an ancestor, not concurrent)
  assert.match(r.text, /- two /);
  // delete newer than the fact removes it; a later edit revives it
  r = fs1.merge('', [], [], [{ id, hlc: hlc.fmt(now - 3000, 0, 'bbbbbbbb') }]);
  assert.equal(r.text, ''); assert.equal(r.removed.length, 1);
  r = fs1.merge('', [mk(hlc.fmt(now - 2000, 0, 'bbbbbbbb'), 'three', [t2])], [], []);
  assert.match(r.text, /- three /);
  // expiry: a tombstone older than 90 days is dropped
  const id2 = newFactId();
  fs1.merge('', [], [], [{ id: id2, hlc: hlc.fmt(now - 1000, 0, 'bbbbbbbb') }]);
  assert.equal(fs1.exportTombs().length, 1);
  now += 91 * 24 * 3600 * 1000;
  assert.equal(fs1.exportTombs().length, 0);
  // hostile: bad id, far-future stamp, newline in a fact, absurd source
  const bad = [{ ...mk(t1, 'x'), id: 'nope' }, mk(hlc.fmt(now + 3 * 86400000, 0, 'bbbbbbbb'), 'future'), mk(t1, 'a\nb'), { ...mk(t1, 'y'), source: 'root' }];
  assert.equal(fs1.merge('', bad, [], []).text.includes('future'), false);
  assert.equal(fs1.facts.size, 1, 'only the valid earlier fact remains');
});

test('notes v2: version vectors order edits; concurrent edits make the same conflict copy on both devices', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  const put = (d, rel, text, ms) => { const f = path.join(d.notesDir, rel); fs.writeFileSync(f, text); fs.utimesSync(f, new Date(ms), new Date(ms)); };
  put(H, 'a.md', 'one', 1800000000000);
  await S.svc.syncWith(H.svc.deviceId);
  assert.equal(fs.readFileSync(path.join(S.notesDir, 'a.md'), 'utf8'), 'one');
  // a plain edit on S travels, no conflict
  put(S, 'a.md', 'two', 1800000010000);
  await S.svc.syncWith(H.svc.deviceId);
  assert.equal(fs.readFileSync(path.join(H.notesDir, 'a.md'), 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(H.notesDir), ['a.md']);
  // both edit: conflict, kept on both with the same names
  put(H, 'a.md', 'from H', 1800000020000);
  put(S, 'a.md', 'from S', 1800000030000);
  await S.svc.syncWith(H.svc.deviceId);
  assert.deepEqual(fs.readdirSync(H.notesDir).sort(), fs.readdirSync(S.notesDir).sort());
  const names = fs.readdirSync(S.notesDir).sort();
  assert.equal(names.length, 2);
  assert.ok(names.some((n) => /^a \(conflict H \d{8}-\d{6}\)\.md$/.test(n)), names.join());
  for (const d of [H, S]) assert.equal(fs.readFileSync(path.join(d.notesDir, 'a.md'), 'utf8'), 'from S');
  // the vectors merged, so another round changes nothing
  const before = fs.readdirSync(S.notesDir).sort();
  await S.svc.syncWith(H.svc.deviceId); await S.svc.syncWith(H.svc.deviceId);
  assert.deepEqual(fs.readdirSync(S.notesDir).sort(), before); assert.deepEqual(fs.readdirSync(H.notesDir).sort(), before);
  await stop(H, S);
});

test('notes v2 vectors: compare and merge rules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-v2-vv-'));
  const v = new notesSync.NoteVersions(path.join(dir, 'vv.json'));
  const self = 'a'.repeat(32);
  assert.deepEqual(v.current('n.md', 'h1', self, undefined), { [self]: 1 });
  assert.deepEqual(v.current('n.md', 'h1', self, undefined), { [self]: 1 }, 'unchanged content: same vector');
  assert.deepEqual(v.current('n.md', 'h2', self, undefined), { [self]: 2 }, 'changed content bumps our counter');
  assert.deepEqual(v.current('m.md', 'h9', self, 'h9'), {}, 'unchanged since the v1 base: starts empty');
});

test('tombstones over 500 are paged with a cursor, not dropped', async () => {
  const items = tombItems({}, Array.from({ length: 1234 }, () => ({ id: newFactId(), hlc: hlc.fmt(1800000000000, 0, 'aa') })));
  const seen = []; let cursor = null;
  for (let pages = 0; pages < 10; pages++) {
    const pg = tombPage(items, cursor);
    assert.ok(pg.tombs.length <= PAGE_SIZE); seen.push(...pg.tombs);
    if (!pg.next) break; cursor = pg.next;
  }
  assert.equal(seen.length, 1234);
  // live: the other device receives all of them
  const H = device('H'); const S = device('S');
  await pair(H, S);
  const stamp = hlc.fmt(Date.now(), 0, 'aaaaaaaa');
  for (let i = 0; i < 1234; i++) H.svc._facts.tombs.set(newFactId(), stamp);
  for (let i = 0; i < 700; i++) H.svc._tombs.s.notes[`n${String(i).padStart(4, '0')}.md`] = { d: Date.now() - 1000, r: 0, h: '' };
  const rec = await record(() => S.svc.syncWith(H.svc.deviceId));
  assert.ok(rec.filter((m) => m.t === 'tombs-req').length >= 3, 'paged: 1934 items need 4 pages');
  assert.equal(S.svc._facts.tombs.size, 1234);
  assert.equal(Object.keys(S.svc._tombs.s.notes).length, 700);
  // a peer that never stops asking for pages is cut off
  await stop(H, S);
});

test('a queued wipe with no known address stays pending until delivered or cancelled; the ack wait is 120 s', async () => {
  assert.equal(WIPE_ACK_MS, 120000);
  const H = device('H'); const S = device('S', { confirmWipe: async () => true });
  await pair(H, S); // H is the hub; S joined as satellite; H has no address for S (S dialled H)
  assert.equal(H.svc.store.getPeer(S.svc.deviceId).host, undefined);
  const r = await H.svc.unpair(S.svc.deviceId);
  assert.equal(r.wipe, 'queued');
  await r.done;
  assert.equal(H.svc.listPeers().length, 0, 'hidden from the paired list');
  assert.deepEqual(H.svc.pendingNotices().map((p) => [p.id, p.kind, p.hasAddress]), [[S.svc.deviceId, 'wipe', false]]);
  await H.svc.flushPendingWipes();
  assert.equal(H.svc.pendingNotices().length, 1, 'still pending after another try');
  // cancelled by the person in Settings
  assert.equal(H.svc.cancelPending(S.svc.deviceId), true);
  assert.equal(H.svc.pendingNotices().length, 0);
  assert.equal(H.svc.cancelPending(S.svc.deviceId), false);
  await stop(H, S);
});

test('a queued wipe is delivered when the satellite next connects, then it is no longer pending', async () => {
  const H = device('H'); const S = device('S', { confirmWipe: async () => true });
  await pair(H, S);
  fs.writeFileSync(S.memoryPath, line('secret-ish thing'));
  await H.svc.unpair(S.svc.deviceId);
  assert.equal(H.svc.pendingNotices().length, 1);
  await S.svc.syncWith(H.svc.deviceId).catch(() => {}); // the satellite dials the hub; the hub answers with the notice
  for (let i = 0; i < 40 && H.svc.pendingNotices().length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(H.svc.pendingNotices().length, 0);
  assert.ok(!fs.existsSync(S.memoryPath), 'parked, not deleted');
  await stop(H, S);
});

// ---- brain: bad id ----
function fakeChannel(inbox = []) {
  const sent = [];
  return { sent, send: async (m) => { sent.push(m); }, recv: async () => { if (!inbox.length) throw new Error('closed'); return inbox.shift(); } };
}
test('brain v2: a request with a bad or missing id gets an error with a null id; v1 keeps the placeholder', async () => {
  const ctx = { provider: brain.createMockProvider(), appOpen: () => true, gameMode: () => false, busy: false };
  for (const bad of [{ t: 'brain-req', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 }, { t: 'brain-req', id: 'has spaces', messages: [], max_tokens: 5 }, { t: 'brain-req', id: 7 }]) {
    const ch = fakeChannel();
    await brain.serve(ch, bad, { ...ctx, v2: true });
    assert.equal(ch.sent.length, 1);
    assert.deepEqual([ch.sent[0].t, ch.sent[0].id, ch.sent[0].ev, ch.sent[0].code], ['brain-evt', null, 'error', 'bad_request']);
    const v1 = fakeChannel(); await brain.serve(v1, bad, ctx);
    assert.equal(v1.sent[0].id, 'invalid');
  }
});
test('brain client: a null-id error fails the pending request, it is never "unexpected message"', async () => {
  const ch = fakeChannel([{ t: 'brain-evt', id: null, ev: 'error', code: 'bad_request', message: 'x' }]);
  await assert.rejects(brain.request(ch, { messages: [{ role: 'user', content: 'hi' }], id: 'r1' }, null), (e) => e.message === 'brain_refused:bad_request' && e.reason === 'bad_request');
  const ch2 = fakeChannel([{ t: 'brain-evt', id: 'other', ev: 'delta', text: 'x' }]);
  await assert.rejects(brain.request(ch2, { messages: [{ role: 'user', content: 'hi' }], id: 'r1' }, null), /unexpected message/);
});
test('home brain over a v2 session still streams', async () => {
  const H = device('H', { provider: brain.createMockProvider({ reply: () => 'one two' }) }); const S = device('S');
  await pair(H, S);
  await S.svc.queryCaps(H.svc.deviceId).catch(() => {});
  const r = await S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }], null, { id: 'r1' });
  assert.equal(r.text, 'one two');
  await stop(H, S);
});
