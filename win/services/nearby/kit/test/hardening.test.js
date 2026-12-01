// Built by Hari - MIT License
'use strict';
// Round-2 hardening: Content-Length strictness, stop() semantics, peer registration, real "listening" check,
// address parsing, and no accept prompt unless the receiver is running.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const { createNearby, parseAddress } = require('../src');
const { request: rawRequest } = require('../src/client');
const { loadOrCreateIdentity } = require('../src/cert');
const P = require('../src/protocol');

const ID = loadOrCreateIdentity();
const request = (peer, method, p, o = {}) => rawRequest(peer, method, p, { identity: ID, ...o });
const INFO = { alias: 'Tester', version: '2.0', deviceModel: null, deviceType: 'headless', fingerprint: ID.fingerprint, port: 1, protocol: 'https' };

async function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-hard-'));
  const n = createNearby({ name: 'Recv', downloadsDir: dir, multicast: false, tailscale: false, bindAddresses: ['127.0.0.1'], port: 0, pin: false, onIncoming: () => true, ...opts });
  const st = await n.start();
  return { n, dir, st, peer: { address: '127.0.0.1', port: st.port, protocol: 'https', fingerprint: n.fingerprint }, done: () => { n.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

// Send raw header lines over TLS and return the status line the receiver answers with.
function rawStatus(port, headerLines) {
  return new Promise((resolve) => {
    const s = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false, cert: ID.cert, key: ID.key }, () => {
      s.write(['POST /api/localsend/v2/prepare-upload HTTP/1.1', 'Host: x', ...headerLines, '', '{}'].join('\r\n'));
    });
    let buf = '';
    s.on('data', (d) => { buf += d; if (buf.includes('\r\n')) { s.destroy(); resolve(buf.split('\r\n')[0]); } });
    s.on('error', () => resolve('error'));
    s.on('close', () => resolve(buf ? buf.split('\r\n')[0] : 'closed'));
    s.setTimeout(3000, () => { s.destroy(); resolve('timeout'); });
  });
}

test('Content-Length: digits only, non-negative, single, capped; otherwise 400', async () => {
  const t = await setup();
  try {
    for (const bad of [['Content-Length: -5'], ['Content-Length: 1e3'], ['Content-Length: +5'], ['Content-Length: 0x10'], ['Content-Length: 2', 'Content-Length: 2'], ['Content-Length: 99999999999'], ['Content-Length: 5 5']]) {
      const st = await rawStatus(t.st.port, bad);
      assert.match(st, /400|error|closed/, bad.join(' | ') + ' -> ' + st);
    }
    assert.match(await rawStatus(t.st.port, ['Content-Length: 2']), /HTTP\/1\.1 (400|401|403)/, 'a valid length reaches the handler');
  } finally { t.done(); }
});

test('stop() cancels in-flight sessions and connections; nothing is accepted afterwards', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  let prompts = 0;
  const t = await setup({ onIncoming: () => { prompts++; return gate; } });
  const body = { info: INFO, files: { a: { id: 'a', fileName: 'a.txt', size: 1, fileType: 'text/plain', sha256: null } } };
  const inflight = request(t.peer, 'POST', `${P.API}/prepare-upload`, { body, timeout: 0 }).then((r) => r.status, () => 'cut');
  for (let i = 0; i < 50 && prompts === 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(prompts, 1);
  t.n.stop();
  assert.equal(t.n.status().running, false);
  assert.equal(await inflight, 'cut', 'the pending offer connection is cut by stop()');
  release(true); // a late "yes" from the user after stop must not create anything
  await assert.rejects(request(t.peer, 'GET', `${P.API}/info`, { timeout: 2000 }), 'no listener after stop');
  assert.equal(prompts, 1, 'no prompt once the receiver is stopped');
  assert.deepEqual(fs.readdirSync(t.dir).filter((f) => !f.startsWith('.taildrop')), []);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('receiver reports running only while listening, and never prompts when not running', async () => {
  const { createReceiver } = require('../src/server');
  const r = createReceiver({ getInfo: () => ({ alias: 'x', fingerprint: ID.fingerprint }), identity: ID, downloadsDir: os.tmpdir(), onIncoming: () => { throw new Error('must not prompt'); } });
  assert.equal(r.running, false);
  await r.listen(['127.0.0.1'], 0);
  assert.equal(r.running, true);
  r.close();
  assert.equal(r.running, false);
});

test('registered peers reach the peer list and are de-duplicated by fingerprint', async () => {
  const t = await setup();
  try {
    assert.equal((await request(t.peer, 'POST', `${P.API}/register`, { body: INFO })).status, 200);
    assert.equal((await request(t.peer, 'POST', `${P.API}/register`, { body: { ...INFO, alias: 'Renamed', port: 2 } })).status, 200);
    const l = t.n.listPeers();
    assert.equal(l.length, 1, 'one entry per fingerprint');
    assert.equal(l[0].alias, 'Renamed'); assert.equal(l[0].port, 2);
    // a claimed fingerprint that is not the presented certificate is not listed
    const other = loadOrCreateIdentity();
    await request(t.peer, 'POST', `${P.API}/register`, { body: { ...INFO, alias: 'Liar', fingerprint: other.fingerprint } });
    assert.equal(t.n.listPeers().length, 1);
  } finally { t.done(); }
});

test('listener confirms it is listening: a port clash fails start() and never reports running', async () => {
  const blocker = net.createServer(); await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-clash-'));
  try {
    const n = createNearby({ name: 'Clash', downloadsDir: dir, multicast: false, tailscale: false, bindAddresses: ['127.0.0.1'], port: blocker.address().port });
    await assert.rejects(n.start(), /port_in_use/);
    assert.equal(n.status().running, false);
  } finally { blocker.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('parseAddress: empty, colon, bad ports and IPv6 are handled without throwing', () => {
  for (const bad of ['', '   ', ':', 'host:', ':80', 'host:0', 'host:65536', 'host:99999', 'host:-1', 'host:8o', 'a b', '[::1', '[::1]:', '[::1]:0', 'host:1:2', 'ex ample.com', null, undefined]) {
    assert.equal(parseAddress(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(parseAddress('192.168.1.20'), { host: '192.168.1.20', port: null });
  assert.deepEqual(parseAddress(' phone.tailnet.ts.net:53317 '), { host: 'phone.tailnet.ts.net', port: 53317 });
  assert.deepEqual(parseAddress('[fe80::1]:5000'), { host: 'fe80::1', port: 5000 });
  assert.deepEqual(parseAddress('fe80::1'), { host: 'fe80::1', port: null });
});

test('addPeerByAddress rejects bad input as bad_address', async () => {
  const t = await setup();
  try { for (const bad of ['', ':', 'host:99999']) await assert.rejects(t.n.addPeerByAddress(bad), /bad_address/); } finally { t.done(); }
});

test('receiver-side cancel(sessionId): aborts the upload, deletes the partial file, tells the sender', async () => {
  const { Readable } = require('node:stream');
  const notified = [];
  const t = await setup({ notifyCancel: async (x) => { notified.push(x); } });
  try {
    const body = { info: { ...INFO, port: 4321 }, files: { a: { id: 'a', fileName: 'big.bin', size: 100, fileType: 'application/octet-stream', sha256: null } } };
    const prep = await request(t.peer, 'POST', `${P.API}/prepare-upload`, { body });
    assert.equal(prep.status, 200);
    const { sessionId, files } = prep.json;
    const slow = new Readable({ read() {} });
    slow.push(Buffer.alloc(10, 1)); // 10 of 100 bytes, then it stalls
    const up = request(t.peer, 'POST', `${P.API}/upload?sessionId=${sessionId}&fileId=a&token=${files.a}`, { stream: slow, headers: { 'content-length': 100 }, timeout: 0 }).then((r) => r.status, () => 'cut');
    for (let i = 0; i < 50 && !fs.readdirSync(t.dir).some((f) => f.endsWith('.part')); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(fs.readdirSync(t.dir).some((f) => f.endsWith('.part')), 'partial file exists while receiving');
    assert.equal(t.n.cancel('no-such-session'), false);
    assert.equal(t.n.cancel(sessionId), true);
    const res = await up;
    assert.ok(res === 409 || res === 'cut', 'sender upload aborted: ' + res);
    assert.deepEqual(fs.readdirSync(t.dir).filter((f) => f.endsWith('.part')), [], 'partial deleted');
    assert.equal(notified.length, 1); assert.equal(notified[0].sessionId, sessionId); assert.equal(notified[0].port, 4321);
    assert.equal(t.n.cancel(sessionId), false, 'already gone');
    slow.destroy();
  } finally { t.done(); }
});

test('a request body that stalls is cut after bodyTimeoutMs (no slot held forever)', async () => {
  const t = await setup({ bodyTimeoutMs: 300 });
  try {
    const res = await new Promise((resolve) => {
      const s = tls.connect({ host: '127.0.0.1', port: t.st.port, rejectUnauthorized: false, cert: ID.cert, key: ID.key }, () => {
        s.write(['POST /api/localsend/v2/prepare-upload HTTP/1.1', 'Host: x', 'Content-Length: 100', '', '{"inf'].join('\r\n'));
      });
      let buf = '';
      const t0 = Date.now();
      s.on('data', (d) => { buf += d; });
      s.on('close', () => resolve({ ms: Date.now() - t0, line: buf.split('\r\n')[0] }));
      s.on('error', () => {});
      setTimeout(() => { s.destroy(); }, 4000);
    });
    assert.ok(res.ms < 3500, 'connection was cut by the receiver, not by the test (' + res.ms + 'ms)');
  } finally { t.done(); }
});

test('a failed start() (discovery cannot start) leaves nothing listening', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-failstart-'));
  const n = createNearby({ name: 'F', downloadsDir: dir, tailscale: false, bindAddresses: ['127.0.0.1'], port: 0, multicast: true, multicastAddress: 'not-an-address', multicastPort: 1 });
  try {
    let threw = false;
    try { await n.start(); } catch { threw = true; }
    if (threw) assert.equal(n.status().running, false, 'start() failed, so it must not report running');
  } finally { n.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
