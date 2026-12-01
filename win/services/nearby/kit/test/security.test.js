// Built by Hari - MIT License
'use strict';
// Receiver security defaults: mutual TLS bound to the claimed fingerprint, PIN for unknown devices,
// no plain-HTTP fallback, one session per peer with a timeout, Mark-of-the-Web on received files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { createNearby } = require('../src');
const { request } = require('../src/client');
const { loadOrCreateIdentity } = require('../src/cert');
const { markReceived, zoneIdentifierContent, quarantineValue } = require('../src/motw');
const P = require('../src/protocol');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const A = loadOrCreateIdentity(); const B = loadOrCreateIdentity();
const info = (id, alias = 'Tester') => ({ alias, version: '2.0', deviceModel: null, deviceType: 'headless', fingerprint: id.fingerprint, port: 1, protocol: 'https' });
const files = (buf = Buffer.from('hello')) => ({ a: { id: 'a', fileName: 'a.txt', size: buf.length, fileType: 'text/plain', sha256: sha(buf) } });

async function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-sec-'));
  const n = createNearby({ name: 'Recv', downloadsDir: dir, multicast: false, tailscale: false, bindAddresses: ['127.0.0.1'], port: 0, onIncoming: () => true, ...opts });
  const st = await n.start();
  const peer = { address: '127.0.0.1', port: st.port, protocol: 'https', fingerprint: n.fingerprint };
  return { n, dir, peer, done: () => { n.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const prep = (peer, id, q = '', body) => request(peer, 'POST', `${P.API}/prepare-upload${q}`, { body: body || { info: info(id), files: files() }, ...(id ? { identity: id } : {}) });

test('no client certificate: prepare-upload, upload and cancel are refused (403)', async () => {
  const t = await setup({ pin: false });
  try {
    assert.equal((await prep(t.peer, null, '', { info: info(A), files: files() })).status, 403);
    assert.equal((await request(t.peer, 'POST', `${P.API}/upload?sessionId=x&fileId=a&token=y`, { stream: Readable.from([Buffer.from('x')]) })).status, 403);
    assert.equal((await request(t.peer, 'POST', `${P.API}/cancel?sessionId=x`)).status, 403);
    assert.equal((await request(t.peer, 'GET', `${P.API}/info`)).status, 200, 'public info stays available');
  } finally { t.done(); }
});

test('claimed fingerprint must equal the presented certificate (no spoofing)', async () => {
  const t = await setup({ pin: false });
  try {
    const r = await prep(t.peer, A, '', { info: info(B, 'Pretending to be Bob'), files: files() });
    assert.equal(r.status, 403);
    assert.match(r.json.message, /Fingerprint/);
    assert.equal((await prep(t.peer, A)).status, 200, 'the honest claim works');
  } finally { t.done(); }
});

test('register only lists a peer that proves its fingerprint', async () => {
  const t = await setup({ pin: false });
  try {
    await request(t.peer, 'POST', `${P.API}/register`, { body: info(B, 'Liar') });                  // no certificate
    await request(t.peer, 'POST', `${P.API}/register`, { body: info(B, 'Liar2'), identity: A });    // wrong certificate
    assert.ok(!t.n.listPeers().some((p) => /Liar/.test(p.alias)));
    await request(t.peer, 'POST', `${P.API}/register`, { body: info(A, 'Honest'), identity: A });
    assert.ok(t.n.listPeers().some((p) => p.alias === 'Honest'));
  } finally { t.done(); }
});

test('PIN is on by default for unknown devices; trusted devices skip it; pin:false turns it off', async () => {
  const t = await setup();
  try {
    assert.match(t.n.pin, /^\d{6}$/);
    assert.equal((await prep(t.peer, A)).status, 401);
    assert.equal((await prep(t.peer, A, '?pin=000000')).status, 401);
    assert.equal((await prep(t.peer, A, `?pin=${t.n.pin}`)).status, 200);
  } finally { t.done(); }
  const u = await setup();
  try {
    u.n.trust(B.fingerprint);
    assert.equal((await prep(u.peer, B)).status, 200, 'own paired device: no PIN');
  } finally { u.done(); }
  const v = await setup({ pin: false });
  try { assert.equal(v.n.pin, null); assert.equal((await prep(v.peer, A)).status, 200); } finally { v.done(); }
});

test('plain HTTP is refused unless explicitly allowed (tests only)', async () => {
  const n = createNearby({ name: 'X', downloadsDir: os.tmpdir(), multicast: false, tailscale: false, bindAddresses: ['127.0.0.1'], port: 0, useHttp: true });
  await assert.rejects(n.start(), /plain_http_refused/);
});

test('one session per peer; another peer is not blocked; an idle session times out', async () => {
  const t = await setup({ pin: false, sessionIdleMs: 150 });
  try {
    assert.equal((await prep(t.peer, A)).status, 200);
    assert.equal((await prep(t.peer, A)).status, 409, 'same peer, second session');
    assert.equal((await prep(t.peer, B)).status, 200, 'a different peer is not blocked');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await prep(t.peer, A)).status, 200, 'idle sessions are dropped');
  } finally { t.done(); }
});

test('a session token cannot be used with another certificate', async () => {
  const t = await setup({ pin: false });
  try {
    const r = await prep(t.peer, A);
    const sid = r.json.sessionId;
    const up = (id) => request(t.peer, 'POST', `${P.API}/upload?sessionId=${sid}&fileId=a&token=${r.json.files.a}`, { stream: Readable.from([Buffer.from('hello')]), headers: { 'content-length': 5 }, identity: id });
    assert.equal((await up(B)).status, 403);
    assert.equal((await up(A)).status, 200);
  } finally { t.done(); }
});

test('received files are marked as downloaded (Mark-of-the-Web hook runs on the saved path)', async () => {
  const marked = [];
  const t = await setup({ pin: false, markFile: async (f) => { marked.push(f); } });
  try {
    const r = await prep(t.peer, A);
    const up = await request(t.peer, 'POST', `${P.API}/upload?sessionId=${r.json.sessionId}&fileId=a&token=${r.json.files.a}`, { stream: Readable.from([Buffer.from('hello')]), headers: { 'content-length': 5 }, identity: A });
    assert.equal(up.status, 200);
    assert.deepEqual(marked, [path.join(t.dir, 'a.txt')]);
  } finally { t.done(); }
});

test('motw: Windows writes Zone.Identifier ZoneId=3, macOS sets the quarantine attribute, others do nothing', async () => {
  const writes = [];
  assert.equal(await markReceived('C:\\x\\a.txt', { platform: 'win32', writeFile: async (f, c) => { writes.push([f, c]); } }), true);
  assert.deepEqual(writes, [['C:\\x\\a.txt:Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n']]);
  assert.equal(zoneIdentifierContent(), '[ZoneTransfer]\r\nZoneId=3\r\n');
  let call;
  assert.equal(await markReceived('/tmp/a.txt', { platform: 'darwin', now: 1700000000000, exec: (cmd, args, cb) => { call = [cmd, args]; cb(null); } }), true);
  assert.deepEqual(call, ['/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantineValue(1700000000000), '/tmp/a.txt']]);
  assert.match(quarantineValue(1700000000000), /^0083;[0-9a-f]+;HariApps;$/);
  assert.equal(await markReceived('/tmp/a.txt', { platform: 'linux' }), false);
  assert.equal(await markReceived('x', { platform: 'win32', writeFile: async () => { throw new Error('no streams'); } }), false, 'failure never throws');
});

test('motw on this machine (Windows only): the saved file really has ZoneId=3', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-motw-'));
  try {
    const f = path.join(dir, 'x.txt'); fs.writeFileSync(f, 'x');
    const ok = await markReceived(f);
    if (ok) assert.match(fs.readFileSync(`${f}:Zone.Identifier`, 'utf8'), /ZoneId=3/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sender never follows protocol:"http": an announced http peer is parsed as https and a forced http peer is refused', async () => {
  // An announce claiming http is normalised to https, so a later send goes over TLS.
  const parsed = P.parseInfo({ alias: 'Evil', fingerprint: 'f', port: 53317, protocol: 'http' });
  assert.equal(parsed.protocol, 'https');
  // Even a hand-built peer record with protocol http is refused before any socket is opened.
  const net = require('node:net');
  let connections = 0;
  const srv = net.createServer((s) => { connections++; s.destroy(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(request({ address: '127.0.0.1', port: srv.address().port, protocol: 'http' }, 'GET', `${P.API}/info`), /plain_http_refused/);
    assert.equal(connections, 0, 'no connection may be attempted');
  } finally { srv.close(); }
});

test('PIN guessing: 5 wrong PINs in total rotate the PIN and lock pairing (even the right PIN gets 429)', async () => {
  const t = await setup({}); // random PIN
  try {
    const first = t.n.pin;
    const wrong = first === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await prep(t.peer, A, `?pin=${wrong}`)).status, i < 5 ? 401 : 429);
    assert.notEqual(t.n.pin, first, 'the PIN was rotated');
    assert.equal((await prep(t.peer, A, `?pin=${t.n.pin}`)).status, 429, 'locked for 60 s');
    assert.equal((await prep(t.peer, B, `?pin=${first}`)).status, 429, 'another device is locked out too');
  } finally { t.done(); }
});

test('sender checks the receiver identity BEFORE sending anything (PIN, file names)', async () => {
  const tls = require('node:tls');
  let appBytes = 0;
  const srv = tls.createServer({ cert: B.cert, key: B.key, requestCert: true, rejectUnauthorized: false }, (s) => { s.on('data', (d) => { appBytes += d.length; }); s.on('error', () => {}); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const peer = { address: '127.0.0.1', port: srv.address().port, protocol: 'https', fingerprint: A.fingerprint }; // expects A, gets B
    await assert.rejects(request(peer, 'POST', `${P.API}/prepare-upload?pin=123456`, { body: { info: info(A), files: files() }, identity: A, timeout: 2000 }), (e) => e.code === 'fingerprint_mismatch');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(appBytes, 0, 'no request bytes reached an unverified peer');
  } finally { srv.close(); }
});
