// Built by Hari - MIT License
'use strict';
// Receiver behaviour driven with raw protocol requests: PIN, accept hook, limits, sessions, cancel cleanup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { createNearby } = require('../src');
const { request: rawRequest } = require('../src/client');
const { loadOrCreateIdentity } = require('../src/cert');
const P = require('../src/protocol');

const SENDER_ID = loadOrCreateIdentity();
const request = (peer, method, p, o = {}) => rawRequest(peer, method, p, { identity: SENDER_ID, ...o }); // the sender presents its certificate (mutual TLS)
const SENDER = { alias: 'Tester', version: '2.0', deviceModel: null, deviceType: 'headless', fingerprint: SENDER_ID.fingerprint, port: 1, protocol: 'https' };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-srv-'));
  const n = createNearby({ name: 'Recv', downloadsDir: dir, multicast: false, tailscale: false, bindAddresses: ['127.0.0.1'], port: 0, onIncoming: () => true, pin: false, ...opts });
  const st = await n.start();
  const peer = { address: '127.0.0.1', port: st.port, protocol: 'https', fingerprint: n.fingerprint };
  return { n, dir, peer, done: () => { n.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const prep = (peer, files, q = '') => request(peer, 'POST', `${P.API}/prepare-upload${q}`, { body: { info: SENDER, files } });
const fileMeta = (id, fileName, buf, extra = {}) => ({ id, fileName, size: buf.length, fileType: 'text/plain', sha256: sha(buf), ...extra });
const upload = (peer, sessionId, id, token, buf) =>
  request(peer, 'POST', `${P.API}/upload?sessionId=${sessionId}&fileId=${id}&token=${token}`, { stream: Readable.from([buf]), headers: { 'content-length': buf.length } });
const listDir = (d) => fs.readdirSync(d).sort();

test('GET /info and POST /register shapes; https fingerprint is verified', async () => {
  const t = await setup();
  try {
    const info = await request(t.peer, 'GET', `${P.API}/info`);
    assert.equal(info.status, 200);
    assert.equal(info.json.alias, 'Recv');
    assert.equal(info.json.version, '2.0');
    assert.equal(info.json.fingerprint, t.n.fingerprint);
    const reg = await request(t.peer, 'POST', `${P.API}/register`, { body: SENDER });
    assert.equal(reg.status, 200);
    assert.equal(reg.json.fingerprint, t.n.fingerprint);
    assert.ok(t.n.listPeers().some((p) => p.alias === 'Tester'), 'registered peer appears in the list');
    await assert.rejects(request({ ...t.peer, fingerprint: 'deadbeef' }, 'GET', `${P.API}/info`), /fingerprint_mismatch/);
  } finally { t.done(); }
});

test('PIN: missing -> 401, wrong -> 401, right -> accepted; lockout after repeated failures', async () => {
  const t = await setup({ pin: '123456' });
  try {
    const f = { a: fileMeta('a', 'a.txt', Buffer.from('x')) };
    assert.equal((await prep(t.peer, f)).status, 401);
    assert.equal((await prep(t.peer, f, '?pin=000000')).status, 401);
    assert.equal((await prep(t.peer, f, '?pin=123456')).status, 200);
    t.n.stop();
  } finally { t.done(); }
  const t2 = await setup({ pin: '123456' });
  try {
    const f = { a: fileMeta('a', 'a.txt', Buffer.from('x')) };
    for (let i = 0; i < 5; i++) assert.equal((await prep(t2.peer, f, '?pin=bad')).status, 401);
    assert.equal((await prep(t2.peer, f, '?pin=123456')).status, 429, 'locked out even with the right PIN');
  } finally { t2.done(); }
});

test('decline (and no hook) -> 403, nothing written', async () => {
  for (const hook of [{ onIncoming: () => false }, { onIncoming: undefined }, { onIncoming: () => { throw new Error('boom'); } }]) {
    const t = await setup(hook);
    try {
      assert.equal((await prep(t.peer, { a: fileMeta('a', 'a.txt', Buffer.from('x')) })).status, 403);
      assert.deepEqual(listDir(t.dir), []);
    } finally { t.done(); }
  }
});

test('invalid body -> 400; size limits -> 403', async () => {
  const t = await setup({ maxFileSize: 10, maxTotalSize: 15 });
  try {
    assert.equal((await request(t.peer, 'POST', `${P.API}/prepare-upload`, { body: { nope: 1 } })).status, 400);
    assert.equal((await prep(t.peer, { a: fileMeta('a', 'a.txt', Buffer.alloc(11)) })).status, 403);
    assert.equal((await prep(t.peer, { a: fileMeta('a', 'a', Buffer.alloc(8)), b: fileMeta('b', 'b', Buffer.alloc(8)) })).status, 403);
  } finally { t.done(); }
});

test('hostile file names are saved safely inside the folder; partial accept honoured', async () => {
  const t = await setup({ onIncoming: (o) => o.files.filter((f) => f.id !== 'skip').map((f) => f.id) });
  try {
    const buf = Buffer.from('payload');
    const r = await prep(t.peer, { evil: fileMeta('evil', '..\\..\\..\\evil.txt', buf), skip: fileMeta('skip', 'skip.txt', buf) });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json.files), ['evil']);
    const up = await upload(t.peer, r.json.sessionId, 'evil', r.json.files.evil, buf);
    assert.equal(up.status, 200);
    assert.deepEqual(listDir(t.dir), ['evil.txt']);
    assert.equal(fs.readFileSync(path.join(t.dir, 'evil.txt'), 'utf8'), 'payload');
  } finally { t.done(); }
});

test('upload checks: bad token 403, checksum 422, oversize 413, all clean up partials', async () => {
  const t = await setup();
  try {
    const buf = Buffer.from('hello');
    let r = await prep(t.peer, { a: fileMeta('a', 'a.txt', buf) });
    assert.equal((await upload(t.peer, r.json.sessionId, 'a', 'wrong', buf)).status, 403);
    assert.equal((await upload(t.peer, r.json.sessionId, 'a', r.json.files.a, Buffer.from('HELLO'))).status, 422);
    assert.deepEqual(listDir(t.dir), []);
    assert.equal((await upload(t.peer, r.json.sessionId, 'a', r.json.files.a, Buffer.from('hello world'))).status, 413);
    assert.deepEqual(listDir(t.dir), []);
    assert.equal((await upload(t.peer, r.json.sessionId, 'a', r.json.files.a, buf)).status, 200, 'a good retry still works');
    assert.deepEqual(listDir(t.dir), ['a.txt']);
  } finally { t.done(); }
});

test('a second prepare during a session -> 409', async () => {
  const t = await setup();
  try {
    const f = { a: fileMeta('a', 'a.txt', Buffer.from('x')) };
    assert.equal((await prep(t.peer, f)).status, 200);
    assert.equal((await prep(t.peer, f)).status, 409);
  } finally { t.done(); }
});

test('cancel mid-upload removes the partial file and frees the session', async () => {
  const t = await setup();
  try {
    const big = Buffer.alloc(2 * 1024 * 1024, 7);
    const r = await prep(t.peer, { a: fileMeta('a', 'big.bin', big) });
    const sid = r.json.sessionId;
    // start an upload that stalls after the first chunk
    const stalled = new Readable({ read() {} });
    stalled.push(big.subarray(0, 1024 * 1024));
    const pending = request(t.peer, 'POST', `${P.API}/upload?sessionId=${sid}&fileId=a&token=${r.json.files.a}`, { stream: stalled, headers: { 'content-length': big.length }, timeout: 0 }).catch((e) => e);
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(listDir(t.dir).some((f) => f.endsWith('.part')), 'partial exists while receiving');
    const c = await request(t.peer, 'POST', `${P.API}/cancel?sessionId=${sid}`);
    assert.equal(c.status, 200);
    await new Promise((res) => setTimeout(res, 200));
    stalled.destroy();
    await pending;
    assert.deepEqual(listDir(t.dir), [], 'no partial file left');
    assert.equal((await prep(t.peer, { a: fileMeta('a', 'a.txt', Buffer.from('x')) })).status, 200, 'session is free again');
  } finally { t.done(); }
});

test('sender abort (connection drop) mid-upload also cleans up', async () => {
  const t = await setup();
  try {
    const big = Buffer.alloc(1024 * 1024, 1);
    const r = await prep(t.peer, { a: fileMeta('a', 'drop.bin', big) });
    const ac = new AbortController();
    const stalled = new Readable({ read() {} });
    stalled.push(big.subarray(0, 4096));
    const pending = request(t.peer, 'POST', `${P.API}/upload?sessionId=${r.json.sessionId}&fileId=a&token=${r.json.files.a}`, { stream: stalled, headers: { 'content-length': big.length }, timeout: 0, signal: ac.signal }).catch((e) => e);
    await new Promise((res) => setTimeout(res, 300));
    ac.abort();
    await pending;
    await new Promise((res) => setTimeout(res, 300));
    assert.deepEqual(listDir(t.dir), []);
  } finally { t.done(); }
});

test('the receiver never listens on a wildcard address', async () => {
  const { createReceiver } = require('../src/server');
  const r = createReceiver({ getInfo: () => ({}), identity: {}, downloadsDir: os.tmpdir() });
  await assert.rejects(r.listen(['0.0.0.0'], 0), /wildcard_bind_refused/);
  await assert.rejects(r.listen([], 0), /no_bind_address/);
});
