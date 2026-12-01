// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const C = require('../crypto');
const { createSyncService, isPrivateLan, looksLikeMassDelete } = require('..');
const { Store } = require('../store');
const { Tombstones, TTL_MS, MAX_PER_MESSAGE } = require('../tombstones');
const { mergeMemory, factKey } = require('../memory-merge');
const { SecureChannel } = C;
const { createMockProvider } = require('../brain');
const keychain = require('../keychain');
const roles = require('../roles');
const hlc = require('../hlc');

function device(name, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hari-rdb-${name}-`));
  const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
  const memoryPath = path.join(dir, 'memory.md');
  const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath, notesDir, host: '127.0.0.1', enabled: true, protocolVersion: 1, ...extra });
  return { svc, dir, notesDir, memoryPath };
}
// A listens, B pairs into A (so B is the newcomer). Both people read the digits off the OTHER device.
async function pair(A, B, { peerRoleOnA = 'satellite', peerRoleOnB = 'hub' } = {}) {
  await A.svc.start();
  let setCode; const codeP = new Promise((r) => (setCode = r));
  let setInit; const initP = new Promise((r) => (setInit = r));
  A.svc.openPairing({ onCode: setCode, approve: async () => initP, peerRole: peerRoleOnA });
  await B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, onCode: setInit, promptCode: () => codeP, peerRole: peerRoleOnB });
}
const syncBA = (A, B) => B.svc.syncWith(A.svc.deviceId);
const note = (d, rel, text, mtimeMs) => {
  const abs = path.join(d.notesDir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  if (mtimeMs) fs.utimesSync(abs, new Date(mtimeMs), new Date(mtimeMs));
};
const has = (d, rel) => fs.existsSync(path.join(d.notesDir, ...rel.split('/')));
const mem = (...facts) => facts.map(([f, date]) => `- ${f} (source: owner, date: ${date})`).join('\n') + '\n';
const stop = async (...ds) => { for (const d of ds) await d.svc.stop(); };
const E = { extensions: true };
const stateOf = (d) => JSON.parse(fs.readFileSync(path.join(d.dir, 'data', 'sync', 'state.json'), 'utf8'));

// ---------- pairing: commit-then-reveal ----------
test('pairing is commit-then-reveal: the initiator commits before either share is revealed, and a share that does not match its commitment is rejected', async () => {
  const A = device('A'); const B = device('B');
  const order = [];
  const orig = C.Conn.prototype.sendJSON;
  C.Conn.prototype.sendJSON = function sendJSON(o) { if (/^pair-/.test(o.t)) order.push(o); return orig.call(this, o); };
  try { await pair(A, B); } finally { C.Conn.prototype.sendJSON = orig; }
  assert.deepEqual(order.map((m) => m.t), ['pair-commit', 'pair-r', 'pair-i']);
  const [commit, , reveal] = order;
  assert.deepEqual(Buffer.from(commit.c, 'base64'), C.sha256(Buffer.from(reveal.eph, 'base64'), Buffer.from(reveal.n, 'base64')));
  assert.ok(!('eph' in commit), 'the commit carries no key share');
  assert.equal(A.svc.listPeers().length, 1);

  // A man in the middle that tries to choose its share after seeing the other one: commit first, then reveal something else.
  const C2 = device('C2'); await C2.svc.start();
  C2.svc.openPairing({ onCode: () => {}, approve: async () => '000000' });
  const sock = net.connect({ host: '127.0.0.1', port: C2.svc.port });
  await new Promise((r) => sock.once('connect', r));
  const conn = new C.Conn(sock);
  await conn.sendJSON({ t: 'pair-commit', c: Buffer.alloc(32, 7).toString('base64') });
  const r = await conn.recvJSON(5000); assert.equal(r.t, 'pair-r');
  const e = C.newEphemeral();
  await conn.sendJSON({ t: 'pair-i', eph: e.pub.toString('base64'), n: Buffer.alloc(16, 1).toString('base64') });
  await assert.rejects(conn.recv(2000)); // the responder drops the connection
  assert.equal(C2.svc.listPeers().length, 0);
  await stop(A, C2);
});

// ---------- roles ----------
test('first device is hub, a newly paired device joins as satellite, each records the other locally', async () => {
  const A = device('A'); const B = device('B');
  assert.equal(A.svc.role, 'hub'); assert.equal(B.svc.role, 'hub');
  await pair(A, B);
  assert.equal(A.svc.role, 'hub'); assert.equal(B.svc.role, 'satellite');
  assert.equal(A.svc.listPeers()[0].role, 'satellite');
  assert.equal(B.svc.listPeers()[0].role, 'hub');
  await stop(A);
});

test('settings override auto; a configured hub name stays hub even when it joins; the person can re-record a peer role', async () => {
  const A = device('A'); const M = device('Hari-MacBook', { hubNames: ['macbook'] });
  await pair(A, M, { peerRoleOnB: 'hub' }); // the person says the device being joined is also a hub
  assert.equal(M.svc.role, 'hub');
  assert.equal(M.svc.hubConflict, true);
  assert.equal(M.svc.setRole('satellite'), 'satellite');
  assert.equal(M.svc.hubConflict, false);
  assert.throws(() => M.svc.setRole('boss'), /bad_role/);
  M.svc.setRole('auto');
  assert.equal(M.svc.role, 'hub');
  M.svc.setPeerRole(A.svc.deviceId, 'hub');
  assert.equal(M.svc.listPeers()[0].role, 'hub');
  assert.throws(() => M.svc.setPeerRole(A.svc.deviceId, 'boss'), /bad_role/);
  await stop(A);
});

test('a role is never taken from a peer: no message carries one, and a claim in an offer changes nothing', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  // S speaks a hostile offer on a real authenticated session, claiming to be a hub with everything cached.
  const orig = C.SecureChannel.prototype.send; const sent = [];
  C.SecureChannel.prototype.send = function send(o) { sent.push(o); if (o.t === 'offer') o = { ...o, role: 'hub', sens: true, caps: ['model'] }; return orig.call(this, o); };
  try { await syncBA(H, S); } finally { C.SecureChannel.prototype.send = orig; }
  for (const m of sent) if (m.t === 'offer' || m.t === 'reply') for (const k of ['role', 'caps', 'sens']) assert.ok(!(k in m), `we never send ${k}`);
  assert.equal(H.svc.listPeers()[0].role, 'satellite'); // H's own record, untouched
  assert.equal(H.svc.role, 'hub');
  await stop(H);
});

test('satellite to satellite never exchanges sensitive data; settings still can', async () => {
  const H = device('H'); const S1 = device('S1'); const S2 = device('S2');
  await pair(H, S1); await pair(S1, S2);
  assert.equal(S2.svc.role, 'satellite');
  fs.writeFileSync(S1.memoryPath, mem(['likes tea', '2026-11-01']));
  note(S1, 'a.md', 'secret plans');
  // S1 recorded S2 as a satellite and S2 recorded S1 as a hub; make S2's record true to the setup
  S2.svc.setPeerRole(S1.svc.deviceId, 'satellite');
  await S2.svc.syncWith(S1.svc.deviceId);
  assert.equal(fs.existsSync(S2.memoryPath), false);
  assert.equal(has(S2, 'a.md'), false);
  await stop(H, S1);
});

test('satellite cache policy: a satellite that does not cache notes never receives them', async () => {
  const H = device('H'); const S = device('S', { cache: { memory: true, notes: false } });
  await pair(H, S);
  note(H, 'n.md', 'hub note'); fs.writeFileSync(H.memoryPath, mem(['fact one', '2026-11-01']));
  await syncBA(H, S);
  assert.equal(has(S, 'n.md'), false);
  assert.match(fs.readFileSync(S.memoryPath, 'utf8'), /fact one/);
  await stop(H);
});

test('capabilities: missing parts become cards; caps/caps-r reports what the hub offers and never changes a role', async () => {
  const c = roles.describeCapabilities({ role: 'hub', have: { tailscale: false, model: false, voice: undefined, peers: false }, peers: [] });
  assert.deepEqual(c.missing.map((m) => m.id), ['tailscale', 'model', 'peers']);
  const d = roles.describeCapabilities({ role: 'satellite', have: { tailscale: true, model: false, peers: true }, peers: [{ name: 'Mac', role: 'hub', capabilities: ['brain'] }] });
  assert.ok(d.have.includes('home-brain')); assert.equal(d.missing.length, 0);
  const e = roles.describeCapabilities({ role: 'satellite', have: { tailscale: true, model: true, peers: false }, peers: [] });
  assert.ok(e.missing.some((m) => m.id === 'hub'));
  const H = device('H', { provider: createMockProvider(), probes: { voice: () => false }, advertisedCaps: () => ['pc_manager', 'bogus'] });
  const cap = await H.svc.capabilities();
  assert.ok(cap.missing.some((m) => m.id === 'voice')); assert.ok(cap.have.includes('model'));
  const S = device('S'); await pair(H, S);
  const r = await S.svc.queryCaps(H.svc.deviceId);
  assert.equal(r.spec, 1); assert.equal(r.role, 'hub'); assert.equal(r.brainServing, true);
  assert.deepEqual(r.features, ['memory', 'notes', 'settings', 'brain', 'pc_manager']);
  assert.deepEqual(S.svc.listPeers()[0].capabilities, r.features);
  assert.equal(S.svc.listPeers()[0].role, 'hub');
  await stop(H);
});

// ---------- unpair and wipe ----------
test('hub unpairs a satellite: the wipe is delivered, confirmed on the satellite, and goes to Trash (not deleted)', async () => {
  const H = device('H', E); let asked = 0;
  const S = device('S', { ...E, confirmWipe: async () => { asked++; return true; } });
  await pair(H, S);
  fs.writeFileSync(H.memoryPath, mem(['fact one', '2026-11-01'])); note(H, 'a.md', 'hello');
  await syncBA(H, S);
  assert.equal(has(S, 'a.md'), true);
  await S.svc.start();
  H.svc.store.touchPeer(S.svc.deviceId, { host: '127.0.0.1', port: S.svc.port });
  const r = await H.svc.unpair(S.svc.deviceId);
  assert.equal(r.wipe, 'queued');
  assert.equal(H.svc.listPeers().length, 0);
  await r.done;
  assert.equal(asked, 1);
  assert.equal(has(S, 'a.md'), false);
  assert.equal(fs.existsSync(S.memoryPath), false);
  assert.equal(S.svc.listPeers().length, 0);
  assert.equal(H.svc.store.pending().length, 0);
  assert.equal(has(H, 'a.md'), true);
  const parked = path.join(S.dir, 'data', 'sync', 'trash', 'wipe');
  const stamp = fs.readdirSync(parked)[0];
  assert.equal(fs.readFileSync(path.join(parked, stamp, 'notes', 'a.md'), 'utf8'), 'hello');
  assert.match(fs.readFileSync(path.join(parked, stamp, 'memory', 'memory.md'), 'utf8'), /fact one/);
  await stop(H, S);
});

test('a wipe the person declines is refused and nothing is touched', async () => {
  const H = device('H', E); const S = device('S', { ...E, confirmWipe: async () => false });
  await pair(H, S);
  note(H, 'a.md', 'hello'); await syncBA(H, S);
  await S.svc.start();
  H.svc.store.touchPeer(S.svc.deviceId, { host: '127.0.0.1', port: S.svc.port });
  const r = await H.svc.unpair(S.svc.deviceId); await r.done;
  assert.equal(has(S, 'a.md'), true);
  assert.equal(S.svc.listPeers().length, 1);
  await stop(H, S);
});

test('wipe is accepted only from the peer recorded locally as hub, never from a peer that merely behaves like one', async () => {
  // P really is the hub, but D recorded it as a satellite (the person said so), so D refuses its wipe even though D confirms everything.
  const P = device('P', E); const D = device('D', { ...E, confirmWipe: async () => true });
  await pair(P, D, { peerRoleOnB: 'satellite' });
  assert.equal(D.svc.role, 'hub', 'the person said the other one is a satellite, so pairing does not turn this one into a satellite');
  D.svc.setRole('satellite'); // here the person makes D a satellite anyway
  assert.equal(D.svc.role, 'satellite');
  assert.equal(D.svc.listPeers()[0].role, 'satellite');
  note(D, 'a.md', 'keep me'); // satellite to satellite exchanges nothing, so put the note there directly
  await D.svc.start();
  P.svc.store.touchPeer(D.svc.deviceId, { host: '127.0.0.1', port: D.svc.port });
  const r = await P.svc.unpair(D.svc.deviceId); await r.done;
  assert.equal(has(D, 'a.md'), true);
  // and a hub never obeys a wipe at all
  const H = device('H', { ...E, confirmWipe: async () => true }); const S = device('S', E);
  await pair(H, S); note(H, 'k.md', 'keep'); await syncBA(H, S);
  S.svc.store.setPending(H.svc.deviceId, 'wipe');
  await S.svc.start();
  await S.svc.flushPendingWipes();
  assert.equal(has(H, 'k.md'), true);
  await stop(P, D, H, S);
});

test('wipe queued while the satellite is offline is delivered when it next connects', async () => {
  const H = device('H', E); const S = device('S', { ...E, confirmWipe: async () => true });
  await pair(H, S);
  note(H, 'a.md', 'hello'); await syncBA(H, S);
  const r = await H.svc.unpair(S.svc.deviceId);
  assert.equal(r.wipe, 'queued'); await r.done;
  assert.equal(H.svc.store.pending().length, 1);
  const res = await syncBA(H, S);
  assert.equal(res.ended, 'wipe');
  assert.equal(has(S, 'a.md'), false);
  assert.equal(S.svc.listPeers().length, 0);
  for (let i = 0; i < 50 && H.svc.store.pending().length; i++) await new Promise((x) => setTimeout(x, 20));
  assert.equal(H.svc.store.pending().length, 0);
  await stop(H);
});

test('a satellite unpairing from its hub moves its own cache to Trash; without extensions unpair only drops the key', async () => {
  const H = device('H', E); const S = device('S', E);
  await pair(H, S);
  note(H, 'a.md', 'hello'); fs.writeFileSync(H.memoryPath, mem(['fact one', '2026-11-01']));
  await syncBA(H, S);
  const r = await S.svc.unpair(H.svc.deviceId);
  assert.equal(r.wipe, 'local');
  assert.equal(has(S, 'a.md'), false); assert.equal(fs.existsSync(S.memoryPath), false);
  assert.ok(fs.existsSync(path.join(S.dir, 'data', 'sync', 'trash', 'wipe')));
  await r.done;
  assert.equal(has(H, 'a.md'), true);
  const H2 = device('H2'); const S2 = device('S2'); await pair(H2, S2);
  const r2 = await H2.svc.unpair(S2.svc.deviceId);
  assert.equal(r2.wipe, null); assert.equal(H2.svc.store.pending().length, 0); assert.equal(H2.svc.listPeers().length, 0);
  await stop(H, H2);
});

// ---------- deletes ----------
test('deleted note does not come back; it goes to Trash on the other device and can be restored', async () => {
  const H = device('H', E); const S = device('S', E);
  await pair(H, S);
  note(H, 'a.md', 'one'); note(H, 'dir/b.md', 'two'); note(H, 'c.md', 'three'); note(H, 'd.md', 'four'); note(H, 'e.md', 'five');
  await syncBA(H, S);
  assert.equal(has(S, 'a.md'), true);
  fs.rmSync(path.join(H.notesDir, 'a.md'));
  await syncBA(H, S);
  assert.equal(has(S, 'a.md'), false); assert.equal(has(H, 'a.md'), false);
  await syncBA(H, S); await syncBA(H, S);
  assert.equal(has(S, 'a.md'), false); assert.equal(has(H, 'a.md'), false);
  assert.equal(has(S, 'dir/b.md'), true);
  const trash = S.svc.listTrash().filter((t) => t.kind === 'note');
  assert.equal(trash.length, 1); assert.equal(trash[0].path, 'a.md');
  assert.equal(fs.readFileSync(path.join(S.dir, 'data', 'sync', 'trash', 'notes', String(trash[0].deletedAt), 'a.md'), 'utf8'), 'one');
  S.svc.restoreNote('a.md', trash[0].deletedAt);
  await syncBA(H, S);
  assert.equal(fs.readFileSync(path.join(H.notesDir, 'a.md'), 'utf8'), 'one');
  assert.equal(has(S, 'a.md'), true);
  await stop(H);
});

test('delete via deleteNote on the satellite reaches the hub; an edit made after the delete wins', async () => {
  const H = device('H', E); const S = device('S', E);
  await pair(H, S);
  note(H, 'a.md', 'one'); note(H, 'b.md', 'bee'); note(H, 'c.md', 'c'); note(H, 'd.md', 'd'); note(H, 'e.md', 'e'); await syncBA(H, S);
  assert.equal(S.svc.deleteNote('a.md'), true);
  assert.equal(S.svc.deleteNote('../x.md'), false);
  S.svc.deleteNote('b.md');
  note(H, 'b.md', 'bee edited later', Date.now() + 5000);
  await syncBA(H, S);
  assert.equal(has(H, 'a.md'), false);
  assert.equal(fs.readFileSync(path.join(H.notesDir, 'b.md'), 'utf8'), 'bee edited later');
  assert.equal(fs.readFileSync(path.join(S.notesDir, 'b.md'), 'utf8'), 'bee edited later');
  await stop(H);
});

test('without extensions a delete is still kept and honored locally (the note does not come back), but it is not announced', async () => {
  const H = device('H'); const S = device('S');
  await pair(H, S);
  note(H, 'a.md', 'one'); await syncBA(H, S);
  fs.rmSync(path.join(H.notesDir, 'a.md'));
  await syncBA(H, S);
  assert.equal(has(H, 'a.md'), false, 'the peer still has it, but it must not be fetched back');
  assert.ok(stateOf(H).notes['a.md'] && stateOf(H).notes['a.md'].d > 0, 'tombstone kept');
  assert.equal(has(S, 'a.md'), true, 'spec 1 does not announce the delete');
  await syncBA(H, S);
  assert.equal(has(H, 'a.md'), false);
  await stop(H);
});

test('a missing notes folder never creates tombstones, and the notes stay on the other device', async () => {
  const H = device('H', E); const S = device('S', E);
  await pair(H, S);
  note(H, 'only.md', 'solo'); await syncBA(H, S);
  assert.equal(has(S, 'only.md'), true);
  fs.rmSync(S.notesDir, { recursive: true, force: true }); // an unmounted drive, a moved folder
  await syncBA(H, S);
  assert.deepEqual(stateOf(S).notes, {});
  assert.deepEqual(stateOf(H).notes, {});
  assert.equal(has(H, 'only.md'), true);
  await stop(H);
});

test('a mass delete (most notes vanish at once) is held back, not announced', async () => {
  const H = device('H', E); const S = device('S', E);
  await pair(H, S);
  for (let i = 0; i < 6; i++) note(H, `n${i}.md`, `note ${i}`);
  await syncBA(H, S);
  for (let i = 0; i < 5; i++) fs.rmSync(path.join(S.notesDir, `n${i}.md`));
  const res = await syncBA(H, S);
  assert.equal(res.deletesHeld, 5);
  assert.deepEqual(stateOf(S).notes, {});
  assert.equal(has(H, 'n0.md'), true);
  assert.equal(looksLikeMassDelete(1, 1, false), false);
  assert.equal(looksLikeMassDelete(51, 500, false), true);
  await stop(H);
});

test('deleted memory fact stays deleted, lands in Trash, and can be restored', async () => {
  const H = device('H', E); const S = device('S', E);
  await pair(H, S);
  fs.writeFileSync(H.memoryPath, mem(['likes tea', '2026-11-01'], ['lives in Leeds', '2026-11-02']));
  await syncBA(H, S);
  assert.equal(S.svc.deleteMemoryFact('Likes  tea'), true);
  assert.doesNotMatch(fs.readFileSync(S.memoryPath, 'utf8'), /likes tea/);
  await syncBA(H, S); await syncBA(H, S);
  for (const d of [H, S]) {
    const t = fs.readFileSync(d.memoryPath, 'utf8');
    assert.doesNotMatch(t, /likes tea/); assert.match(t, /lives in Leeds/);
  }
  assert.equal(H.svc.listTrash().some((t) => t.kind === 'memory' && t.fact === 'likes tea'), true);
  assert.equal(S.svc.restoreMemoryFact('likes tea'), true);
  await syncBA(H, S);
  assert.match(fs.readFileSync(H.memoryPath, 'utf8'), /likes tea/);
  await stop(H);
});

test('tombstones: memory merge honours them, a later-dated re-add wins, they expire after 90 days, hostile ones are ignored', () => {
  const tombs = { 'likes tea': { d: Date.parse('2026-11-10T12:00:00Z'), r: 0 } };
  assert.doesNotMatch(mergeMemory(mem(['likes tea', '2026-11-01']), mem(['likes tea', '2026-11-05']), tombs), /likes tea/);
  assert.match(mergeMemory('', mem(['likes tea', '2026-11-12']), tombs), /likes tea/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-tomb-'));
  let clock = Date.now();
  const t = new Tombstones(dir, () => clock);
  t.markNoteDeleted('a.md', ''); t.markFactDeleted('x'); t.save();
  clock += TTL_MS - 1000;
  assert.ok(t.activeNote('a.md')); t.prune(); assert.ok(t.activeFact('x'));
  clock += 2000; t.prune();
  assert.equal(t.activeNote('a.md'), null); assert.equal(t.activeFact('x'), null);
  t.mergeIn({ notes: { '../evil.md': { d: 1, r: 0 }, 'ok.md': { d: 'x' } }, memory: { '': { d: 1 } } });
  assert.deepEqual(t.exportTombs(), { notes: {}, memory: {} });
});

test('tombstones are capped per message: only the first 500 (notes, then facts, code-unit order) are taken', () => {
  const t = new Tombstones(fs.mkdtempSync(path.join(os.tmpdir(), 'hari-cap-')), () => 1800000000000);
  const notes = {}; const memory = {};
  for (let i = 0; i < 700; i++) notes[`n${String(i).padStart(4, '0')}.md`] = { d: 5, r: 0 };
  for (let i = 0; i < 10; i++) memory[`fact ${i}`] = { d: 5, r: 0 };
  t.mergeIn({ notes, memory });
  assert.equal(Object.keys(t.s.notes).length, MAX_PER_MESSAGE);
  assert.equal(Object.keys(t.s.memory).length, 0);
  assert.ok(t.s.notes['n0499.md']); assert.ok(!t.s.notes['n0500.md']);
});

// ---------- home brain ----------
test('home brain streams brain-evt from a paired device; refused in Game Mode, app closed, without a model, or for a bad request', async () => {
  let game = false; let open = true;
  const H = device('H', { provider: createMockProvider({ reply: () => 'one two three four' }), gameMode: () => game, appOpen: () => open });
  const S = device('S');
  await pair(H, S);
  const got = [];
  const res = await S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }], (t) => got.push(t));
  assert.equal(res.text, 'one two three four'); assert.equal(got.length, 4); assert.equal(res.stopReason, 'end_turn');
  game = true;
  await assert.rejects(S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }]), /brain_refused:game_mode/);
  game = false; open = false;
  await assert.rejects(S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }]), /brain_refused:not_open/);
  open = true;
  await assert.rejects(S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'bogus', content: 'hi' }]), /brain_refused:bad_request/);
  await assert.rejects(S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'hi' }], null, { id: 'bad id!' }), /unexpected message/); // the hub answers id "invalid", which the client does not accept
  const N = device('N'); await pair(N, S);
  await assert.rejects(S.svc.askHomeBrain(N.svc.deviceId, [{ role: 'user', content: 'hi' }]), /brain_refused:no_model/);
  await stop(H, N);
});

test('brain-cancel stops the generation with stop_reason cancelled', async () => {
  const H = device('H', { provider: createMockProvider({ reply: () => Array.from({ length: 200 }, (_, i) => `w${i} `).join(''), delayMs: 5 }) });
  const S = device('S'); await pair(H, S);
  const ac = new AbortController(); let n = 0;
  const res = await S.svc.askHomeBrain(H.svc.deviceId, [{ role: 'user', content: 'go' }], () => { if (++n === 3) ac.abort(); }, { signal: ac.signal });
  assert.equal(res.stopReason, 'cancelled'); assert.ok(res.tokens < 200);
  await stop(H);
});

test('home brain is for paired devices only', async () => {
  const H = device('H', { provider: createMockProvider() }); const X = device('X');
  await H.svc.start();
  const peer = { id: 'a'.repeat(32), pairKey: Buffer.alloc(32, 1).toString('base64'), host: '127.0.0.1', port: H.svc.port };
  X.svc.store.addPeer({ ...peer, name: 'H' });
  await assert.rejects(X.svc.askHomeBrain(peer.id, [{ role: 'user', content: 'hi' }]));
  await H.svc.stop();
});

// ---------- transport ----------
test('LAN mode drops connections from outside the private ranges and never binds a wildcard', async () => {
  assert.equal(isPrivateLan('192.168.1.5'), true); assert.equal(isPrivateLan('::ffff:10.0.0.2'), true);
  assert.equal(isPrivateLan('172.32.0.1'), false); assert.equal(isPrivateLan('100.64.0.1'), false); assert.equal(isPrivateLan('127.0.0.1'), false);
  const A = device('A', { host: undefined, transport: 'lan', lanIps: () => ['127.0.0.1'] });
  await A.svc.start();
  assert.equal(A.svc._address().address, '127.0.0.1');
  A.svc.openPairing({ onCode: () => {}, approve: async () => '000000' });
  const B = device('B');
  await assert.rejects(B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, promptCode: async () => '000000' })); // loopback is not a private LAN peer
  assert.equal(A.svc.listPeers().length, 0);
  await stop(A);
});

// ---------- ordering primitives (not on the wire yet) ----------
test('hybrid logical clock orders events and refuses a far-future remote stamp; version vectors detect concurrent edits', () => {
  let s = { l: 0, c: 0 }; let a; let b;
  [a, s] = hlc.tick(s, 1000, 'aa'); [b, s] = hlc.tick(s, 900, 'aa');
  assert.ok(a < b); // the clock never goes backwards
  const r = hlc.receive(s, hlc.fmt(5000, 3, 'bb'), 1000, 'aa');
  assert.ok(r[0] > hlc.fmt(5000, 3, 'bb'));
  assert.equal(hlc.receive(s, hlc.fmt(1000 + hlc.MAX_DRIFT_MS + 1, 0, 'bb'), 1000, 'aa'), null);
  assert.equal(hlc.vvCompare({ a: 2, b: 1 }, { a: 1, b: 2 }), 'concurrent');
  assert.equal(hlc.vvCompare({ a: 1 }, { a: 2 }), 'before');
  assert.deepEqual(hlc.vvMerge({ a: 2, b: 1 }, { a: 1, b: 2 }), { a: 2, b: 2 });
});

// ---------- keychain ----------
function fakeKeychain() {
  const m = new Map();
  return { name: 'fake', available: () => true, get: (a) => (m.has(a) ? m.get(a) : null), set: (a, s) => m.set(a, s), delete: (a) => m.delete(a), m };
}

test('pair keys go to the keychain adapter, not peers.json, and are removed on unpair', async () => {
  const kc = fakeKeychain();
  const H = device('H'); const S = device('S', { keychain: kc });
  await pair(H, S);
  assert.equal(S.svc.keyStorage, 'fake');
  assert.equal(kc.m.size, 1);
  const raw = fs.readFileSync(path.join(S.dir, 'data', 'sync', 'peers.json'), 'utf8');
  assert.ok(!raw.includes(kc.m.values().next().value));
  assert.ok(await syncBA(H, S));
  await S.svc.unpair(H.svc.deviceId);
  assert.equal(kc.m.size, 0);
  await stop(H);
});

test('keychain failure falls back to the owner-only file, and file keys migrate into a keychain later', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-kc-'));
  const broken = { name: 'broken', available: () => true, get: () => { throw new Error('x'); }, set: () => { throw new Error('x'); }, delete: () => {} };
  const s1 = new Store(dir, 'D', { keychain: broken });
  const id = 'b'.repeat(32);
  s1.addPeer({ id, name: 'P', pairKey: 'KEY1', pairedAt: 'now' });
  assert.equal(s1.getPeer(id).pairKey, 'KEY1');
  const kc = fakeKeychain();
  const s2 = new Store(dir, 'D', { keychain: kc });
  assert.equal(kc.m.get(`pair:${id}`), 'KEY1');
  assert.equal(s2.getPeer(id).pairKey, 'KEY1');
  assert.ok(!fs.readFileSync(path.join(dir, 'sync', 'peers.json'), 'utf8').includes('KEY1'));
});

test('macOS adapter drives the `security` CLI; chooseKeychain picks by platform', () => {
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, ...args]); return args[0] === 'find-generic-password' ? 'sekret\n' : ''; };
  const mac = keychain.macKeychain({ exec, platform: 'darwin' });
  mac.set('pair:x', 'sekret');
  assert.equal(mac.get('pair:x'), 'sekret');
  mac.delete('pair:x');
  assert.deepEqual(calls.map((c) => c[1]), ['add-generic-password', 'find-generic-password', 'delete-generic-password']);
  assert.equal(keychain.chooseKeychain({ dir: os.tmpdir(), platform: 'darwin', exec }).name, 'macos-keychain');
  assert.equal(keychain.chooseKeychain({ dir: os.tmpdir(), platform: 'linux' }), null);
  const ss = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-ss-'));
  const e = keychain.chooseKeychain({ dir, platform: 'win32', safeStorage: ss });
  assert.equal(e.name, 'electron-safestorage');
  e.set('a', 'v'); assert.equal(e.get('a'), 'v');
  assert.ok(!fs.readdirSync(dir).some((f) => fs.readFileSync(path.join(dir, f), 'utf8') === 'v'));
});

test('Windows DPAPI adapter round-trips through PowerShell and stores only ciphertext', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-dpapi-'));
  const kc = keychain.chooseKeychain({ dir });
  assert.equal(kc.name, 'windows-dpapi');
  kc.set('pair:test', 'correct horse battery staple');
  assert.equal(kc.get('pair:test'), 'correct horse battery staple');
  for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes('correct horse'));
  kc.delete('pair:test'); assert.equal(kc.get('pair:test'), null);
});

// ---------- round 2 review fixes ----------
const factLine = (i, date = '2026-11-01') => `- fact number ${i} (source: owner, date: ${date})`;
test('a fact saved while the initiator waits for the peer is not lost by the merge (stale read)', async () => {
  const A = device('A', E); const B = device('B', E);
  await pair(A, B);
  fs.writeFileSync(A.memoryPath, factLine(1) + '\n'); fs.writeFileSync(B.memoryPath, factLine(2) + '\n');
  const orig = SecureChannel.prototype.recv;
  SecureChannel.prototype.recv = async function recv(...a) {
    const m = await orig.apply(this, a);
    if (m && m.t === 'reply') fs.appendFileSync(B.memoryPath, factLine(3) + '\n'); // the person saves a fact during the sync
    return m;
  };
  try { await syncBA(A, B); } finally { SecureChannel.prototype.recv = orig; }
  const text = fs.readFileSync(B.memoryPath, 'utf8');
  for (const n of [1, 2, 3]) assert.ok(text.includes(`fact number ${n} `), 'fact ' + n + ' survives');
  await stop(A, B);
});

test('an unreadable peers.json never creates a new identity or clears pairings (fail closed); the .bak recovers the same identity', async () => {
  const A = device('A'); const B = device('B');
  await pair(A, B);
  const dataDir = path.join(B.dir, 'data'); const file = path.join(dataDir, 'sync', 'peers.json');
  const id = B.svc.deviceId;
  assert.equal(B.svc.listPeers().length, 1);
  await stop(A, B);
  fs.writeFileSync(file, '{ torn write');
  const again = () => new Store(dataDir, 'B');
  assert.equal(again().self.id, id, 'the .bak has the identity and the pairing');
  assert.equal(Object.keys(again().data.peers).length, 1);
  fs.rmSync(file + '.bak', { force: true });
  fs.writeFileSync(file, '{ torn write');
  assert.throws(again, (e) => e.code === 'sync_store_unreadable');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ torn write', 'the damaged file is left alone, not overwritten');
});

test('a missing peers.json is a new device (only ENOENT means new)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-new-'));
  const s = new Store(dir, 'N');
  assert.ok(s.self.id); assert.equal(s.data.role.setting, 'auto');
});

test('satellite to satellite: a want list cannot pull notes the plan forbids', async () => {
  const A = device('A', E); const B = device('B', E);
  await pair(A, B); A.svc.setRole('satellite'); B.svc.setRole('satellite');
  note(A, 'secret.md', 'private');
  const sent = [];
  const origSend = SecureChannel.prototype.send;
  SecureChannel.prototype.send = function send(o) { if (o && o.t === 'file') sent.push(o.path); if (o && o.t === 'want') o = { ...o, paths: ['secret.md'] }; return origSend.call(this, o); };
  try { await syncBA(A, B).catch(() => {}); } finally { SecureChannel.prototype.send = origSend; }
  assert.deepEqual(sent, [], 'no file is sent between two satellites');
  assert.equal(has(B, 'secret.md'), false);
  await stop(A, B);
});

test('a failed pairing leaves the role alone', async () => {
  const A = device('A'); const B = device('B');
  await A.svc.start();
  let setCode; const codeP = new Promise((r) => (setCode = r));
  A.svc.openPairing({ onCode: setCode, approve: async () => null }); // the other person declines
  await assert.rejects(B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, onCode: () => {}, promptCode: () => codeP, timeoutMs: 3000 }));
  assert.equal(B.svc.role, 'hub');
  assert.equal(B.svc.listPeers().length, 0);
  await stop(A, B);
});

test('forgetAll leaves a working service: new identity, role set, pairing works again', async () => {
  const A = device('A'); const B = device('B'); const C3 = device('C3');
  await pair(A, B);
  const before = A.svc.deviceId;
  A.svc.forgetAll();
  assert.notEqual(A.svc.deviceId, before); assert.equal(A.svc.role, 'hub'); assert.equal(A.svc.listPeers().length, 0);
  let setCode; const codeP = new Promise((r) => (setCode = r)); let setInit; const initP = new Promise((r) => (setInit = r));
  A.svc.openPairing({ onCode: setCode, approve: async () => initP }); // already listening: only the pairing window is reopened
  await C3.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, onCode: setInit, promptCode: () => codeP });
  assert.equal(A.svc.listPeers().length, 1);
  await stop(A, B, C3);
});

test('a peer tombstone batch that would delete most of our facts is held and nothing is deleted', async () => {
  const A = device('A', E); const B = device('B', E);
  await pair(A, B);
  const facts = Array.from({ length: 60 }, (_, i) => factLine(i));
  fs.writeFileSync(A.memoryPath, facts.join('\n') + '\n'); fs.writeFileSync(B.memoryPath, facts.join('\n') + '\n');
  const tomb = {};
  for (let i = 0; i < 60; i++) tomb[factKey({ fact: `fact number ${i}`, source: 'owner', date: '2026-11-01' })] = { d: Date.now(), r: 0 };
  const orig = SecureChannel.prototype.recv;
  SecureChannel.prototype.recv = async function recv(...a) { const m = await orig.apply(this, a); if (m && m.t === 'reply') m.tombs = { notes: {}, memory: tomb }; return m; };
  let res;
  try { res = await syncBA(A, B); } finally { SecureChannel.prototype.recv = orig; }
  assert.equal(fs.readFileSync(B.memoryPath, 'utf8').split('\n').filter(Boolean).length, 60, 'no fact was deleted');
  assert.ok(res.deletesHeld >= 1, 'the held deletes are reported');
  await stop(A, B);
});

test('settings sync refuses far-future timestamps and huge values', () => {
  const { mergeSettings } = require('../settings-sync');
  const now = Date.now();
  const patch = mergeSettings({ theme: { value: 'dark', updatedAt: now } }, {
    theme: { value: 'light', updatedAt: now + 365 * 24 * 3600 * 1000 }, accent: { value: 'x'.repeat(5000), updatedAt: now },
  }, ['theme', 'accent']);
  assert.deepEqual(patch, {});
});

test('a quiet stranger cannot hold every socket, and junk does not burn the pairing window', async () => {
  const A = device('A'); await A.svc.start();
  A.svc.openPairing({ onCode: () => {}, approve: async () => '000000', timeoutMs: 60000 });
  const strangers = [];
  for (let i = 0; i < 3; i++) { const s = net.connect({ host: '127.0.0.1', port: A.svc.port }); await new Promise((r) => s.once('connect', r)); strangers.push(s); }
  const sock = net.connect({ host: '127.0.0.1', port: A.svc.port }); // a 4th from the same source is dropped at once
  await new Promise((r) => sock.once('close', r));
  for (const s of strangers) s.destroy();
  await new Promise((r) => setTimeout(r, 100));
  const s2 = net.connect({ host: '127.0.0.1', port: A.svc.port }); await new Promise((r) => s2.once('connect', r));
  const conn = new C.Conn(s2); await conn.sendJSON({ t: 'pair-commit', c: 'not base64 32' }); await new Promise((r) => setTimeout(r, 150)); s2.destroy();
  const B = device('B');
  let setInit; const initP = new Promise((r) => (setInit = r)); let setCode; const codeP = new Promise((r) => (setCode = r));
  A.svc.openPairing({ onCode: setCode, approve: async () => initP, timeoutMs: 60000 });
  await B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, onCode: setInit, promptCode: () => codeP });
  assert.equal(A.svc.listPeers().length, 1);
  await stop(A, B);
});

test('a peer with no recorded role exchanges nothing; an unspecified role at pairing is recorded as satellite', async () => {
  const A = device('A', E); const B = device('B', E);
  await A.svc.start();
  let setCode; const codeP = new Promise((r) => (setCode = r)); let setInit; const initP = new Promise((r) => (setInit = r));
  A.svc.openPairing({ onCode: setCode, approve: async () => initP }); // no peerRole given
  await B.svc.pairWith({ host: '127.0.0.1', port: A.svc.port, onCode: setInit, promptCode: () => codeP }); // none given here either
  assert.equal(A.svc.listPeers()[0].role, 'satellite');
  assert.equal(B.svc.listPeers()[0].role, 'satellite');
  fs.writeFileSync(A.memoryPath, factLine(1) + '\n'); note(A, 'n.md', 'x');
  await syncBA(A, B);
  assert.equal(fs.existsSync(B.memoryPath) && fs.readFileSync(B.memoryPath, 'utf8').includes('fact number 1'), false, 'nothing sensitive flowed');
  B.svc.store.touchPeer(A.svc.deviceId, { role: null }); // an unknown role is also refused
  await syncBA(A, B);
  assert.equal(has(B, 'n.md'), false);
  await stop(A, B);
});

test('caps-r numbers from a peer are validated (exact integer, in range)', async () => {
  const A = device('A', E); const B = device('B', E);
  await pair(A, B);
  const orig = SecureChannel.prototype.recv;
  SecureChannel.prototype.recv = async function recv(...a) { const m = await orig.apply(this, a); if (m && m.t === 'caps-r') m.spec = '1'; return m; };
  try { await assert.rejects(B.svc.queryCaps(A.svc.deviceId), /bad caps-r/); } finally { SecureChannel.prototype.recv = orig; }
  SecureChannel.prototype.recv = async function recv(...a) { const m = await orig.apply(this, a); if (m && m.t === 'caps-r') m.spec = 1e12; return m; };
  try { await assert.rejects(B.svc.queryCaps(A.svc.deviceId), /bad caps-r/); } finally { SecureChannel.prototype.recv = orig; }
  assert.equal((await B.svc.queryCaps(A.svc.deviceId)).spec, 1);
  await stop(A, B);
});

test('a provider that ignores the cancel and never yields cannot keep the peer busy', async () => {
  const brainMod = require('../brain');
  const sent = []; let cancelNow;
  const cancelled = new Promise((r) => (cancelNow = r));
  const ch = { send: async (m) => { sent.push(m); }, recv: async () => { await cancelled; return { t: 'brain-cancel', id: 'abc123' }; } };
  const provider = { name: 'stuck', stream: () => ({ [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}) }; } }) };
  const run = brainMod.serve(ch, { t: 'brain-req', id: 'abc123', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10, stream: true }, { provider, appOpen: () => true, gameMode: () => false, busy: false });
  setTimeout(cancelNow, 50);
  await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('serve never returned: the peer would stay busy')), 3000))]);
  assert.equal(sent.at(-1).ev, 'stop'); assert.equal(sent.at(-1).stop_reason, 'cancelled');
});

test('a junction or symlinked folder to a sensitive folder is refused by the path check', { skip: process.platform !== 'win32' && process.platform !== 'darwin' && process.platform !== 'linux' }, () => {
  const { checkPath } = require('../../../ai/core/src/safepath');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-sp-'));
  fs.mkdirSync(path.join(root, '.ssh')); fs.writeFileSync(path.join(root, '.ssh', 'key'), 'k');
  try { fs.symlinkSync(path.join(root, '.ssh'), path.join(root, 'alias'), 'junction'); } catch { return; } // no link rights: nothing to test
  assert.throws(() => checkPath(path.join(root, 'alias', 'key'), [root], { mustExist: true }));
});
