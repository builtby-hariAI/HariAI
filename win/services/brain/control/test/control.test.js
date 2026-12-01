// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { createHubControl } = require('../index');
const { createPcManagerClient } = require('../pcmanager');
const { parseWhois } = require('../whois');
const { newEphemeral, dh, hkdf, sha256, sasFromTranscript } = require('../../../sync/crypto');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hubctl-'));
const APPS = [{ name: 'Steam', file: 'C:\\x\\Steam.lnk' }, { name: 'Spotify', file: 'C:\\x\\Spotify.lnk' }, { name: 'Windows PowerShell', file: 'p.lnk' }, { name: 'My App', file: 'm.lnk' }, { name: 'cmd', file: 'c.lnk' }];

function setup(over = {}) {
  const dir = tmp();
  const st = { open: true, game: false, launched: [], pc: { active: false, stats: { schema: 1, cpu: { temp_c: 61 } } }, pcUp: true };
  const pcmanager = over.pcmanager || {
    stats: async () => (st.pcUp ? st.pc.stats : null),
    gameMode: async () => (st.pcUp ? { active: st.pc.active } : null),
    setGameMode: async (a) => { if (!st.pcUp) return null; st.pc.active = a; return { active: a }; },
  };
  let clock = 1000;
  const hc = createHubControl({ dataDir: dir, appOpen: () => st.open, gameMode: () => st.game, pcmanager, listApps: () => APPS,
    launch: async (f) => { st.launched.push(f); }, actionsLog: path.join(dir, 'actions.log'), now: () => clock,
    whois: async (ip) => st.nodes && st.nodes[ip] || null, bound: () => ['100.100.1.1'], modelName: () => 'mock', ...over });
  const req = (method, p, { token, body, query, addr = '127.0.0.1', remoteAddress, headers = {} } = {}) => hc.handle({ method, path: p, query, remoteAddress: remoteAddress || addr,
    headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? Buffer.alloc(0) : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });
  // The phone side of commit-then-reveal. hubTypes: digits the hub person types (default = the SAS shown on the hub).
  async function pairPhone({ addr = '127.0.0.1', name = 'iPhone', hubTypes, phoneTypes, open = true, headers } = {}) {
    let shown = null;
    if (open) hc.openPairing({ onCode: (s) => { shown = s; }, approve: async (s) => (hubTypes === undefined ? s : hubTypes) });
    const eph = newEphemeral(); const nI = crypto.randomBytes(16);
    const c = await req('POST', '/api/pair/commit', { body: { c: sha256(eph.pub, nI).toString('base64') }, addr, headers });
    if (c.status !== 200) return { c };
    const r = await req('POST', '/api/pair/reveal', { body: { sid: c.json.sid, eph: eph.pub.toString('base64'), n: nI.toString('base64') }, addr, headers });
    if (r.status !== 200) return { c, r };
    const ephR = Buffer.from(c.json.eph, 'base64'); const nR = Buffer.from(c.json.n, 'base64');
    const transcript = Buffer.concat([eph.pub, nI, ephR, nR]);
    const phoneSas = sasFromTranscript(transcript);
    if (open) assert.equal(shown, phoneSas); // both screens show the same digits (a retry in an already open window shows them on the same screen)
    const f = await req('POST', '/api/pair/confirm', { body: { sid: c.json.sid, code: phoneTypes === undefined ? (shown || phoneSas) : phoneTypes, name }, addr, headers });
    const token = hkdf(dh(eph.privateKey, ephR), transcript, Buffer.from('hariai-pairkey')).toString('base64url');
    return { c, r, f, token };
  }
  return { hc, st, req, pairPhone, dir, tick: (ms) => { clock += ms; } };
}

test('commit-then-reveal pairing: derived token works, never sent, only its hash is stored', async () => {
  const t = setup();
  const p = await pairPhone0(t);
  assert.equal(p.f.status, 200);
  assert.match(p.f.json.id, /^[0-9a-f]{16}$/);
  assert.equal(JSON.stringify(p.f.json).includes(p.token), false);
  const stored = fs.readFileSync(path.join(t.dir, 'brain', 'devices.json'), 'utf8');
  assert.equal(stored.includes(p.token), false);
  assert.equal((await t.req('GET', '/api/caps', { token: p.token })).status, 200);
});
const pairPhone0 = (t, o) => t.pairPhone(o);

test('pairing refusals: no window, one attempt per window, wrong digits, bad commitment, hub person types other digits', async () => {
  let t = setup();
  assert.equal((await t.req('POST', '/api/pair/commit', { body: { c: Buffer.alloc(32).toString('base64') } })).json.error, 'pairing_closed');
  let p = await t.pairPhone({ phoneTypes: '000000' });
  assert.equal(p.f.status, 403);
  assert.equal(t.hc.listDevices().length, 0);
  // a failed try does not burn the window (L5): two more tries are allowed, then it is spent
  p = await t.pairPhone({ open: false, phoneTypes: '000000' }); assert.equal(p.f.status, 403);
  p = await t.pairPhone({ open: false, phoneTypes: '000000' }); assert.equal(p.f.status, 403);
  t.tick(61000); // past the 10/min pairing rate limit, still inside the 2 minute window
  p = await t.pairPhone({ open: false });
  assert.equal(p.c.status, 403, 'three tries spend the window');
  t.tick(61000);
  p = await t.pairPhone({ hubTypes: '000000' });
  if (p.f.status === 200) assert.fail('hub person typed the wrong digits but pairing succeeded');
  assert.equal(t.hc.listDevices().length, 0);
  // reveal that does not match the commitment
  t = setup();
  t.hc.openPairing({ onCode() {}, approve: async (s) => s });
  const c = await t.req('POST', '/api/pair/commit', { body: { c: crypto.randomBytes(32).toString('base64') } });
  const r = await t.req('POST', '/api/pair/reveal', { body: { sid: c.json.sid, eph: newEphemeral().pub.toString('base64'), n: crypto.randomBytes(16).toString('base64') } });
  assert.equal(r.status, 403);
  // expired window
  t = setup();
  t.hc.openPairing({ onCode() {}, approve: async (s) => s });
  t.tick(121000);
  assert.equal((await t.req('POST', '/api/pair/commit', { body: { c: crypto.randomBytes(32).toString('base64') } })).status, 403);
});

test('plain-code /api/pair is 404 unless legacyCodePairing; then it is left to the brain (null)', async () => {
  assert.equal((await setup().req('POST', '/api/pair', { body: { code: '123456' } })).status, 404);
  assert.equal(await setup({ legacyCodePairing: true }).req('POST', '/api/pair', { body: { code: '123456' } }), null);
  assert.equal(await setup().req('GET', '/api/status'), null); // not a control route
});

test('auth: no token, bad token, revoke on unpair, rotate', async () => {
  const t = setup();
  const { token, f } = await t.pairPhone();
  assert.equal((await t.req('GET', '/api/control/targets')).status, 401);
  assert.equal((await t.req('GET', '/api/control/targets', { token: 'notatoken_notatoken_notatoken_1234' })).status, 401);
  assert.equal((await t.req('GET', '/api/control/targets', { token })).status, 200);
  const fresh = t.hc.rotateToken(f.json.id);
  assert.equal((await t.req('GET', '/api/control/targets', { token })).status, 401); // old token dead
  assert.equal((await t.req('GET', '/api/control/targets', { token: fresh })).status, 200);
  assert.equal(t.hc.unpair(f.json.id), true);
  assert.equal((await t.req('GET', '/api/control/targets', { token: fresh })).status, 401);
  assert.equal(t.hc.rotateToken(f.json.id), null);
});

test('refused when HariAI is closed (everything), not in Game Mode (caps and control still answer)', async () => {
  const t = setup();
  const { token } = await t.pairPhone();
  t.st.game = true;
  const caps = await t.req('GET', '/api/caps', { token });
  assert.equal(caps.status, 200);
  assert.equal(caps.json.game_mode, true); assert.equal(caps.json.brain.serving, false);
  assert.equal((await t.req('POST', '/api/control/game_mode', { token, body: { active: false } })).status, 200);
  t.st.open = false;
  for (const [m, p] of [['GET', '/api/caps'], ['GET', '/api/control/targets'], ['POST', '/api/pair/commit']]) {
    assert.deepEqual((await t.req(m, p, { token })).json, { error: 'app_closed' });
  }
});

test('caps has the Swift shape', async () => {
  const t = setup(); const { token } = await t.pairPhone();
  const c = (await t.req('GET', '/api/caps', { token })).json;
  assert.deepEqual(Object.keys(c).sort(), ['app_version', 'brain', 'control', 'features', 'game_mode', 'limits', 'role', 'spec']);
  assert.deepEqual(c.control, { version: 1, endpoints: ['targets', 'stats', 'game_mode', 'open_app'] });
  assert.deepEqual(c.brain, { serving: true, models: ['mock'], busy: false });
  assert.deepEqual(c.limits, { chat_per_minute: 20, max_messages: 40, max_text: 8000 });
});

test('stats and Game Mode through PC Manager; PC Manager absent is 502 target_unreachable, never a crash', async () => {
  const t = setup(); const { token } = await t.pairPhone();
  let r = await t.req('GET', '/api/control/stats', { token });
  assert.deepEqual(r.json, { target: 'hub', stats: { schema: 1, cpu: { temp_c: 61 } } });
  assert.equal((await t.req('GET', '/api/control/game_mode', { token })).json.active, false);
  r = await t.req('POST', '/api/control/game_mode', { token, body: { active: true } });
  assert.deepEqual(r.json, { ok: true, target: 'hub', active: true });
  assert.equal(t.st.pc.active, true);
  assert.equal((await t.req('GET', '/api/control/game_mode', { token, query: { target: 'hub' } })).json.active, true);
  r = await t.req('POST', '/api/control/game_mode', { token, body: { active: false, target: 'hub' } });
  assert.equal(r.json.active, false);
  for (const bad of [{}, { active: 'yes' }, { active: 1 }]) assert.equal((await t.req('POST', '/api/control/game_mode', { token, body: bad })).status, 400);
  assert.equal((await t.req('GET', '/api/control/stats', { token, query: { target: '../etc' } })).status, 400);
  assert.equal((await t.req('GET', '/api/control/stats', { token, query: { target: 'nope' } })).status, 404);
  t.st.pcUp = false;
  for (const [m, p, b] of [['GET', '/api/control/stats'], ['GET', '/api/control/game_mode'], ['POST', '/api/control/game_mode', { active: true }]]) {
    r = await t.req(m, p, { token, body: b });
    assert.equal(r.status, 502); assert.deepEqual(r.json, { error: 'target_unreachable' });
  }
});

test('PC Manager client: file missing, non-loopback host, dead pid, bad answers all give null', async () => {
  const dir = tmp(); const disc = path.join(dir, 'api.json'); const tok = path.join(dir, 't');
  fs.writeFileSync(tok, 'secret-token');
  const mk = (fetch) => createPcManagerClient({ discoveryPath: disc, fetch });
  assert.equal(await mk(async () => { throw new Error('no'); }).stats(), null); // no file
  fs.writeFileSync(disc, JSON.stringify({ port: 1234, host: '10.0.0.9', tokenPath: tok }));
  assert.equal(await mk(async () => ({ ok: true, json: async () => ({}) })).stats(), null); // not loopback
  fs.writeFileSync(disc, JSON.stringify({ port: 1234, tokenPath: tok }));
  let seen; const good = mk(async (u, i) => { seen = { u, auth: i.headers.Authorization }; return { ok: true, json: async () => ({ schema: 1, active: true }) }; });
  assert.equal((await good.stats()).schema, 1);
  assert.deepEqual(seen, { u: 'http://127.0.0.1:1234/v1/system_stats', auth: 'Bearer secret-token' });
  assert.equal((await good.setGameMode(true)).active, true);
  assert.equal(await mk(async () => ({ ok: false })).stats(), null);
  assert.equal(await mk(async () => ({ ok: true, json: async () => [1] })).stats(), null);
  assert.equal(await mk(async () => ({ ok: true, json: async () => ({ active: 'x' }) })).gameMode(), null);
  fs.writeFileSync(disc, JSON.stringify({ port: 1234, pid: 2147483000, tokenPath: tok }));
  assert.equal(await good.stats(), null); // pid not alive
});

test('open_app: only Start Menu apps, no paths, no shells, exact name', async () => {
  const t = setup(); const { token } = await t.pairPhone();
  const tg = (await t.req('GET', '/api/control/targets', { token })).json.targets;
  assert.equal(tg.length, 1);
  assert.deepEqual(tg[0].apps, ['Spotify', 'Steam']); // "My App" has a space, PowerShell and cmd are denied
  const open = (app, target = 'hub') => t.req('POST', '/api/control/open_app', { token, body: { target, app } });
  let r = await open('Steam');
  assert.deepEqual(r.json, { ok: true, target: 'hub', app: 'Steam' });
  assert.deepEqual(t.st.launched, ['C:\\x\\Steam.lnk']);
  assert.equal((await open('steam')).json.error, 'app_not_allowed'); // exact match only
  assert.equal((await open('cmd')).json.error, 'app_not_allowed');
  assert.equal((await open('Notepad')).status, 403);
  for (const bad of ['C:\\Windows\\notepad.exe', '../evil', 'rm -rf', 'a'.repeat(41), '', 'Steam.exe /c']) assert.equal((await open(bad)).status, bad === 'Steam.exe /c' || bad ? 400 : 400);
  assert.equal((await open('Steam', 'pc')).status, 404);
  assert.equal((await t.req('POST', '/api/control/open_app', { token, body: { app: 'Steam' } })).status, 400); // target required, as the Swift hub
  assert.equal(t.st.launched.length, 1);
});

test('control: unknown route 404, bad json 400, too large 413, rate limit 30/min per device, control_off', async () => {
  let t = setup(); let { token } = await t.pairPhone();
  assert.equal((await t.req('GET', '/api/control/nothing', { token })).status, 404);
  assert.equal((await t.req('POST', '/api/control/game_mode', { token, body: '{bad' })).json.error, 'bad_json');
  assert.equal((await t.req('POST', '/api/control/game_mode', { token, body: 'x'.repeat(70000) })).status, 413);
  for (let i = 0; i < 27; i++) await t.req('GET', '/api/control/targets', { token }); // 3 used above (+1 rejected? bad_json counts) -> stay under
  let r; for (let i = 0; i < 5; i++) r = await t.req('GET', '/api/control/targets', { token });
  assert.equal(r.status, 429); assert.ok(r.headers['retry-after']);
  t.tick(61000);
  assert.equal((await t.req('GET', '/api/control/targets', { token })).status, 200);
  t = setup({ allowControl: () => false }); ({ token } = await t.pairPhone());
  assert.equal((await t.req('GET', '/api/control/targets', { token })).json.error, 'control_off');
  assert.equal((await t.req('GET', '/api/caps', { token })).status, 200);
});

test('Tailscale: tailnet peer must be the node the device paired from (peer_mismatch), whois silent = refused, own address skips', async () => {
  const phoneIP = '100.100.2.2'; const attacker = '100.100.7.7';
  const t = setup(); t.st.nodes = { [phoneIP]: { id: 'nodePHONE', name: 'phone' }, [attacker]: { id: 'nodeOTHER', name: 'x' } };
  const p = await t.pairPhone({ addr: phoneIP });
  assert.equal(p.f.status, 200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.dir, 'brain', 'devices.json'), 'utf8')).devices[p.f.json.id].node, 'nodePHONE');
  assert.equal((await t.req('GET', '/api/caps', { token: p.token, addr: phoneIP })).status, 200);
  let r = await t.req('GET', '/api/caps', { token: p.token, addr: attacker });
  assert.deepEqual([r.status, r.json.error], [403, 'peer_mismatch']);
  r = await t.req('GET', '/api/caps', { token: p.token, addr: '100.100.9.9' }); // whois cannot say
  assert.equal(r.json.error, 'peer_mismatch');
  assert.equal((await t.req('GET', '/api/caps', { token: p.token, addr: '100.100.1.1' })).status, 200); // the PC itself (tailscale serve path)
  assert.equal((await t.req('GET', '/api/caps', { token: p.token, addr: '::ffff:127.0.0.1' })).status, 200);
  // pairing from a peer Tailscale cannot name is refused
  const t2 = setup(); const p2 = await t2.pairPhone({ addr: '100.100.5.5' });
  assert.equal(p2.f.json.error, 'peer_mismatch');
  assert.equal(t2.hc.listDevices().length, 0);
});

test('whois parser', () => {
  assert.deepEqual(parseWhois({ Node: { StableID: 'n1', ComputedName: 'ph' }, UserProfile: { LoginName: 'a@b' } }), { id: 'n1', name: 'ph', login: 'a@b' });
  assert.equal(parseWhois({ Node: {} }), null); assert.equal(parseWhois(null), null);
});

test('audit: each control call is one actions.log line with the log format, no contents', async () => {
  const t = setup(); const { token } = await t.pairPhone();
  await t.req('GET', '/api/control/stats', { token });
  await t.req('POST', '/api/control/game_mode', { token, body: { active: true } });
  await t.req('POST', '/api/control/open_app', { token, body: { target: 'hub', app: 'Steam' } });
  await t.req('POST', '/api/control/open_app', { token, body: { target: 'hub', app: 'Notepad' } });
  const lines = fs.readFileSync(path.join(t.dir, 'actions.log'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(lines.map((l) => [l.action, l.target, l.result]), [['system_stats', 'hub', 'ok'], ['game_mode', 'on', 'ok'], ['open_app', 'Steam', 'ok'], ['open_app', 'Notepad', 'denied']]);
  for (const l of lines) { assert.equal(l.brain, 'local'); assert.equal(l.dry_run, false); assert.ok(Date.parse(l.time)); }
});

test('over real HTTP on loopback via serve(): caps, 401, 413, game mode', async () => {
  const t = setup(); const { token } = await t.pairPhone();
  const srv = http.createServer(async (req, res) => { if (!(await t.hc.serve(req, res))) { res.writeHead(404); res.end('{}'); } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(base + '/api/caps')).status, 401);
    const c = await fetch(base + '/api/caps', { headers: { authorization: `Bearer ${token}` } });
    assert.equal((await c.json()).role, 'hub');
    const g = await fetch(base + '/api/control/game_mode', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ active: true }) });
    assert.deepEqual(await g.json(), { ok: true, target: 'hub', active: true });
    const big = await fetch(base + '/api/control/game_mode', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: 'x'.repeat(70000) });
    assert.equal(big.status, 413);
    assert.equal((await fetch(base + '/other')).status, 404);
  } finally { srv.closeAllConnections(); await new Promise((ok) => srv.close(ok)); }
});

test('L3: PC Manager client reads the kit discovery file (pcmanager.json) first, then the legacy api.json', async () => {
  const dir = tmp(); const tok = path.join(dir, 't'); fs.writeFileSync(tok, 'kit-token');
  const kit = path.join(dir, 'pcmanager.json'); const legacy = path.join(dir, 'api.json');
  fs.writeFileSync(legacy, JSON.stringify({ port: 1111, tokenPath: tok }));
  const seen = []; const fetch = async (u) => { seen.push(u); return { ok: true, json: async () => ({ schema: 1 }) }; };
  const c = createPcManagerClient({ discoveryPath: [kit, legacy], fetch });
  await c.stats();
  assert.equal(seen.at(-1), 'http://127.0.0.1:1111/v1/system_stats', 'no kit file yet: legacy');
  fs.writeFileSync(kit, JSON.stringify({ port: 2222, tokenPath: tok }));
  await c.stats();
  assert.equal(seen.at(-1), 'http://127.0.0.1:2222/v1/system_stats', 'the kit file wins');
  fs.writeFileSync(kit, JSON.stringify({ port: 2222, pid: 2147483000, tokenPath: tok }));
  await c.stats();
  assert.equal(seen.at(-1), 'http://127.0.0.1:1111/v1/system_stats', 'a stale kit file falls back to the legacy one');
  assert.ok(require('../pcmanager').kitDiscoveryPath().endsWith(path.join('discovery', 'pcmanager.json')));
});

test('L4: control routes bind a device to its Tailscale login behind `tailscale serve`, and refuse the headers off loopback', async () => {
  const t = setup(); const lg = (u) => ({ 'tailscale-user-login': u });
  const r0 = await t.req('POST', '/api/pair/commit', { body: { c: Buffer.alloc(32).toString('base64') }, headers: lg('a@b.c'), remoteAddress: '100.64.0.7' });
  assert.equal(r0.status, 403); assert.equal(r0.json.error, 'bad_identity');
  const { token } = await t.pairPhone({ headers: lg('Owner@Example.com') });
  assert.equal((await t.req('GET', '/api/caps', { token, headers: lg('owner@example.com') })).status, 200);
  assert.equal((await t.req('GET', '/api/caps', { token, headers: lg('x@y.z') })).json.error, 'peer_mismatch');
  assert.equal((await t.req('GET', '/api/caps', { token })).json.error, 'peer_mismatch');
});
