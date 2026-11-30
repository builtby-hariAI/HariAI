// Built by Hari - MIT License
'use strict';
// Host adapter tests: two in-process services talking over real HTTPS on loopback (127.0.0.1 only; no multicast, no Tailscale,
// no other machine). Covers the accept prompt, PIN, cancel, the agent's confirm card, Public-profile skipping, on/off.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { createNearbyService, planBind } = require('..');
const { request } = require('../kit/src/client');
const P = require('../kit/src/protocol');

const LO = { lo: [{ address: '127.0.0.1', family: 'IPv4', netmask: '255.0.0.0' }] };
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `hari-nb-${n}-`));

function make(name, extra = {}) {
  const dir = tmp(name);
  const svc = createNearbyService({
    userDataDir: path.join(dir, 'data'), deviceName: name, downloadsDir: path.join(dir, 'Downloads', 'Nearby'), askTimeoutMs: 3000,
    interfaces: LO, includeLoopback: true, platform: 'linux', kitOptions: { multicast: false, tailscale: false, port: 0, ...(extra.kitOptions || {}) }, ...extra.opts,
  });
  const events = [];
  svc.on((e) => events.push(e));
  const dl = path.join(dir, 'Downloads', 'Nearby');
  const file = (n, content) => { const p = path.join(dir, n); fs.writeFileSync(p, content); return p; };
  return { svc, dir, dl, events, file };
}
/** Answer the next question of this kind that shows up. */
function onAsk(h, kind, fn) {
  const off = h.svc.on((e) => { if (e.type === 'ask' && e.ask.kind === kind) { off(); setImmediate(() => fn(e.ask)); } });
}
async function pair(a, b) {
  const sb = await b.svc.setEnabled(true);
  await a.svc.setEnabled(true);
  const p = await a.svc.addAddress(`127.0.0.1:${sb.port}`);
  return p;
}
const done = (...hs) => { for (const h of hs) { h.svc.shutdown(); fs.rmSync(h.dir, { recursive: true, force: true }); } };

test('off by default: nothing listens until the user turns Nearby on; turning it off closes the port', async () => {
  const h = make('Solo');
  try {
    assert.equal(h.svc.running, false);
    assert.equal((await h.svc.autoStart()).running, false, 'autoStart does nothing when the user never enabled it');
    await assert.rejects(h.svc.listPeers(), /turned off/);
    const st = await h.svc.setEnabled(true);
    assert.equal(st.running, true);
    assert.ok(st.port > 0);
    assert.deepEqual(st.addresses.map((a) => a.address), ['127.0.0.1']);
    assert.match(st.pin, /^\d{6}$/);
    await h.svc.setEnabled(false);
    await new Promise((resolve, reject) => { const s = net.connect(st.port, '127.0.0.1'); s.once('error', () => resolve()); s.once('connect', () => { s.destroy(); reject(new Error('still listening')); }); });
    // the choice persists: a fresh service for the same data folder starts again only because the user had enabled it
    await h.svc.setEnabled(true);
    const again = createNearbyService({ userDataDir: path.join(h.dir, 'data'), interfaces: LO, includeLoopback: true, platform: 'linux', kitOptions: { multicast: false, tailscale: false, port: 0 }, downloadsDir: h.dl });
    assert.equal(again.enabled, true);
    assert.equal((await again.autoStart()).running, true);
    again.shutdown();
  } finally { done(h); }
});

test('accept prompt: the file lands in Downloads\\Nearby only after the owner says yes; no notification event is sent', async () => {
  const a = make('Alice'); const b = make('Bob', { kitOptions: { pin: false } });
  try {
    const peer = await pair(a, b);
    assert.equal(peer.name, 'Bob');
    let seen;
    onAsk(b, 'incoming', (ask) => { seen = ask; b.svc.answer(ask.id, true); });
    const r = await a.svc.sendFromUi([a.file('hello.txt', 'hi there')], peer.id);
    assert.deepEqual(r.sent, ['hello.txt']);
    assert.equal(seen.from.name, 'Alice');
    assert.equal(seen.from.trusted, false, 'an unknown device is shown as not trusted');
    assert.deepEqual(seen.files.map((f) => f.name), ['hello.txt']);
    assert.equal(seen.saveTo, b.dl);
    assert.equal(fs.readFileSync(path.join(b.dl, 'hello.txt'), 'utf8'), 'hi there');
    assert.ok(b.events.some((e) => e.type === 'received'));
    assert.ok(!b.events.some((e) => /notif/i.test(e.type)), 'no file-arrival notification');
    assert.equal(b.svc.state().received[0].files[0], 'hello.txt');
  } finally { done(a, b); }
});

test('accept prompt: "no" saves nothing; no answer in time also saves nothing', async () => {
  const a = make('Alice'); const b = make('Bob', { kitOptions: { pin: false }, opts: { askTimeoutMs: 300 } });
  try {
    const peer = await pair(a, b);
    onAsk(b, 'incoming', (ask) => b.svc.answer(ask.id, false));
    await assert.rejects(a.svc.sendFromUi([a.file('no.txt', 'x')], peer.id), (e) => e.code === 'rejected');
    // nobody answers: the 300 ms timeout means no
    await assert.rejects(a.svc.sendFromUi([a.file('late.txt', 'x')], peer.id), (e) => e.code === 'rejected');
    const left = fs.existsSync(b.dl) ? fs.readdirSync(b.dl) : [];
    assert.deepEqual(left, []);
    assert.equal(b.svc.state().asks.length, 0, 'no question is left open');
  } finally { done(a, b); }
});

test('accept prompt: the owner can take only some of the files', async () => {
  const a = make('Alice'); const b = make('Bob', { kitOptions: { pin: false } });
  try {
    const peer = await pair(a, b);
    onAsk(b, 'incoming', (ask) => b.svc.answer(ask.id, [ask.files.find((f) => f.name === 'keep.txt').id]));
    const r = await a.svc.sendFromUi([a.file('keep.txt', '1'), a.file('skip.txt', '2')], peer.id);
    assert.deepEqual(r.sent, ['keep.txt']);
    assert.deepEqual(fs.readdirSync(b.dl).sort(), ['keep.txt']);
  } finally { done(a, b); }
});

test('PIN: an unknown device must type the PIN; a wrong PIN is asked again; the right one works; cancelling the PIN sends nothing', async () => {
  const a = make('Alice'); const b = make('Bob'); // random PIN on Bob
  try {
    const peer = await pair(a, b);
    const pin = b.svc.state().pin;
    assert.match(pin, /^\d{6}$/);
    b.svc.on((e) => { if (e.type === 'ask' && e.ask.kind === 'incoming') setImmediate(() => b.svc.answer(e.ask.id, true)); });
    const asked = [];
    const off = a.svc.on((e) => {
      if (e.type !== 'ask' || e.ask.kind !== 'pin') return;
      asked.push(e.ask);
      setImmediate(() => a.svc.answer(e.ask.id, asked.length === 1 ? (pin === '000000' ? '111111' : '000000') : pin));
    });
    const r = await a.svc.sendFromUi([a.file('pin.txt', 'secret')], peer.id);
    off();
    assert.deepEqual(r.sent, ['pin.txt']);
    assert.equal(asked.length, 2);
    assert.equal(asked[0].retry, false);
    assert.equal(asked[1].retry, true, 'second time is marked as a retry');
    assert.equal(fs.readFileSync(path.join(b.dl, 'pin.txt'), 'utf8'), 'secret');

    onAsk(a, 'pin', (ask) => a.svc.answer(ask.id, null)); // owner closes the PIN box
    await assert.rejects(a.svc.sendFromUi([a.file('nope.txt', 'x')], peer.id), (e) => e.code === 'pin_cancelled');
    assert.ok(!fs.existsSync(path.join(b.dl, 'nope.txt')));
    // a PIN given up front (the receiver's screen) works without a question
    const r2 = await a.svc.sendFromUi([a.file('up.txt', 'u')], peer.id, { pin });
    assert.deepEqual(r2.sent, ['up.txt']);
  } finally { done(a, b); }
});

test('PIN: no PIN means no prompt on the receiver (the offer is refused before the owner is asked)', async () => {
  const a = make('Alice'); const b = make('Bob');
  try {
    const peer = await pair(a, b);
    let asked = 0;
    b.svc.on((e) => { if (e.type === 'ask' && e.ask.kind === 'incoming') asked++; });
    onAsk(a, 'pin', (ask) => a.svc.answer(ask.id, null));
    await assert.rejects(a.svc.sendFromUi([a.file('x.txt', 'x')], peer.id), (e) => e.code === 'pin_cancelled');
    assert.equal(asked, 0);
  } finally { done(a, b); }
});

test('cancel: stopping a send removes the partial file on the receiver and reports "cancelled"', async () => {
  const a = make('Alice'); const b = make('Bob', { kitOptions: { pin: false } });
  try {
    const peer = await pair(a, b);
    onAsk(b, 'incoming', (ask) => b.svc.answer(ask.id, true));
    const big = a.file('big.bin', Buffer.alloc(120 * 1024 * 1024, 7));
    let tid = null;
    a.svc.on((e) => { if (e.type === 'send-start') tid = e.id; if (e.type === 'progress' && tid) a.svc.cancel(tid); });
    await assert.rejects(a.svc.sendFromUi([big], peer.id), (e) => e.code === 'cancelled');
    await new Promise((r) => setTimeout(r, 300));
    const left = fs.existsSync(b.dl) ? fs.readdirSync(b.dl) : [];
    assert.deepEqual(left, [], 'no big.bin and no .part left behind');
    assert.ok(a.events.some((e) => e.type === 'send-failed' && e.code === 'cancelled'));
  } finally { done(a, b); }
});

test('cancel: if the sender gives up while the owner is still deciding, the question closes by itself', async () => {
  const a = make('Alice'); const b = make('Bob', { kitOptions: { pin: false }, opts: { askTimeoutMs: 20000 } });
  try {
    const peer = await pair(a, b);
    let asked;
    b.svc.on((e) => { if (e.type === 'ask' && e.ask.kind === 'incoming') asked = e.ask; });
    let tid; a.svc.on((e) => { if (e.type === 'send-start') tid = e.id; });
    const p = a.svc.sendFromUi([a.file('w.txt', 'w')], peer.id).catch((e) => e);
    await new Promise((r) => { const t = setInterval(() => { if (asked) { clearInterval(t); r(); } }, 10); });
    assert.equal(b.svc.state().asks.length, 1);
    a.svc.cancel(tid);
    assert.equal((await p).code, 'cancelled');
    await new Promise((r) => { const t = setInterval(() => { if (!b.svc.state().asks.length) { clearInterval(t); r(); } }, 10); });
    assert.equal(b.svc.state().asks.length, 0);
  } finally { done(a, b); }
});

test('agent send_file interface: listPeers shape, and send always shows a confirm card first', async () => {
  const a = make('Alice'); const b = make('Bob', { kitOptions: { pin: false } });
  try {
    await pair(a, b);
    const peers = await a.svc.listPeers();
    assert.deepEqual(Object.keys(peers[0]).sort(), ['id', 'kind', 'name']);
    assert.equal(peers[0].name, 'Bob');
    onAsk(b, 'incoming', (ask) => b.svc.answer(ask.id, true));

    // 1. owner says no on the card: nothing leaves, and the receiver is never asked
    let card;
    onAsk(a, 'send', (ask) => { card = ask; a.svc.answer(ask.id, false); });
    await assert.rejects(a.svc.send([{ path: a.file('doc.txt', 'd'), name: 'doc.txt', size: 1 }], peers[0]), (e) => e.code === 'declined');
    assert.equal(card.peer.name, 'Bob');
    assert.deepEqual(card.files.map((f) => f.name), ['doc.txt']);
    assert.equal(card.viaAgent, true);
    assert.ok(!fs.existsSync(path.join(b.dl, 'doc.txt')));

    // 2. no answer in time is also a no (the card times out)
    const slow = make('Slow', { opts: { askTimeoutMs: 150 } });
    try {
      const sp = await pair(slow, b);
      await assert.rejects(slow.svc.send([{ path: slow.file('z.txt', 'z'), name: 'z.txt', size: 1 }], sp), (e) => e.code === 'declined');
    } finally { done(slow); }

    // 3. yes: it goes, and the receiver still asks its own owner
    onAsk(a, 'send', (ask) => a.svc.answer(ask.id, true));
    const pin = b.svc.state().pin; assert.equal(pin, null);
    const r = await a.svc.send([{ path: a.file('doc.txt', 'dd'), name: 'doc.txt', size: 2 }], peers[0]);
    assert.equal(r.sent, 1);
    assert.equal(fs.readFileSync(path.join(b.dl, 'doc.txt'), 'utf8'), 'dd');
  } finally { done(a, b); }
});

test('agent send: an unknown device id is refused before any card is shown', async () => {
  const a = make('Alice');
  try {
    await a.svc.setEnabled(true);
    let cards = 0; a.svc.on((e) => { if (e.type === 'ask') cards++; });
    await assert.rejects(a.svc.send([{ path: a.file('q.txt', 'q'), name: 'q.txt', size: 1 }], { id: 'ls:nope', name: 'Ghost' }), (e) => e.code === 'unknown_peer');
    assert.equal(cards, 0);
  } finally { done(a); }
});

test('turning Nearby off closes open questions as "no"', async () => {
  const a = make('Alice'); const b = make('Bob', { kitOptions: { pin: false }, opts: { askTimeoutMs: 20000 } });
  try {
    const peer = await pair(a, b);
    let asked; b.svc.on((e) => { if (e.type === 'ask') asked = e.ask; });
    const p = a.svc.sendFromUi([a.file('o.txt', 'o')], peer.id).catch((e) => e);
    await new Promise((r) => { const t = setInterval(() => { if (asked) { clearInterval(t); r(); } }, 10); });
    await b.svc.setEnabled(false);
    assert.ok(await p instanceof Error);
    assert.equal(b.svc.state().asks.length, 0);
    assert.ok(!fs.existsSync(path.join(b.dl, 'o.txt')));
  } finally { done(a, b); }
});

// ---- where it listens ----
const IFS = {
  'Wi-Fi': [{ address: '192.168.1.5', family: 'IPv4' }],
  'Cafe Wi-Fi': [{ address: '10.20.0.9', family: 'IPv4' }],
  Tailscale: [{ address: '100.101.1.1', family: 'IPv4' }],
  Ethernet: [{ address: '8.8.8.8', family: 'IPv4' }], // a global address: never used
  Loopback: [{ address: '127.0.0.1', family: 'IPv4' }],
  v6: [{ address: 'fe80::1', family: 'IPv6' }],
};
const psPublic = (names) => async () => JSON.stringify(Object.keys(IFS).filter((n) => n !== 'Loopback' && n !== 'v6').map((n) => ({ InterfaceAlias: n, NetworkCategory: names.includes(n) ? 0 : 1 })));

test('Public-profile skip: a private interface on a Public Windows network is not bound; Tailscale and private ones are', async () => {
  const plan = await planBind({ interfaces: IFS, platform: 'win32', exec: psPublic(['Cafe Wi-Fi', 'Ethernet']) });
  assert.deepEqual(plan.addresses.sort(), ['100.101.1.1', '192.168.1.5']);
  assert.deepEqual(plan.skipped, [{ name: 'Cafe Wi-Fi', address: '10.20.0.9', reason: 'public_profile' }]);
  assert.ok(!plan.addresses.includes('0.0.0.0') && !plan.addresses.includes('8.8.8.8') && !plan.addresses.includes('127.0.0.1'));
});

test('Public-profile skip: if the profile cannot be read on Windows, only Tailscale is used (fail closed)', async () => {
  const plan = await planBind({ interfaces: IFS, platform: 'win32', exec: async () => { throw new Error('powershell blocked'); } });
  assert.deepEqual(plan.addresses, ['100.101.1.1']);
  assert.equal(plan.profileKnown, false);
  assert.deepEqual(plan.skipped.map((s) => s.reason), ['profile_unknown', 'profile_unknown']);
});

test('the service hands the kit exactly the planned addresses and refuses to start with none', async () => {
  let given = null;
  const dir = tmp('plan');
  const fakeKit = (opts) => { given = opts; return { on() {}, start: async () => ({}), stop() {}, listPeers: () => [], status: () => ({ port: 1 }), pin: '123456' }; };
  const svc = createNearbyService({ userDataDir: dir, interfaces: IFS, platform: 'win32', psExec: psPublic(['Cafe Wi-Fi']), createKit: fakeKit, downloadsDir: path.join(dir, 'd') });
  try {
    const st = await svc.setEnabled(true);
    assert.deepEqual(given.bindAddresses.sort(), ['100.101.1.1', '192.168.1.5']);
    assert.deepEqual(st.skipped.map((s) => s.name), ['Cafe Wi-Fi']);
    svc.shutdown();
    const onlyPublic = createNearbyService({ userDataDir: tmp('pub'), interfaces: { 'Cafe Wi-Fi': IFS['Cafe Wi-Fi'] }, platform: 'win32', psExec: psPublic(['Cafe Wi-Fi']), createKit: fakeKit });
    const st2 = await onlyPublic.setEnabled(true);
    assert.equal(st2.running, false);
    assert.equal(st2.error, 'no_private_network');
    onlyPublic.shutdown();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('kit security fix: a peer record saying http is never followed (no connection is opened)', async () => {
  assert.equal(P.parseInfo({ alias: 'Evil', fingerprint: 'f', port: 53317, protocol: 'http' }).protocol, 'https');
  let connections = 0;
  const srv = net.createServer((s) => { connections++; s.destroy(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(request({ address: '127.0.0.1', port: srv.address().port, protocol: 'http' }, 'GET', `${P.API}/info`), /plain_http_refused/);
    assert.equal(connections, 0);
  } finally { srv.close(); }
});
