// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createBrainServer } = require('../index');
const hello = require('../hello');

const VEC = path.join(__dirname, '..', '..', '..', '..', 'apple', 'Packages', 'HariAICore', 'Tests', 'HariAICoreTests', 'Vectors', 'hub-hello.json');
const vec = JSON.parse(fs.readFileSync(VEC, 'utf8'));
const model = { name: 'm', async *stream() { yield 'x'; } };

test('vector: reply shape, name rules', () => {
  for (const c of vec.replies) assert.deepEqual(hello.buildHello({ ...c.input, fallbackName: vec.fallbackName }), c.reply, c.name);
  assert.equal(hello.HELLO_LIMIT.max, vec.rateLimit.max);
  assert.equal(hello.HELLO_LIMIT.windowMs, vec.rateLimit.windowSeconds * 1000);
});
test('vector: address rule', () => {
  for (const a of vec.addresses) assert.equal(hello.addressAllowed(a.addr, { lanFallback: a.lanFallback }), a.ok, `${a.addr} lan=${a.lanFallback}`);
  assert.equal(hello.addressAllowed('[fd7a:115c:a1e0::5]:47822'), true);
});

async function serve(over = {}) {
  let peer = over.peer || '100.100.1.2'; let t = 0;
  const srv = createBrainServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'hello-')), model, host: '127.0.0.1', port: 0, now: () => t,
    remoteAddress: () => peer, whois: async () => ({ id: 'n1', name: 'Mac' }), hello: () => ({ role: 'hub', name: 'Studio', pairing: true }), ...over });
  const { port } = await srv.start();
  const get = (p = '/api/hello', method = 'GET') => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port, path: p, method }, (x) => { let b = ''; x.on('data', (c) => { b += c; }); x.on('end', () => res({ status: x.statusCode, body: b })); }); r.on('error', rej); r.end(); });
  return { srv, get, setPeer: (p) => { peer = p; }, tick: (ms) => { t += ms; } };
}

test('hello: exact reply to a tailnet peer, unauthenticated', async () => {
  const s = await serve(); try {
    const r = await s.get();
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { app: 'HariAI', role: 'hub', name: 'Studio', protocol: [1, 2], pairing: 'open' });
    assert.deepEqual(Object.keys(JSON.parse(r.body)), ['app', 'role', 'name', 'protocol', 'pairing']);
    assert.equal((await s.get('/api/hello', 'POST')).status, 405);
  } finally { await s.srv.stop(); }
});
test('hello: LAN peers are cut off unless LAN mode is on', async () => {
  const off = await serve({ peer: '192.168.1.9' }); try { await assert.rejects(off.get()); } finally { await off.srv.stop(); }
  const on = await serve({ peer: '192.168.1.9', lanMode: true, host: '127.0.0.1' }); try { assert.equal((await on.get()).status, 200); } finally { await on.srv.stop(); }
  const other = await serve({ peer: '8.8.8.8', lanMode: true }); try { await assert.rejects(other.get()); } finally { await other.srv.stop(); }
});
test('hello: 10 per minute per peer, then 429, then allowed again', async () => {
  const s = await serve(); try {
    for (let i = 0; i < 10; i++) assert.equal((await s.get()).status, 200);
    assert.equal((await s.get()).status, 429);
    s.setPeer('100.100.1.3'); assert.equal((await s.get()).status, 200);
    s.setPeer('100.100.1.2'); s.tick(61000); assert.equal((await s.get()).status, 200);
  } finally { await s.srv.stop(); }
});
test('hello: other /api routes from a tailnet peer still need https', async () => {
  const s = await serve(); try { assert.equal((await s.get('/api/status')).status, 421); } finally { await s.srv.stop(); }
});

test('probe: parses only the exact shape; probeAll caps parallelism at 8', async () => {
  assert.deepEqual(hello.parseHello({ app: 'HariAI', role: 'hub', name: 'A', protocol: [1, 2], pairing: 'closed' }), { role: 'hub', name: 'A', pairing: 'closed' });
  assert.equal(hello.parseHello({ app: 'HariAI', role: 'hub', name: 'A', protocol: [1, 2], pairing: 'closed', extra: 1 }), null);
  assert.equal(hello.parseHello({ app: 'Other', role: 'hub', name: 'A', protocol: [1], pairing: 'open' }), null);
  let live = 0; let peak = 0;
  const probe = async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--; return null; };
  const out = await hello.probeAll(Array.from({ length: 20 }, (_, i) => '100.64.0.' + i), { probe });
  assert.equal(out.length, 20); assert.equal(peak, 8);
});
test('probe: times out on a silent peer', async () => {
  const srv = http.createServer(() => {}); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const t0 = Date.now(); const a = await hello.probeHello('127.0.0.1', { port: srv.address().port, timeoutMs: 150 });
  assert.equal(a, null); assert.ok(Date.now() - t0 < 1000);
  srv.closeAllConnections(); srv.close();
});

test('L1: the hello name is "HariAI hub" until the user sets one, never the host name', () => {
  const hello = require('../hello');
  assert.equal(hello.DEFAULT_NAME, 'HariAI hub');
  assert.equal(hello.buildHello({ role: 'hub', name: '', fallbackName: hello.DEFAULT_NAME }).name, 'HariAI hub');
  assert.equal(hello.buildHello({ role: 'hub', name: 'Study PC', fallbackName: hello.DEFAULT_NAME }).name, 'Study PC');
  const shell = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', '..', 'electron', 'shell.js'), 'utf8');
  assert.ok(/fallbackName: 'HariAI hub'/.test(shell) && !/fallbackName: os\.hostname/.test(shell));
});

test('L1: the rate limiter never holds more than 500 active keys', () => {
  const { createLimiter } = require('../ratelimit');
  const l = createLimiter({ max: 10, windowMs: 60000, now: () => 5000 });
  for (let i = 0; i < 700; i++) assert.ok(l.take('peer' + i).ok);
  assert.ok(l._size() <= 501);
});
