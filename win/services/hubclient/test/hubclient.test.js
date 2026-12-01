// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createBrainServer } = require('../../brain/index');
const { createHubClient, HubClient, HubError, discoverHub, featureAvailability } = require('../index');
const { fitMessages } = require('../client');

// ---- helpers (loopback only; temp dirs live next to the tests, never in the system temp) ----
const TMP = path.join(__dirname, '.tmp');
const tmp = () => { fs.mkdirSync(TMP, { recursive: true }); return fs.mkdtempSync(path.join(TMP, 'h-')); };
test.after(() => { fs.rmSync(TMP, { recursive: true, force: true }); });

const sleepNow = async () => {}; // no real backoff waiting in tests
const mockModel = (tokens = ['Hel', 'lo', '!'], delay = 0) => ({
  name: 'mock-model', aborted: 0, calls: 0,
  async *stream({ signal }) {
    this.calls++;
    signal.addEventListener('abort', () => { this.aborted++; }, { once: true });
    for (const t of tokens) { if (delay) await new Promise((r) => setTimeout(r, delay)); if (signal.aborted) return; yield t; }
  },
});
// A profile as @hari/setup writes it for a connected PC; LAN transport = loopback here.
const profile = (over = {}) => ({
  role: 'connected', hub: { id: 'h', tailscaleName: 'mac', lanAddress: '127.0.0.1' }, transports: { tailscale: false, lan: true },
  brain: { primary: 'home', fallback: 'local', localModelEnabled: false }, gameMode: { behavior: 'pause' }, sync: { memory: true, notes: true }, ...over,
});
const localBrain = (tokens = ['L1', 'L2']) => ({ name: 'pc-local', calls: 0, async *stream() { this.calls++; for (const t of tokens) yield t; } });
const collect = async (h) => { const out = []; for await (const e of h.events) out.push(e); return out; };
const text = (evs) => evs.filter((e) => e.t === 'token').map((e) => e.text).join('');

async function realHub(over = {}) {
  const state = { game: false, open: true };
  const model = over.model || mockModel();
  const srv = createBrainServer({ dataDir: tmp(), model, host: '127.0.0.1', port: 0, gameMode: () => state.game, appOpen: () => state.open, ...over });
  const { port } = await srv.start();
  return { srv, state, model, port };
}
// Commit-then-reveal, both people typing the digits they read on the OTHER screen. `typeHub`/`typePhone` let a test type wrong digits.
async function pairWith(client, srv, hub, { typeAtPc = (hubShown) => hubShown, typeAtHub = (pcShown) => pcShown } = {}) {
  let hubShown = ''; let pcShown = '';
  srv.openPairing({ onCode: (sas) => { hubShown = sas; }, approve: async () => typeAtHub(pcShown) });
  return client.pair({ hub, onCode: (d) => { pcShown = d; }, promptCode: async () => typeAtPc(hubShown) });
}
async function connect(hubInfo, { prof = profile(), local = null, game = () => false, pairIt = true, sleep = sleepNow } = {}) {
  const client = createHubClient({ dataDir: tmp(), profile: prof, localBrain: local, gameMode: game, sleep, random: () => 0.5, timeouts: { connectMs: 2000, probeMs: 2000, idleMs: 400 } });
  if (pairIt) {
    await pairWith(client, hubInfo.srv, { lanAddress: '127.0.0.1', port: hubInfo.port, name: 'Mac' });
  }
  return client;
}

// ---------------- against the REAL Node brain server ----------------

test('pairs with the real brain server, probes health, streams an answer', async () => {
  const hub = await realHub();
  const c = await connect(hub);
  assert.equal(c.isPaired(), true);
  const p = await c.probe();
  assert.equal(p.state, 'online');
  assert.deepEqual(p.caps.brain.models, ['mock-model']); // Node server has no /api/caps: described from /api/status
  assert.equal(p.caps.source, 'status');
  const evs = await collect(c.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }));
  assert.equal(evs[0].t, 'route'); assert.equal(evs[0].via, 'hub');
  assert.equal(text(evs), 'Hello!');
  assert.deepEqual(evs.at(-1), { t: 'done', via: 'hub' });
  await hub.srv.stop();
});

test('wrong digits typed at this PC fail and leave nothing paired; wrong digits typed at the hub do too', async () => {
  const hub = await realHub();
  const c = createHubClient({ dataDir: tmp(), profile: profile(), sleep: sleepNow });
  const at = { lanAddress: '127.0.0.1', port: hub.port };
  await assert.rejects(pairWith(c, hub.srv, at, { typeAtPc: () => '000000' }), (e) => e.code === 'bad_code');
  assert.equal(c.isPaired(), false);
  assert.equal((await c.probe()).state, 'unpaired');
  await assert.rejects(pairWith(c, hub.srv, at, { typeAtHub: () => '000000' }), (e) => e.code === 'bad_code');
  assert.equal(c.isPaired(), false);
  await hub.srv.stop();
});

test('the plain-code /api/pair is gone: the real hub answers 404 and the client never sends it', async () => {
  const hub = await realHub();
  const r = await fetch(`http://127.0.0.1:${hub.port}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"code":"123456"}' });
  assert.equal(r.status, 404);
  assert.ok(!/['"]\/api\/pair['"]/.test(require('node:fs').readFileSync(require.resolve('../client'), 'utf8')), 'client has no plain-code call');
  await hub.srv.stop();
});

test('ask refuses unless a person asked (AI never starts by itself)', async () => {
  const hub = await realHub();
  const c = await connect(hub);
  assert.throws(() => c.ask([{ role: 'user', content: 'hi' }]), /never_starts/);
  assert.throws(() => c.ask([{ role: 'user', content: 'hi' }], { userInitiated: 'yes' }), /never_starts/);
  assert.equal(hub.model.calls, 0);
  await hub.srv.stop();
});

test('cancel mid-stream stops the hub generating and ends with cancelled', async () => {
  const hub = await realHub({ model: mockModel(Array(200).fill('x'), 10) });
  const c = await connect(hub);
  const h = c.ask([{ role: 'user', content: 'long' }], { userInitiated: true });
  const evs = [];
  for await (const e of h.events) { evs.push(e); if (evs.filter((x) => x.t === 'token').length === 3) h.cancel(); }
  assert.equal(evs.at(-1).t, 'cancelled');
  assert.ok(evs.filter((x) => x.t === 'token').length < 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(hub.model.aborted >= 1, 'hub saw the connection close');
  await hub.srv.stop();
});

test('hub Game Mode / closed app: no local brain -> card, local brain -> used (and announced)', async () => {
  const hub = await realHub();
  const c1 = await connect(hub);
  hub.state.game = true;
  const card = (await collect(c1.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }))).at(-1);
  assert.equal(card.t, 'card'); assert.equal(card.id, 'mac_not_serving'); assert.equal(card.reason, 'game_mode');

  hub.state.game = false; hub.state.open = false;
  const card2 = (await collect(c1.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }))).at(-1);
  assert.equal(card2.id, 'mac_offline'); assert.equal(card2.message, 'Mac is offline'); assert.match(card2.hint, /Open HariAI/);

  const local = localBrain();
  hub.state.open = true;
  const c2 = await connect(hub, { prof: profile({ brain: { localModelEnabled: true } }), local });
  hub.state.open = false;
  const evs = await collect(c2.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }));
  assert.deepEqual(evs[0], { t: 'route', via: 'local', reason: 'app_closed', model: 'pc-local' });
  assert.equal(text(evs), 'L1L2');
  await hub.srv.stop();
});

test('hub busy (all streams taken) falls back to the card or the local brain', async () => {
  const hub = await realHub({ model: mockModel(Array(30).fill('z'), 20), maxStreams: 1 });
  const c = await connect(hub);
  const first = c.ask([{ role: 'user', content: 'one' }], { userInitiated: true });
  const it = first.events[Symbol.asyncIterator]();
  await it.next(); await it.next(); // route + first token: the one stream slot is taken
  const second = await collect(c.ask([{ role: 'user', content: 'two' }], { userInitiated: true }));
  assert.equal(second.at(-1).t, 'card'); assert.equal(second.at(-1).id, 'mac_busy');
  first.cancel(); await it.return();
  await hub.srv.stop();
});

test('hub stopped: "Mac is offline", after bounded retries with backoff', async () => {
  const hub = await realHub();
  const delays = [];
  const c = await connect(hub, { sleep: async (ms) => { delays.push(ms); } });
  await hub.srv.stop();
  const evs = await collect(c.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }));
  assert.equal(evs.at(-1).id, 'mac_offline'); assert.equal(evs.at(-1).message, 'Mac is offline');
  assert.deepEqual(delays, [225, 450]); // 300ms and 600ms, jittered at 0.75, two retries then give up
});

test('revoked device is reported as pair_needed', async () => {
  const hub = await realHub();
  const c = await connect(hub);
  for (const d of hub.srv.listDevices()) hub.srv.unpair(d.id);
  const card = (await collect(c.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }))).at(-1);
  assert.equal(card.id, 'pair_needed');
  await hub.srv.stop();
});

// ---------------- fake hub that goes offline mid-stream ----------------

async function fakeHub({ mode }) {
  const fakePair = require('../../brain/control/pairing').createPairing();
  let shown = ''; fakePair.open({ onCode: (s) => { shown = s; }, approve: async () => shown });   // the "hub person" agrees
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/api/pair/')) {
      const chunks = []; req.on('data', (c) => chunks.push(c));
      return req.on('end', async () => {
        const b = JSON.parse(Buffer.concat(chunks).toString() || '{}'); const u = (v) => Buffer.from(v, 'base64'); let r;
        if (req.url.endsWith('commit')) { const x = fakePair.commit(u(b.c)); r = x && { sid: x.sid, eph: x.eph.toString('base64'), n: x.n.toString('base64') }; }
        else if (req.url.endsWith('reveal')) r = fakePair.reveal(b.sid, u(b.eph), u(b.n)) && { ok: true };
        else { const tok = await fakePair.confirm(b.sid, b.code); r = tok && { id: 'fake', token: tok }; }
        res.writeHead(r ? 200 : 403, { 'content-type': 'application/json' }); res.end(JSON.stringify(r || { error: 'bad_code' }));
      });
    }
    if (req.url === '/api/status') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, device: 'pc', model: 'fake' })); }
    if (req.url === '/api/caps') { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"not_found"}'); }
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write('{"token":"Par"}\n');
    setTimeout(() => res.write('{"token":"is"}\n'), 20);
    if (mode === 'drop') setTimeout(() => { res.socket.destroy(); }, 60);        // Mac goes offline mid-answer
    if (mode === 'stall') { /* never finishes, never sends more */ }
    if (mode === 'error') setTimeout(() => { res.write('{"error":"model_error"}\n'); res.end(); }, 60);
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { srv, port: srv.address().port, shown: () => shown, close: () => new Promise((ok) => { srv.closeAllConnections(); srv.close(ok); }) };
}
async function pairFake(f, opts) {
  const c = createHubClient({ dataDir: tmp(), profile: profile(opts.prof), localBrain: opts.local || null, sleep: sleepNow, timeouts: { idleMs: 300, probeMs: 1000, connectMs: 1000 } });
  await c.pair({ hub: { lanAddress: '127.0.0.1', port: f.port }, onCode: () => {}, promptCode: async () => f.shown() });
  return c;
}

test('fake hub drops mid-stream: partial text kept, interrupted, NO silent replay on the local brain', async () => {
  const f = await fakeHub({ mode: 'drop' });
  const local = localBrain();
  const c = await pairFake(f, { local, prof: { brain: { localModelEnabled: true } } });
  const evs = await collect(c.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }));
  assert.equal(text(evs), 'Paris');
  const last = evs.at(-1);
  assert.equal(last.t, 'interrupted'); assert.equal(last.via, 'hub'); assert.equal(last.partial, 'Paris'); assert.equal(last.code, 'stream_cut');
  assert.equal(local.calls, 0);
  await f.close();
});

test('fake hub stalls: idle timeout ends the stream with timeout and the partial text', async () => {
  const f = await fakeHub({ mode: 'stall' });
  const c = await pairFake(f, {});
  const evs = await collect(c.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }));
  assert.equal(evs.at(-1).t, 'interrupted'); assert.equal(evs.at(-1).code, 'timeout'); assert.equal(evs.at(-1).partial, 'Paris');
  await f.close();
});

test('stream error line from the hub after words is surfaced as interrupted with its code', async () => {
  const f = await fakeHub({ mode: 'error' });
  const c = await pairFake(f, {});
  const evs = await collect(c.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }));
  assert.equal(evs.at(-1).code, 'model_error');
  await f.close();
});

test('hub goes away between probe and chat: before the first word it falls back', async () => {
  const f = await fakeHub({ mode: 'drop' });
  const local = localBrain();
  const c = await pairFake(f, { local, prof: { brain: { localModelEnabled: true } } });
  assert.equal((await c.probe()).state, 'online');
  await f.close(); // Mac gone now
  const evs = await collect(c.ask([{ role: 'user', content: 'hi' }], { userInitiated: true }));
  assert.equal(evs[0].via, 'local'); assert.equal(text(evs), 'L1L2');
});

// ---------------- client: retry, backoff, limits ----------------

const resp = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

test('transient failures retry with capped exponential backoff, then succeed', async () => {
  let n = 0; const delays = [];
  const c = new HubClient({ baseUrl: 'http://127.0.0.1:1', token: 't', retry: { max: 3, baseMs: 100, capMs: 250 }, random: () => 1, sleep: async (ms) => { delays.push(ms); },
    fetch: async () => { if (++n < 4) throw new TypeError('fetch failed'); return resp(200, { ok: true, model: 'm' }); } });
  assert.equal((await c.status()).model, 'm');
  assert.deepEqual(delays, [100, 200, 250]);
});

test('retries are bounded; busy and game_mode are never retried; rate_limited honors retry-after', async () => {
  let n = 0;
  const bounded = new HubClient({ baseUrl: 'http://x', retry: { max: 2 }, sleep: async () => {}, fetch: async () => { n++; return resp(500, {}); } });
  await assert.rejects(bounded.status(), (e) => e.code === 'server_error'); assert.equal(n, 3);
  for (const [status, code] of [[429, 'busy'], [503, 'game_mode'], [503, 'app_closed'], [401, 'not_paired']]) {
    n = 0;
    const c = new HubClient({ baseUrl: 'http://x', sleep: async () => {}, fetch: async () => { n++; return resp(status, { error: code }); } });
    await assert.rejects(c.status(), (e) => e.code === code); assert.equal(n, 1, code);
  }
  n = 0; const waits = [];
  const rl = new HubClient({ baseUrl: 'http://x', sleep: async (ms) => { waits.push(ms); },
    fetch: async () => (++n === 1 ? resp(429, { error: 'rate_limited' }, { 'retry-after': '2' }) : resp(200, { ok: true })) });
  assert.equal((await rl.status()).ok, true); assert.deepEqual(waits, [2000]);
});

test('a hung connection times out', async () => {
  const c = new HubClient({ baseUrl: 'http://x', timeouts: { probeMs: 30 }, retry: { max: 0 },
    fetch: (u, { signal }) => new Promise((_, bad) => signal.addEventListener('abort', () => bad(new Error('aborted')))) });
  await assert.rejects(c.status(), (e) => e.code === 'timeout');
});

test('fitMessages keeps within hub limits and ends with a user message', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(9000) }));
  const out = fitMessages([...many, { role: 'assistant', content: 'dangling' }]);
  assert.ok(out.length <= 40); assert.equal(out.at(-1).role, 'user'); assert.equal(out[0].role, 'user'); assert.ok(out.every((m) => m.content.length <= 8000));
  assert.throws(() => fitMessages([]), (e) => e.code === 'bad_messages');
});

// ---------------- discovery: Tailscale status + whois ----------------

const peer = (o = {}) => ({ name: 'mac', dnsName: 'mac.tail.ts.net', ip: '100.64.0.2', os: 'macOS', ...o });
const status = (peers) => async () => ({ running: true, self: { name: 'pc', dnsName: 'pc.tail.ts.net', ip: '100.64.0.1' }, peers });
const whoisOf = (map) => async (ip) => { if (!map[ip]) throw new Error('x'); return map[ip]; };
const IDS = { '100.64.0.1': { name: 'pc.tail.ts.net', shortName: 'pc', stableId: 'S-pc', login: 'u@example.test' },
  '100.64.0.2': { name: 'mac.tail.ts.net', shortName: 'mac', stableId: 'S-mac', login: 'u@example.test' } };
const rec = { name: 'Mac', tailscaleName: 'mac', port: 47822, scheme: 'http', stableId: 'S-mac', loginName: 'u@example.test' };

test('discovery: paired hub online on the tailnet and verified by whois', async () => {
  const d = await discoverHub({ record: rec, profile: { transports: { tailscale: true } }, getStatus: status([peer()]), whois: whoisOf(IDS) });
  assert.equal(d.ok, true); assert.equal(d.baseUrl, 'http://100.64.0.2:47822'); assert.equal(d.via, 'tailscale');
});

test('discovery: wrong node, other user, failed whois and offline hub are all refused with a reason', async () => {
  const go = (peers, ids, r = rec, p = { transports: { tailscale: true } }) => discoverHub({ record: r, profile: p, getStatus: status(peers), whois: whoisOf(ids) });
  assert.equal((await go([peer()], { ...IDS, '100.64.0.2': { ...IDS['100.64.0.2'], stableId: 'S-other' } })).reason, 'identity_mismatch');
  assert.equal((await go([peer()], { ...IDS, '100.64.0.2': { ...IDS['100.64.0.2'], login: 'x@example.test' } })).reason, 'identity_mismatch');
  assert.equal((await go([peer()], { '100.64.0.1': IDS['100.64.0.1'] })).reason, 'identity_unverified');
  assert.equal((await go([], IDS)).reason, 'hub_offline');
  assert.equal((await discoverHub({ record: null })).reason, 'not_paired');
  const down = await discoverHub({ record: rec, profile: { transports: { tailscale: true } }, getStatus: async () => { throw new Error('no'); }, whois: whoisOf(IDS) });
  assert.equal(down.reason, 'no_tailscale');
});

test('discovery: LAN fallback only when LAN mode is on and the address is private', async () => {
  const r = { ...rec, lanAddress: '192.168.1.20' };
  const off = { transports: { tailscale: true, lan: false } };
  assert.equal((await discoverHub({ record: r, profile: off, getStatus: status([]), whois: whoisOf(IDS) })).reason, 'hub_offline');
  const on = await discoverHub({ record: r, profile: { transports: { tailscale: true, lan: true } }, getStatus: status([]), whois: whoisOf(IDS) });
  assert.equal(on.baseUrl, 'http://192.168.1.20:47822'); assert.equal(on.via, 'lan');
  const pub = await discoverHub({ record: { ...rec, lanAddress: '8.8.8.8' }, profile: { transports: { lan: true, tailscale: false } } });
  assert.equal(pub.ok, false);
});

// ---------------- routing policy and availability (no network) ----------------

const fakeHubOpen = (result) => ({ open: async () => result });
const { createRouter } = require('../router');

test('Game Mode on this PC: hub still answers; local brain is blocked unless behavior is ignore', async () => {
  const onlineHub = { ok: true, caps: { brain: { models: ['m'] } }, client: { async *chat() { yield { t: 'token', text: 'A' }; yield { t: 'done' }; } } };
  const prof = profile({ brain: { localModelEnabled: true } });
  const local = localBrain();
  const r1 = createRouter({ profile: prof, hub: fakeHubOpen(onlineHub), localBrain: local, gameMode: () => true });
  assert.equal(text(await collect(r1.ask([{ role: 'user', content: 'x' }], { userInitiated: true }))), 'A');
  const r2 = createRouter({ profile: prof, hub: fakeHubOpen({ ok: false, reason: 'hub_offline' }), localBrain: local, gameMode: () => true });
  const evs = await collect(r2.ask([{ role: 'user', content: 'x' }], { userInitiated: true }));
  assert.equal(evs[0].id, 'paused_game_mode'); assert.equal(local.calls, 0);
  const r3 = createRouter({ profile: profile({ brain: { localModelEnabled: true }, gameMode: { behavior: 'ignore' } }), hub: fakeHubOpen({ ok: false, reason: 'hub_offline' }), localBrain: local, gameMode: () => true });
  assert.equal(text(await collect(r3.ask([{ role: 'user', content: 'x' }], { userInitiated: true }))), 'L1L2');
});

test('local brain is never used when the user did not enable one; game starting mid local answer stops it', async () => {
  const local = localBrain();
  const off = createRouter({ profile: profile(), hub: fakeHubOpen({ ok: false, reason: 'hub_offline' }), localBrain: local });
  const evs = await collect(off.ask([{ role: 'user', content: 'x' }], { userInitiated: true }));
  assert.deepEqual(evs.map((e) => e.t), ['card']); assert.equal(evs[0].message, 'Mac is offline'); assert.equal(local.calls, 0);
  let game = false;
  const slow = { name: 'l', async *stream() { yield 'a'; game = true; yield 'b'; } };
  const mid = createRouter({ profile: profile({ brain: { localModelEnabled: true } }), hub: fakeHubOpen({ ok: false, reason: 'unreachable' }), localBrain: slow, gameMode: () => game });
  const e2 = await collect(mid.ask([{ role: 'user', content: 'x' }], { userInitiated: true }));
  assert.equal(e2.at(-1).code, 'game_mode'); assert.equal(text(e2), 'a');
});

const { claudeFallback } = require('../claude-fallback');
const { ClaudeCliBrain } = require('../../../electron/brains');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
// A fake `claude -p` process: no real CLI, no network.
function fakeSpawn(lines, calls) {
  return (bin, args, o) => {
    calls.push({ bin, args, o });
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    setImmediate(() => { for (const l of lines) child.stdout.write(JSON.stringify(l) + String.fromCharCode(10)); child.stdout.end(); child.emit('close', 0); });
    return child;
  };
}
const delta = (t) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });

test('fallback order follows the profile: hub -> Claude CLI -> local (only if enabled)', async () => {
  const calls = []; const local = localBrain();
  const claude = claudeFallback(new ClaudeCliBrain({ spawn: fakeSpawn([delta('C1'), delta('C2')], calls), cwd: 'G:\empty' }));
  const down = fakeHubOpen({ ok: false, reason: 'hub_offline' });
  const hari = profile({ brain: { primary: 'home', fallback: 'claude-cli', localModelEnabled: true } });
  const r = createRouter({ profile: hari, hub: down, localBrain: local, fallbacks: { 'claude-cli': claude } });
  const evs = await collect(r.ask([{ role: 'user', content: 'x' }], { userInitiated: true }));
  assert.equal(evs[0].via, 'claude-cli'); assert.equal(text(evs), 'C1C2'); assert.equal(local.calls, 0);
  assert.equal(calls[0].o.shell, false); assert.equal(calls[0].o.cwd, 'G:\empty'); assert.equal(calls[0].bin, 'claude');
  // Claude fails before any word -> next in order is the local model
  const bad = { name: 'claude', async *stream() { throw new Error('not signed in'); } };
  const r2 = createRouter({ profile: hari, hub: down, localBrain: local, fallbacks: { 'claude-cli': bad } });
  assert.equal(text(await collect(r2.ask([{ role: 'user', content: 'x' }], { userInitiated: true }))), 'L1L2');
  // Claude is allowed while gaming (cloud, no GPU); local is not
  const r3 = createRouter({ profile: hari, hub: down, localBrain: local, fallbacks: { 'claude-cli': claude }, gameMode: () => true });
  assert.equal((await collect(r3.ask([{ role: 'user', content: 'x' }], { userInitiated: true })))[0].via, 'claude-cli');
});

test('Claude is never used when the profile does not list it', async () => {
  const calls = []; const local = localBrain();
  const claude = claudeFallback(new ClaudeCliBrain({ spawn: fakeSpawn([delta('C')], calls), cwd: 'x' }));
  const down = fakeHubOpen({ ok: false, reason: 'hub_offline' });
  for (const brain of [{ primary: 'home', fallback: 'none' }, { primary: 'home', fallback: 'local', localModelEnabled: true }, { primary: 'home' }]) {
    const r = createRouter({ profile: profile({ brain }), hub: down, localBrain: local, fallbacks: { 'claude-cli': claude } });
    const evs = await collect(r.ask([{ role: 'user', content: 'x' }], { userInitiated: true }));
    assert.ok(!evs.some((e) => e.via === 'claude-cli'));
  }
  assert.equal(calls.length, 0);
  // hub online: Claude is not touched either
  const up = { ok: true, caps: { brain: { models: [] } }, client: { async *chat() { yield { t: 'token', text: 'H' }; yield { t: 'done' }; } } };
  const hari = profile({ brain: { primary: 'home', fallback: 'claude-cli' } });
  assert.equal(text(await collect(createRouter({ profile: hari, hub: fakeHubOpen(up), fallbacks: { 'claude-cli': claude } }).ask([{ role: 'user', content: 'x' }], { userInitiated: true }))), 'H');
  assert.equal(calls.length, 0);
});

test('Claude fallback times out and stops the process', async () => {
  let killed = false;
  const slow = { async *chat({ signal }) { await new Promise((r) => signal.addEventListener('abort', r)); killed = true; } };
  const f = claudeFallback(slow, { timeoutMs: 30 });
  await assert.rejects((async () => { for await (const _ of f.stream({ messages: [] })) { /* none */ } })(), /claude_timeout/);
  assert.ok(killed);
});

test('router is only for a connected profile', async () => {
  const r = createRouter({ profile: { role: 'hub' }, hub: fakeHubOpen({ ok: false, reason: 'hub_offline' }) });
  await assert.rejects(collect(r.ask([{ role: 'user', content: 'x' }], { userInitiated: true })), /not_connected/);
});

test('feature availability: hub-owned data vs PC-owned features', () => {
  const on = featureAvailability({ profile: profile(), hub: { state: 'online' } });
  assert.equal(on.memory.source, 'hub'); assert.equal(on.assistant.source, 'hub');
  const off = featureAvailability({ profile: profile(), hub: { state: 'offline' }, gameMode: true, cache: { notes: true, lastSyncAt: 5 } });
  assert.equal(off.memory.available, false); assert.equal(off.notes.mode, 'read_only'); assert.equal(off.assistant.message, 'Mac is offline');
  for (const k of ['game_mode', 'pc_manager', 'local_tools']) { assert.equal(off[k].available, true); assert.equal(off[k].source, 'local'); }
  const gaming = featureAvailability({ profile: profile({ brain: { localModelEnabled: true } }), hub: { state: 'offline' }, gameMode: true, localBrain: true });
  assert.equal(gaming.assistant.reason, 'game_mode');
  const own = featureAvailability({ profile: profile({ brain: { localModelEnabled: true } }), hub: { state: 'offline' }, localBrain: true });
  assert.equal(own.assistant.source, 'local');
  assert.equal(featureAvailability({ profile: profile(), hub: { state: 'unpaired' } }).memory.reason, 'pair_needed');
});

test('HubError flags', () => {
  assert.equal(new HubError('busy').fallbackable, true);
  assert.equal(new HubError('bad_messages').fallbackable, false);
  assert.equal(new HubError('timeout').transient, true);
});

test('hub secrets are sealed with the OS crypt (DPAPI via safeStorage); plain files from older versions are migrated once', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { fileSecrets } = require('../secrets');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-sec-'));
  const crypt = { available: () => true, encrypt: (s) => Buffer.from('E!' + s), decrypt: (b) => b.toString().slice(2) };
  const file = path.join(dir, 'hubclient', 'hub-token.secret');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'plain-token'); // an old version's plain secret
  const s = fileSecrets(dir, { crypt });
  assert.equal(s.get('hub-token'), 'plain-token');
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('HARIENC1:'), 'migrated to sealed');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('plain-token'));
  assert.equal(s.get('hub-token'), 'plain-token'); // sealed read round-trips
  s.set('hub-token', 'new-token');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('new-token'));
  assert.equal(s.get('hub-token'), 'new-token');
  fs.writeFileSync(file, 'again-plain'); s.migrate();
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('HARIENC1:'));
  // without OS encryption it stays a plain owner-only file (never a home-made cipher)
  const p = fileSecrets(fs.mkdtempSync(path.join(os.tmpdir(), 'hari-sec-')), { crypt: { available: () => false } });
  p.set('x', 'v'); assert.equal(p.get('x'), 'v');
  s.delete('hub-token'); assert.equal(s.get('hub-token'), null);
});

test('L7: icacls grants the current user by SID, not the USERNAME env var; no SID means no grant', () => {
  const { restrict } = require('../secrets');
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, ...args]); return cmd === 'whoami' ? '"PC/hari","S-1-5-21-111-222-333-1001"\r\n' : ''; };
  const saved = process.env.USERNAME; process.env.USERNAME = '';
  try {
    assert.equal(restrict('/x.secret', { platform: 'win32', exec }), true);
    const ic = calls.find((c) => c[0] === 'icacls');
    assert.ok(ic.includes('*S-1-5-21-111-222-333-1001:F'));
    assert.equal(restrict('/x.secret', { platform: 'win32', exec: () => { throw new Error('no whoami'); } }), false);
  } finally { if (saved === undefined) delete process.env.USERNAME; else process.env.USERNAME = saved; }
});
