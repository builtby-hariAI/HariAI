// Built by Hari - MIT License
'use strict';
// Handoff (docs/proposals/handoff.md): shared thread over the encrypted sync, caps negotiation, one device speaks, wipe.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../crypto');
const { createSyncService } = require('..');
const { Conversations, MAX_TEXT, MAX_THREAD_MSGS } = require('../handoff');

function device(name, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-ho-' + name + '-'));
  const notesDir = path.join(dir, 'notes'); fs.mkdirSync(notesDir);
  const arrived = [];
  const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: name, memoryPath: path.join(dir, 'memory.md'), notesDir, host: '127.0.0.1', enabled: true,
    onHandoff: (t, msgs, info) => arrived.push({ t, msgs, info }), ...extra });
  return { svc, dir, arrived };
}
// X listens, Y pairs into X (so Y knows X's address and pushes to it). X is recorded as the hub, Y as the satellite.
async function pair(X, Y) {
  await X.svc.start();
  let setCode; const codeP = new Promise((r) => (setCode = r));
  let setInit; const initP = new Promise((r) => (setInit = r));
  X.svc.openPairing({ peerRole: 'satellite', onCode: setCode, approve: async () => initP });
  await Y.svc.pairWith({ peerRole: 'hub', host: '127.0.0.1', port: X.svc.port, onCode: setInit, promptCode: () => codeP });
}
const stop = (...ds) => Promise.all(ds.map((d) => d.svc.stop()));
const on = (...ds) => ds.forEach((d) => d.svc.handoff.setEnabled(true));

test('a chat on B shows on A within 2 s; only the pressed device speaks', async () => {
  const A = device('A'); const B = device('B');
  try {
    await pair(A, B); on(A, B);
    const t0 = Date.now();
    const r1 = await B.svc.handoff.send('main', { role: 'user', text: 'what is on my calendar', pressed: true });
    assert.ok(r1.results.length === 1 && r1.results[0].ok, JSON.stringify(r1.results));
    const r2 = await B.svc.handoff.send('main', { role: 'assistant', text: 'Two meetings today.', pressed: true });
    assert.ok(Date.now() - t0 < 2000, 'arrives within 2 s');
    assert.equal(A.svc.handoff.thread('main').msgs.length, 2);
    assert.equal(A.arrived.length, 2);
    assert.equal(A.arrived[1].msgs[0].text, 'Two meetings today.');
    assert.equal(B.svc.handoff.shouldSpeak(r2.msg.id), true, 'pressed here: speaks here');
    assert.equal(A.svc.handoff.shouldSpeak(r2.msg.id), false, 'the other device only shows text');
    // a peer cannot make us speak by setting the pressed field: only messages written here count
    assert.equal(A.svc.handoff.shouldSpeak(A.svc.handoff.thread('main').msgs[1].id), false);
    const list = A.svc.handoff.continueList();
    assert.equal(list.length, 1); assert.equal(list[0].deviceName, 'B'); assert.equal(list[0].threadId, 'main');
    assert.equal(B.svc.handoff.continueList().length, 0, 'own messages are not a continue offer');
  } finally { await stop(A, B); }
});

test('Game Mode: the gaming PC shows text but never speaks', async () => {
  let game = true;
  const A = device('A', { gameMode: () => game }); const B = device('B');
  try {
    await pair(A, B); on(A, B);
    const m = await A.svc.handoff.send('t', { role: 'assistant', text: 'hello', pressed: true });
    assert.equal(A.svc.handoff.shouldSpeak(m.msg.id), false);
    game = false;
    assert.equal(A.svc.handoff.shouldSpeak(m.msg.id), true);
  } finally { await stop(A, B); }
});

test('opt-in: nothing is shared until both devices turn it on; caps advertise it only when on', async () => {
  const A = device('A'); const B = device('B');
  try {
    await pair(A, B);
    let caps = await B.svc.queryCaps(A.svc.deviceId);
    assert.ok(!caps.features.includes('handoff'));
    B.svc.handoff.setEnabled(true);
    const off = await B.svc.handoff.send('main', { role: 'user', text: 'hi' });
    assert.equal(off.results[0].ok, false); // A has not opted in
    assert.equal(A.svc.handoff.thread('main'), null);
    A.svc.handoff.setEnabled(true);
    caps = await B.svc.queryCaps(A.svc.deviceId);
    assert.ok(caps.features.includes('handoff'));
    assert.equal((await B.svc.handoff.send('main', { role: 'user', text: 'hi again' })).results[0].ok, true);
  } finally { await stop(A, B); }
});

test('an old (v1) peer is unaffected: it is never sent a handoff message', async () => {
  const O = device('O', { protocolVersion: 1 }); const A = device('A');
  try {
    await pair(O, A); on(O, A); // A knows O's address
    const sent = [];
    const orig = C.SecureChannel.prototype.send;
    C.SecureChannel.prototype.send = function send(o) { sent.push(o.t); return orig.call(this, o); };
    let r;
    try { r = await A.svc.handoff.send('main', { role: 'user', text: 'hello' }); } finally { C.SecureChannel.prototype.send = orig; }
    assert.ok(!sent.includes('convo-push'));
    assert.ok(r.results.every((x) => !x.ok));
    assert.equal(O.svc.handoff.thread('main'), null);
    assert.equal((await A.svc.queryCaps(O.svc.deviceId)).features.includes('handoff'), false, 'a v1 device never advertises it');
  } finally { await stop(A, O); }
});

test('satellites never exchange conversations with each other', async () => {
  const A = device('A'); const B = device('B');
  try {
    await pair(A, B); on(A, B);
    A.svc.setRole('satellite'); B.svc.setRole('satellite'); B.svc.setPeerRole(A.svc.deviceId, 'satellite');
    const r = await B.svc.handoff.send('main', { role: 'user', text: 'x' });
    assert.equal(r.results.length, 0);
  } finally { await stop(A, B); }
});

test('wipe clears here and, when asked, on the peer; unpairing everything drops it too', async () => {
  const A = device('A'); const B = device('B');
  try {
    await pair(A, B); on(A, B);
    await B.svc.handoff.send('main', { role: 'user', text: 'secret plan' });
    assert.equal(A.svc.handoff.thread('main').msgs.length, 1);
    const res = await B.svc.handoff.wipe({ alsoPeers: true });
    assert.equal(B.svc.handoff.thread('main'), null);
    assert.equal(A.svc.handoff.thread('main'), null);
    assert.ok(res[0].ok);
    assert.ok(A.arrived.some((a) => a.info.wiped));
    await B.svc.handoff.send('main', { role: 'user', text: 'again' });
    B.svc.forgetAll();
    assert.equal(B.svc.handoff.thread('main'), null); assert.equal(B.svc.handoff.enabled, false);
  } finally { await stop(A, B); }
});

test('size caps and validation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-ho-caps-'));
  const c = new Conversations(dir, 'self');
  assert.throws(() => c.append('t', { role: 'user', text: 'x'.repeat(MAX_TEXT + 1) }));
  assert.throws(() => c.append('bad thread!', { role: 'user', text: 'x' }));
  for (let i = 0; i < MAX_THREAD_MSGS + 10; i++) c.append('t', { role: 'user', text: 'm' + i });
  assert.equal(c.thread('t').msgs.length, MAX_THREAD_MSGS);
  const good = { id: 'abcdefgh12', role: 'user', text: 'ok', ts: Date.now(), from: 'peer' };
  const bad = [{ ...good, id: 'x' }, { ...good, id: 'abcdefgh13', role: 'system' }, { ...good, id: 'abcdefgh14', ts: Date.now() + 9e9 }, { ...good, id: 'abcdefgh15', text: '' }];
  assert.equal(c.merge('u', [good, ...bad, good]).length, 1);
  assert.equal(new Conversations(dir, 'self').thread('u').msgs.length, 1, 'persisted');
});
