// Built by Hari - MIT License
'use strict';
// Commit-then-reveal pairing, Tailscale peer identity, and the Swift hub request/response vectors. Loopback only, mock model, no Ollama.
// Loaded by brain.test.js so it runs in the package's existing test list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createBrainServer } = require('../index');
const { parseWhois, createCliWhois } = require('../whois');
const sc = require('../../sync/crypto');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'brainsec-'));
const model = { name: 'mock', async *stream() { for (const t of ['Hel', 'lo']) yield t; } };

async function setup(over = {}) {
  const state = { game: false, open: true, peer: null, who: null, shown: null, typed: null, t: 1000 };
  const dataDir = tmp();
  const srv = createBrainServer({
    dataDir, model, host: '127.0.0.1', port: 0, now: () => state.t, gameMode: () => state.game, appOpen: () => state.open,
    remoteAddress: (s) => state.peer || s.remoteAddress, whois: async () => { if (state.who instanceof Error) throw state.who; return state.who; }, ...over,
  });
  const { port } = await srv.start();
  const call = async (p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null), res: r };
  };
  const open = (ttlMs) => srv.openPairing({ ttlMs, onCode: (s) => { state.shown = s; }, approve: async (s) => (state.typed === undefined ? s : state.typed === null ? s : state.typed) });
  // The phone side (initiator) of the exchange. opts.tamper changes what is revealed.
  async function phonePair({ name = 'My phone', typed, tamper, headers = {} } = {}) {
    const e = sc.newEphemeral(); const nI = crypto.randomBytes(16);
    const c = await call('/api/pair/commit', { c: sc.sha256(e.pub, nI).toString('base64') }, headers);
    if (c.status !== 200) return { c };
    const ephR = Buffer.from(c.json.eph, 'base64'); const nR = Buffer.from(c.json.n, 'base64');
    const shownEph = tamper ? sc.newEphemeral().pub : e.pub;
    const rv = await call('/api/pair/reveal', { sid: c.json.sid, eph: shownEph.toString('base64'), n: nI.toString('base64') }, headers);
    if (rv.status !== 200) return { c, rv };
    const transcript = Buffer.concat([e.pub, nI, ephR, nR]);
    const sas = sc.sasFromTranscript(transcript);
    const token = sc.hkdf(sc.dh(e.privateKey, ephR), transcript, Buffer.from('hariai-pairkey')).toString('base64url');
    const cf = await call('/api/pair/confirm', { sid: c.json.sid, code: typed || sas, name }, headers);
    return { c, rv, cf, sas, token };
  }
  const auth = (token) => ({ authorization: `Bearer ${token}` });
  return { srv, state, call, open, phonePair, auth, dataDir };
}

test('legacy /api/pair is off by default (404), on only behind legacyCodePairing', async () => {
  const t = await setup();
  const { code } = t.srv.startPairing();
  assert.deepEqual((await t.call('/api/pair', { code })).json, { error: 'not_found' });
  await t.srv.stop();
  const on = await setup({ legacyCodePairing: true });
  const { code: c2 } = on.srv.startPairing();
  assert.equal((await on.call('/api/pair', { code: c2 })).status, 200);
  await on.srv.stop();
});

test('commit-then-reveal: both screens show the same digits, token is derived and stored hashed', async () => {
  const t = await setup();
  t.open();
  const r = await t.phonePair();
  assert.equal(r.cf.status, 200);
  assert.match(t.state.shown, /^\d{6}$/);
  assert.equal(t.state.shown, r.sas);
  assert.equal(r.cf.json.token, undefined, 'the token never crosses the wire');
  const st = await t.call('/api/status', undefined, t.auth(r.token));
  assert.equal(st.status, 200);
  assert.equal(st.json.device, 'My phone');
  const file = fs.readFileSync(path.join(t.dataDir, 'brain', 'devices.json'), 'utf8');
  assert.ok(!file.includes(r.token));
  assert.ok(file.includes(crypto.createHash('sha256').update(r.token).digest('hex')));
  await t.srv.stop();
});

test('wrong digits on the phone, a declined or wrong PC approval, or a bad commitment add no device', async () => {
  const t = await setup();
  t.open();
  const bad = await t.phonePair({ typed: '000000' === t.state.shown ? '111111' : '000000' });
  assert.equal(bad.cf.status, 403); assert.equal(bad.cf.json.error, 'bad_code');
  assert.equal(t.srv.listDevices().length, 0);

  t.open(); t.state.typed = undefined; // PC person types the wrong digits
  t.state.typed = '999999';
  const a = await t.phonePair();
  assert.equal(a.sas === '999999', false);
  assert.equal(a.cf.status, 403);
  assert.equal(t.srv.listDevices().length, 0);

  t.state.typed = null; t.open();
  const e = sc.newEphemeral(); const n = crypto.randomBytes(16);
  const c = await t.call('/api/pair/commit', { c: sc.sha256(e.pub, n).toString('base64') });
  // reveal different key than committed
  const rv = await t.call('/api/pair/reveal', { sid: c.json.sid, eph: sc.newEphemeral().pub.toString('base64'), n: n.toString('base64') });
  assert.equal(rv.status, 403);
  assert.equal(t.srv.listDevices().length, 0);

  t.open();
  const m = await t.phonePair({ tamper: true });
  assert.equal(m.rv.status, 403);
  assert.equal(t.srv.listDevices().length, 0);
  await t.srv.stop();
});

test('PC declining (approve returns null) adds no device', async () => {
  const t = await setup();
  t.srv.openPairing({ onCode: () => {}, approve: async () => null });
  const r = await t.phonePair();
  assert.equal(r.cf.status, 403);
  assert.equal(t.srv.listDevices().length, 0);
  await t.srv.stop();
});

test('one attempt per window; closed or expired window answers pairing_closed; bad input is 400', async () => {
  const t = await setup();
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).json.error, 'pairing_closed');
  t.open();
  assert.equal((await t.call('/api/pair/commit', { c: 'not base64!' })).status, 400);
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(31).toString('base64') })).status, 400);
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).status, 200);
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).status, 200); // a failed try does not burn the window
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).status, 200);
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).status, 403); // 3 sessions per window
  t.open(1000); t.state.t += 1001;
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).json.error, 'pairing_closed');
  assert.equal((await t.call('/api/pair/nope', {})).status, 404);
  await t.srv.stop();
});

test('safe pairing is refused when HariAI is closed or Game Mode is on, and is rate limited', async () => {
  const t = await setup();
  t.open();
  t.state.open = false;
  assert.deepEqual((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).json, { error: 'app_closed' });
  t.state.open = true; t.state.game = true;
  assert.deepEqual((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).json, { error: 'game_mode' });
  t.state.game = false;
  let last; for (let i = 0; i < 11; i++) last = await t.call('/api/pair/reveal', {});
  assert.equal(last.status, 429);
  await t.srv.stop();
});

test('refusals and per-token chat rate limit still hold for a derived token', async () => {
  const t = await setup();
  t.open();
  const { token } = await t.phonePair();
  const chat = () => t.call('/api/chat', { messages: [{ role: 'user', content: 'hi' }] }, t.auth(token));
  t.state.game = true;
  assert.equal((await chat()).json.error, 'game_mode');
  t.state.game = false; t.state.open = false;
  assert.equal((await chat()).json.error, 'app_closed');
  t.state.open = true;
  for (let i = 0; i < 20; i++) assert.equal((await chat()).res.status, 200);
  const r = await chat();
  assert.equal(r.status, 429); assert.ok(r.res.headers.get('retry-after'));
  await t.srv.stop();
});

test('tailnet peer: whois node must equal the node recorded at pairing (else 403 peer_mismatch)', async () => {
  const t = await setup({ lanMode: true });
  t.state.peer = '100.101.102.103';
  t.state.who = { id: 'nodeA', name: 'phone' };
  t.open();
  const r = await t.phonePair();
  assert.equal(r.cf.status, 200);
  assert.equal(t.srv.listDevices()[0].node, 'nodeA');
  const st = () => t.call('/api/status', undefined, t.auth(r.token));
  assert.equal((await st()).status, 200);
  t.state.who = { id: 'nodeB', name: 'laptop' };
  assert.deepEqual((await st()).json, { error: 'peer_mismatch' });
  t.state.who = null;
  assert.equal((await st()).status, 403);
  t.state.who = new Error('tailscale down');
  assert.equal((await st()).json.error, 'peer_mismatch');
  t.state.who = { id: 'nodeA' };
  assert.equal((await st()).status, 200);
  // a stolen token without the right node gets nothing from chat either, and the model is never reached
  t.state.who = { id: 'nodeB' };
  assert.equal((await t.call('/api/chat', { messages: [{ role: 'user', content: 'x' }] }, t.auth(r.token))).status, 403);
  // an unknown token is still 401 first
  assert.equal((await t.call('/api/status', undefined, t.auth('x'.repeat(30)))).status, 401);
  await t.srv.stop();
});

test('tailnet peer: pairing needs whois to name the peer; a device with no recorded node is refused over the tailnet; loopback skips the check', async () => {
  const t = await setup({ lanMode: true });
  t.open();
  t.state.peer = '100.64.0.9'; t.state.who = null;
  const no = await t.phonePair();
  assert.equal(no.cf.status, 403); assert.equal(no.cf.json.error, 'peer_mismatch');
  assert.equal(t.srv.listDevices().length, 0);

  t.open(); t.state.peer = null; // paired locally: no node recorded
  const loc = await t.phonePair();
  assert.equal(loc.cf.status, 200);
  assert.equal((await t.call('/api/status', undefined, t.auth(loc.token))).status, 200); // loopback skips whois
  t.state.peer = '100.64.0.9'; t.state.who = { id: 'nodeA' };
  assert.equal((await t.call('/api/status', undefined, t.auth(loc.token))).json.error, 'peer_mismatch');
  await t.srv.stop();

  const off = await setup({ lanMode: true, requirePeerIdentity: false });
  off.open(); off.state.peer = '100.64.0.9'; off.state.who = { id: 'nodeA' };
  const p = await off.phonePair();
  assert.equal(p.cf.status, 200);
  off.state.who = null;
  assert.equal((await off.call('/api/status', undefined, off.auth(p.token))).status, 200);
  await off.srv.stop();
});

test('whois: parses `tailscale whois --json`, asks the CLI only for tailnet addresses, tries candidates in order', async () => {
  const answer = { Node: { StableID: 'nABC123', ComputedName: 'iphone', Name: 'iphone.tail.ts.net.' }, UserProfile: { LoginName: 'me@example.com' } };
  assert.deepEqual(parseWhois(answer), { id: 'nABC123', name: 'iphone', login: 'me@example.com' });
  assert.equal(parseWhois({ Node: {} }), null); assert.equal(parseWhois(null), null);
  const calls = [];
  const who = createCliWhois({ candidates: ['bad', 'good'], exec: async (bin, args) => { calls.push([bin, ...args]); if (bin === 'bad') throw new Error('nope'); return JSON.stringify(answer); } });
  assert.equal((await who('100.101.102.103')).id, 'nABC123');
  assert.deepEqual(calls, [['bad', 'whois', '--json', '100.101.102.103'], ['good', 'whois', '--json', '100.101.102.103']]);
  calls.length = 0;
  assert.equal(await who('8.8.8.8; rm -rf /'), null); assert.equal(calls.length, 0);
  assert.equal(await createCliWhois({ candidates: ['x'], exec: async () => { throw new Error('x'); } })('100.64.0.1'), null);
});

test('same request/response vectors as the Swift hub (generated by gen-hub-vectors.js in a temp copy)', () => {
  const fx = path.join(__dirname, 'fixtures');
  const dir = tmp();
  const gen = path.join(dir, 'gen-hub-vectors.js');
  // The vectors drive the plain-code /api/pair, so the temp copy turns the legacy flag on (the Swift tests do the same).
  const src = fs.readFileSync(path.join(fx, 'gen-hub-vectors.js'), 'utf8');
  const patched = src.replace('allowedHosts: sc.allowedHosts || [] })', 'allowedHosts: sc.allowedHosts || [], legacyCodePairing: true })');
  assert.notEqual(patched, src, 'generator call site not found');
  fs.writeFileSync(gen, patched);
  const out = execFileSync(process.execPath, [gen, path.join(__dirname, '..')], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const want = fs.readFileSync(path.join(fx, 'HubVectors.swift'), 'utf8');
  const norm = (s) => s.replace(/\r\n/g, '\n');
  assert.equal(norm(out), norm(want));
});

test('L5: a failed pairing try keeps the window open for the owner; a successful pairing closes it', async () => {
  const t = await setup();
  t.open();
  const junk = await t.phonePair({ typed: '000000' === t.state.shown ? '111111' : '000000' }); // an attacker's failed SAS
  assert.equal(junk.cf.status, 403);
  const real = await t.phonePair(); // the owner still gets in
  assert.equal(real.cf.status, 200);
  assert.equal((await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') })).json.error, 'pairing_closed', 'success spends the window');
  await t.srv.stop();
});

test('L4: behind tailscale serve the device is bound to its Tailscale login and checked on every call', async () => {
  const t = await setup();
  t.open();
  const lg = (u) => ({ 'tailscale-user-login': u, 'tailscale-user-name': 'x' });
  const r = await t.phonePair({ headers: lg('Owner@Example.com') });
  assert.equal(r.cf.status, 200);
  const file = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'brain', 'devices.json'), 'utf8'));
  assert.equal(Object.values(file.devices)[0].login, 'owner@example.com');
  assert.equal((await t.call('/api/status', undefined, { ...t.auth(r.token), ...lg('owner@example.com') })).status, 200);
  assert.equal((await t.call('/api/status', undefined, { ...t.auth(r.token), ...lg('other@example.com') })).json.error, 'peer_mismatch');
  assert.equal((await t.call('/api/status', undefined, t.auth(r.token))).json.error, 'peer_mismatch', 'a stolen token without the serve identity is refused');
  await t.srv.stop();
});

test('L4: Tailscale-User headers on a non-loopback connection are refused as a forgery', async () => {
  const t = await setup({ lanMode: true });
  t.open();
  t.state.peer = '100.64.0.9';
  const r = await t.call('/api/pair/commit', { c: Buffer.alloc(32).toString('base64') }, { 'tailscale-user-login': 'owner@example.com' });
  try { assert.equal(r.status, 403); assert.equal(r.json.error, 'bad_identity'); } finally { await t.srv.stop(); }
});

test('L5: abandoned pairing sessions are swept, not kept until touched', async () => {
  const { createPairing } = require('../control/pairing');
  let t = 1000; const p = createPairing({ now: () => t });
  p.open({ onCode() {}, approve: async () => null, ttlMs: 10 * 60000 });
  for (let i = 0; i < 3; i++) assert.ok(p.commit(Buffer.alloc(32)));
  assert.equal(p.sessionCount, 3);
  t += 121000; p.sweep();
  assert.equal(p.sessionCount, 0);
  p.stop();
});
