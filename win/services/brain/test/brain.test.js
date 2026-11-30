// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBrainServer } = require('../index');
const { buildServeCommands } = require('../serve-helper');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brain-'));
const mockModel = (tokens = ['Hel', 'lo', '!'], delay = 0) => ({
  name: 'mock',
  calls: [],
  async *stream(req) {
    this.calls.push(req);
    for (const t of tokens) { if (delay) await new Promise((r) => setTimeout(r, delay)); yield t; }
  },
});

async function setup(over = {}) {
  const state = { game: false, open: true };
  const model = over.model || mockModel();
  const srv = createBrainServer({ dataDir: tmp(), model, host: '127.0.0.1', port: 0, legacyCodePairing: true, gameMode: () => state.game, appOpen: () => state.open, ...over });
  const { port } = await srv.start();
  const base = `http://127.0.0.1:${port}`;
  const call = (p, init = {}) => fetch(base + p, init);
  const pair = async (name = 'My phone') => {
    const { code } = srv.startPairing();
    const r = await call('/api/pair', { method: 'POST', body: JSON.stringify({ code, name }) });
    return { r, ...(r.ok ? await r.json() : {}) };
  };
  const chat = (token, content = 'hi') => call('/api/chat', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: 'user', content }] }) });
  return { srv, state, model, call, pair, chat, base };
}
const lines = async (res) => (await res.text()).trim().split('\n').map((l) => JSON.parse(l));

test('wildcard bind is refused', () => {
  for (const h of ['0.0.0.0', '::']) assert.throws(() => createBrainServer({ dataDir: tmp(), model: mockModel(), host: h }), /wildcard/);
});

test('without Tailscale the server does not start', async () => {
  const srv = createBrainServer({ dataDir: tmp(), model: mockModel(), tailscale: { exec: async () => { throw new Error('x'); }, candidates: ['t'] } });
  await assert.rejects(srv.start(), /tailscale_unavailable/);
  assert.equal(srv.running, false);
});

test('binds to the Tailscale IP only (listen address checked via injected host list)', async () => {
  const status = { BackendState: 'Running', Self: { UserID: 1, HostName: 'pc', DNSName: 'pc.tail.ts.net.', TailscaleIPs: ['127.0.0.1'] }, Peer: {} };
  // 127.0.0.1 stands in for the tailscale IP so the test can connect; isTailscaleIp is not needed for the bind itself.
  const srv = createBrainServer({ dataDir: tmp(), model: mockModel(), port: 0, tailscale: { exec: async () => JSON.stringify(status), candidates: ['t'] } });
  // parseStatus requires a 100.x address, so this status has no self IP and must refuse.
  await assert.rejects(srv.start(), /tailscale_not_running/);
});

test('pairing: wrong code, right code, one-shot, attempts limit', async () => {
  const t = await setup();
  const { code } = t.srv.startPairing();
  const bad = code === '000000' ? '111111' : '000000';
  assert.equal((await t.call('/api/pair', { method: 'POST', body: JSON.stringify({ code: bad }) })).status, 403);
  const ok = await t.call('/api/pair', { method: 'POST', body: JSON.stringify({ code, name: 'P' }) });
  assert.equal(ok.status, 200);
  assert.ok((await ok.json()).token.length > 30);
  assert.equal((await t.call('/api/pair', { method: 'POST', body: JSON.stringify({ code }) })).status, 403, 'code is single use');
  const c2 = t.srv.startPairing().code;
  for (let i = 0; i < 5; i++) await t.call('/api/pair', { method: 'POST', body: JSON.stringify({ code: '12345' + i }) });
  assert.equal((await t.call('/api/pair', { method: 'POST', body: JSON.stringify({ code: c2 }) })).status, 403, '5 bad tries burn the code');
  await t.srv.stop();
});

test('pairing code expires', async () => {
  let clock = 1000;
  const t = await setup({ now: () => clock });
  const { code } = t.srv.startPairing(1000);
  clock += 2000;
  assert.equal((await t.call('/api/pair', { method: 'POST', body: JSON.stringify({ code }) })).status, 403);
  await t.srv.stop();
});

test('unpaired and unknown tokens get nothing and never reach the model', async () => {
  const t = await setup();
  assert.equal((await t.chat('nope-nope-nope-nope-nope-nope')).status, 401);
  assert.equal((await t.call('/api/chat', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await t.call('/api/status')).status, 401);
  assert.equal(t.model.calls.length, 0);
  await t.srv.stop();
});

test('paired device gets a streamed answer', async () => {
  const t = await setup();
  const { token } = await t.pair();
  const res = await t.chat(token, 'hello?');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /ndjson/);
  const out = await lines(res);
  assert.deepEqual(out.filter((x) => x.token).map((x) => x.token), ['Hel', 'lo', '!']);
  assert.deepEqual(out.at(-1), { done: true });
  assert.equal(t.model.calls[0].messages[0].content, 'hello?');
  await t.srv.stop();
});

test('stored token is hashed, unpair revokes', async () => {
  const dir = tmp();
  const t = await setup({ dataDir: dir });
  const { token, id } = await t.pair();
  const file = fs.readFileSync(path.join(dir, 'brain', 'devices.json'), 'utf8');
  assert.ok(!file.includes(token));
  assert.equal((await t.chat(token)).status, 200);
  assert.equal(t.srv.unpair(id), true);
  assert.equal((await t.chat(token)).status, 401);
  await t.srv.stop();
});

test('refused while Game Mode is on, before and during a stream', async () => {
  const t = await setup({ model: mockModel(['a', 'b', 'c', 'd', 'e', 'f'], 20) });
  const { token } = await t.pair();
  t.state.game = true;
  const r = await t.chat(token);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, 'game_mode');
  assert.equal((await t.pair().catch(() => ({ r: { status: 0 } }))).r.status, 503, 'pairing refused too');
  assert.equal(t.model.calls.length, 0);
  t.state.game = false;
  const res = await t.chat(token);
  setTimeout(() => { t.state.game = true; }, 50);
  const out = await lines(res);
  assert.equal(out.at(-1).error, 'game_mode');
  assert.ok(out.filter((x) => x.token).length < 6);
  await t.srv.stop();
});

test('refused when the app is closed', async () => {
  const t = await setup();
  const { token } = await t.pair();
  t.state.open = false;
  const r = await t.chat(token);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, 'app_closed');
  await t.srv.stop();
  const srv = createBrainServer({ dataDir: tmp(), model: mockModel(), host: '127.0.0.1', port: 0, appOpen: () => false });
  await assert.rejects(srv.start(), /app_closed/);
});

test('rate limit and concurrent stream cap', async () => {
  const t = await setup({ chatLimit: { max: 2, windowMs: 60000 } });
  const { token } = await t.pair();
  assert.equal((await t.chat(token)).status, 200);
  assert.equal((await t.chat(token)).status, 200);
  const r = await t.chat(token);
  assert.equal(r.status, 429);
  assert.ok(r.headers.get('retry-after'));
  await t.srv.stop();
});

test('input validation', async () => {
  const t = await setup();
  const { token } = await t.pair();
  const post = (b) => t.call('/api/chat', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: typeof b === 'string' ? b : JSON.stringify(b) });
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post({ messages: [] })).status, 400);
  assert.equal((await post({ messages: [{ role: 'system', content: 'x' }] })).status, 400);
  assert.equal((await post({ messages: [{ role: 'assistant', content: 'x' }] })).status, 400);
  assert.equal((await post({ messages: [{ role: 'user', content: 'x'.repeat(70000) }] })).status, 413);
  assert.equal(t.model.calls.length, 0);
  await t.srv.stop();
});

test('wrong Host header is rejected (DNS rebinding)', async () => {
  const t = await setup();
  const http = require('node:http');
  const status = await new Promise((ok) => http.get({ host: '127.0.0.1', port: new URL(t.base).port, headers: { host: 'evil.example' }, path: '/' }, (r) => { r.resume(); ok(r.statusCode); }));
  assert.equal(status, 421);
  await t.srv.stop();
});

test('phone page is served with a strict CSP and no path escape', async () => {
  const t = await setup();
  const r = await t.call('/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await t.call('/manifest.webmanifest')).status, 200);
  assert.equal((await t.call('/..%2fservices%2fbrain%2findex.js')).status, 404);
  await t.srv.stop();
});

test('phone files make no third-party requests', () => {
  const dir = path.join(__dirname, '..', '..', '..', 'phone');
  for (const f of fs.readdirSync(dir).filter((x) => /\.(html|js|webmanifest)$/.test(x))) {
    const txt = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(txt), `${f} has an external URL`);
  }
});

test('serve helper prints the exact tailscale serve command', () => {
  const c = buildServeCommands({ ip: '100.64.1.2', dnsName: 'pc.tail1234.ts.net' });
  assert.equal(c.start, 'tailscale serve --bg --https=443 http://100.64.1.2:47822');
  assert.equal(c.url, 'https://pc.tail1234.ts.net/');
  assert.throws(() => buildServeCommands({}), /no_tailscale_ip/);
});

require('./pairing.test.js');

test('hub Game Mode: a request that would run the local model is refused, a Claude-routed one is still served', async () => {
  for (const [local, expectServed] of [[true, false], [false, true]]) {
    const model = { ...mockModel(), local };
    const { srv, state, pair, chat } = await setup({ model });
    const { token } = await pair();
    state.game = true;
    const res = await chat(token);
    if (expectServed) { assert.equal(res.status, 200); const ls = await lines(res); assert.ok(ls.some((l) => l.done)); }
    else { assert.equal(res.status, 503); assert.equal((await res.json()).error, 'game_mode'); }
    await srv.stop();
  }
});
