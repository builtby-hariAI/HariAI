// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { createStatsFeed, policyFromProfile, buildSnapshot, createPcmReader } = require('../index');
const gen = require('../tools/gen-vectors');
const schema = require('../stats-feed.schema.json');

// ---------- helpers ----------
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

function fakeClock(start = 1764500000000) {
  const c = { t: start, timers: [], id: 0 };
  c.now = () => c.t;
  c.setTimer = (fn, ms) => { const h = { id: ++c.id, at: c.t + ms, fn }; c.timers.push(h); return h; };
  c.clearTimer = (h) => { c.timers = c.timers.filter((x) => x !== h); };
  c.advance = async (ms) => {
    const end = c.t + ms;
    for (;;) {
      await flush();
      const due = c.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      c.timers = c.timers.filter((x) => x !== due);
      c.t = Math.max(c.t, due.at);
      due.fn();
    }
    c.t = end; await flush();
  };
  return c;
}

function fakeChannel() {
  const ch = { out: [], closed: false, inbox: [], waiter: null };
  ch.send = async (m) => { if (ch.closed) throw new Error('closed'); ch.out.push(JSON.parse(JSON.stringify(m))); };
  ch.recv = () => new Promise((resolve, reject) => {
    if (ch.closed) return reject(new Error('closed'));
    if (ch.inbox.length) return resolve(ch.inbox.shift());
    ch.waiter = { resolve, reject };
  });
  ch.push = (m) => { if (ch.waiter) { const w = ch.waiter; ch.waiter = null; w.resolve(m); } else ch.inbox.push(m); };
  ch.close = () => { ch.closed = true; if (ch.waiter) { const w = ch.waiter; ch.waiter = null; w.reject(new Error('closed')); } };
  ch.stats = () => ch.out.filter((m) => m.t === 'stats');
  return ch;
}

const sample = (over = {}) => ({
  present: true,
  stats: { ok: true, source: 'sensors', cpu: { loadPct: 20, tempC: 50 }, gpu: { loadPct: 30, tempC: 60, vramUsedMB: 1000, vramTotalMB: 8000 }, ram: { usedGB: 8, totalGB: 16 }, fans: [{ rpm: 1000 }], ageSec: 1 },
  gameMode: { active: false }, detect: { detected: false },
  ...over,
});
function fakeReader(initial = sample()) {
  const r = { value: initial, reads: 0, read: async () => { r.reads++; return r.value; }, installed: () => !!r.value.present };
  return r;
}
function setup(over = {}) {
  const clock = fakeClock(); const reader = over.reader || fakeReader(); const ch = fakeChannel();
  const feed = createStatsFeed({ reader, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, isPaired: () => true, enabled: () => true, ...over });
  const sub = (mode = 'live', peer = { id: 'p1' }) => { const done = feed.serve(ch, peer, { t: 'stats-sub', mode }); return done; };
  return { clock, reader, ch, feed, sub };
}

// tiny JSON-schema checker for the subset stats-feed.schema.json uses
function check(s, v, p = '$') {
  const errs = [];
  const types = [].concat(s.type || []);
  const tOf = (x) => (x === null ? 'null' : Array.isArray(x) ? 'array' : Number.isInteger(x) ? 'integer' : typeof x);
  if (s.enum && !s.enum.some((e) => e === v)) errs.push(`${p}: not in enum`);
  if (types.length && !types.some((t) => t === tOf(v) || (t === 'number' && typeof v === 'number'))) errs.push(`${p}: type ${tOf(v)}`);
  if (typeof v === 'number') { if (s.minimum != null && v < s.minimum) errs.push(`${p}: below minimum`); if (s.maximum != null && v > s.maximum) errs.push(`${p}: above maximum`); }
  if (typeof v === 'string') { if (s.minLength != null && v.length < s.minLength) errs.push(`${p}: too short`); if (s.maxLength != null && v.length > s.maxLength) errs.push(`${p}: too long`); }
  if (Array.isArray(v)) { if (s.maxItems != null && v.length > s.maxItems) errs.push(`${p}: too many items`); if (s.items) v.forEach((x, i) => errs.push(...check(s.items, x, `${p}[${i}]`))); }
  if (v && typeof v === 'object' && !Array.isArray(v) && s.properties) {
    for (const k of s.required || []) if (!(k in v)) errs.push(`${p}.${k}: missing`);
    for (const k of Object.keys(v)) { if (s.properties[k]) errs.push(...check(s.properties[k], v[k], `${p}.${k}`)); else if (s.additionalProperties === false) errs.push(`${p}.${k}: not allowed`); }
  }
  return errs;
}
const validate = (m) => { const s = schema.messages[m && m.t]; return s ? check(s, m) : ['unknown t']; };

// ---------- snapshot: nulls, zeros, privacy, Game Mode ----------
test('null stays null, a real 0 stays 0, nothing unknown becomes 0', () => {
  const sparse = buildSnapshot({ stats: { source: 'basic', cpu: { loadPct: 7, tempC: null }, gpu: null, ram: { usedGB: 9.2, totalGB: 16 }, fans: [] }, gameMode: { active: false }, detect: null }, { seq: 1, ts: 5 });
  assert.deepEqual(sparse.cpu, { load: 7, temp: null });
  assert.deepEqual(sparse.gpu, { load: null, temp: null, vram_used: null, vram_total: null });
  assert.equal(sparse.fans, null);       // no fan reports an rpm: unknown
  assert.equal(sparse.age, null);
  assert.equal(sparse.gaming, null);     // no game_detect answer: unknown, not false
  assert.equal(sparse.src, 'basic');
  const zeros = buildSnapshot({ stats: { cpu: { loadPct: 0, tempC: 31 }, gpu: { loadPct: 0, tempC: 33, vramUsedMB: 0, vramTotalMB: 8192 }, ram: { usedGB: 0, totalGB: 16 } }, gameMode: { active: false }, detect: { detected: false } }, { seq: 1, ts: 5 });
  assert.equal(zeros.cpu.load, 0); assert.equal(zeros.gpu.vram_used, 0); assert.equal(zeros.ram.used, 0);
});

test('garbage values (strings, NaN, Infinity, negatives, wrong shapes) become null, never 0', () => {
  const m = buildSnapshot({ stats: { cpu: { loadPct: '50', tempC: NaN }, gpu: { loadPct: Infinity, tempC: -5, vramUsedMB: null, vramTotalMB: undefined }, ram: { usedGB: -1, totalGB: 'x' }, fans: 'fast' }, gameMode: { active: 'yes' }, detect: { detected: 1 } }, { seq: 1, ts: 5 });
  assert.deepEqual(m.cpu, { load: null, temp: null });
  assert.deepEqual(m.gpu, { load: null, temp: 0, vram_used: null, vram_total: null }); // -5 clamps into range, the shape stays valid
  assert.deepEqual(m.ram, { used: null, total: null });
  assert.equal(m.fans, null); assert.equal(m.game_mode, null); assert.equal(m.gaming, null);
  assert.deepEqual(validate(m), []);
});

test('sensors stopped (503): numbers are null, Game Mode flag still travels', () => {
  const m = buildSnapshot({ stats: null, gameMode: { active: true }, detect: { detected: false } }, { seq: 9, ts: 5 });
  assert.equal(m.src, 'none'); assert.equal(m.cpu.load, null); assert.equal(m.ram.total, null); assert.equal(m.game_mode, true);
});

test('Game Mode flag and gaming-now flag are separate booleans', () => {
  const b = (gm, d) => buildSnapshot({ stats: null, gameMode: gm, detect: d }, { seq: 1, ts: 1 });
  assert.equal(b({ active: true }, { detected: false }).game_mode, true);
  assert.equal(b({ active: true }, { detected: false }).gaming, false);
  assert.equal(b({ active: false }, { detected: true }).game_mode, false);
  assert.equal(b({ active: false }, { detected: true }).gaming, true);
  assert.equal(b(null, null).game_mode, null);
});

test('privacy: no process names or window titles, game name only when opted in and a game runs', () => {
  const src = { stats: { cpu: { loadPct: 1, tempC: 2 }, processes: [{ name: 'secret.exe' }], windowTitle: 'My bank' }, gameMode: { active: false }, detect: { detected: true, reason: 'known-game', launcher: 'steam', title: 'Example' } };
  const off = buildSnapshot(src, { seq: 1, ts: 1, gameName: 'Example Game' });
  assert.equal('game' in off, false);
  assert.ok(!JSON.stringify(off).includes('secret.exe') && !JSON.stringify(off).includes('My bank') && !JSON.stringify(off).includes('steam'));
  assert.equal(buildSnapshot(src, { seq: 1, ts: 1, showGameName: true, gameName: 'Example Game' }).game, 'Example Game');
  assert.equal('game' in buildSnapshot({ ...src, detect: { detected: false } }, { seq: 1, ts: 1, showGameName: true, gameName: 'Example Game' }), false);
  assert.equal(buildSnapshot(src, { seq: 1, ts: 1, showGameName: true, gameName: '  a\nb\u0000c  ' }).game, 'a b c');
  assert.equal(buildSnapshot(src, { seq: 1, ts: 1, showGameName: true, gameName: 'x'.repeat(200) }).game.length, 60);
});

test('profile policy: only a connected device with PC Manager on; show-game-name defaults off', () => {
  assert.deepEqual(policyFromProfile({ role: 'connected', pcManager: { enabled: true }, privacy: {} }), { enabled: true, showGameName: false });
  assert.deepEqual(policyFromProfile({ role: 'connected', pcManager: { enabled: true }, privacy: { showGameName: true } }), { enabled: true, showGameName: true });
  assert.equal(policyFromProfile({ role: 'hub', pcManager: { enabled: true } }).enabled, false);
  assert.equal(policyFromProfile({ role: 'standalone', pcManager: { enabled: true } }).enabled, false);
  assert.equal(policyFromProfile({ role: 'connected', pcManager: { enabled: false } }).enabled, false);
  assert.deepEqual(policyFromProfile(null), { enabled: false, showGameName: false });
});

// ---------- schema and vectors ----------
test('every built snapshot and every valid vector passes the schema, every invalid vector fails', () => {
  const v = gen.generate();
  for (const x of v.valid) assert.deepEqual(validate(x.message), [], x.name);
  for (const x of v.invalid) assert.notDeepEqual(validate(x.message), [], x.name);
  assert.ok(v.valid.length >= 10 && v.invalid.length >= 8);
});

test('Swift vectors on disk are up to date (run tools/gen-vectors.js after a change)', () => {
  const onDisk = JSON.parse(fs.readFileSync(path.join(gen.OUT, 'stats-feed.json'), 'utf8'));
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(gen.generate())));
  assert.equal(fs.readFileSync(path.join(gen.OUT, 'stats-feed.schema.json'), 'utf8'), fs.readFileSync(path.join(__dirname, '../stats-feed.schema.json'), 'utf8'));
});

test('a snapshot is tiny', () => {
  assert.ok(Buffer.byteLength(JSON.stringify(buildSnapshot(sample(), { seq: 99999, ts: 1764500000000 }))) < 400);
});

// ---------- subscription lifecycle ----------
test('nobody subscribed: nothing is read and nothing is sent', async () => {
  const { clock, reader, ch } = setup();
  await clock.advance(120000);
  assert.equal(reader.reads, 0); assert.equal(ch.out.length, 0);
});

test('subscribe: reply, first snapshot at once, then 1 per 5 s while live', async () => {
  const { clock, reader, ch, sub, feed } = setup();
  sub('live'); await clock.advance(0);
  assert.deepEqual(ch.out[0], { t: 'stats-r', ok: true, interval_ms: 5000, pcm: true });
  assert.equal(ch.stats().length, 1);
  await clock.advance(4999); assert.equal(ch.stats().length, 1);
  await clock.advance(1); assert.equal(ch.stats().length, 2);
  await clock.advance(60000); assert.equal(ch.stats().length, 14);
  assert.deepEqual(ch.stats().map((s) => s.seq), Array.from({ length: 14 }, (_, i) => i + 1));
  assert.equal(reader.reads, 14); assert.equal(feed.subscribers, 1);
  for (const s of ch.stats()) assert.deepEqual(validate(s), []);
});

test('idle dock: 1 per 30 s; switching modes keeps the rate limits', async () => {
  const { clock, ch, sub } = setup();
  sub('idle'); await clock.advance(0);
  assert.equal(ch.out[0].interval_ms, 30000);
  await clock.advance(29999); assert.equal(ch.stats().length, 1);
  await clock.advance(1); assert.equal(ch.stats().length, 2);
  await clock.advance(10000);                       // 10 s after the last snapshot
  ch.push({ t: 'stats-mode', mode: 'live' }); await clock.advance(0);
  assert.equal(ch.stats().length, 3);               // live asks for 5 s and 10 s have passed: the next one goes out at once
  await clock.advance(4999); assert.equal(ch.stats().length, 3);
  await clock.advance(1); assert.equal(ch.stats().length, 4);
  ch.push({ t: 'stats-mode', mode: 'idle' }); await clock.advance(29000);
  assert.equal(ch.stats().length, 4);
  await clock.advance(1000); assert.equal(ch.stats().length, 5);
});

test('rate limit: spamming mode changes or junk never makes snapshots closer than 5 s', async () => {
  const { clock, ch, sub } = setup();
  sub('live'); await clock.advance(0);
  for (let i = 0; i < 50; i++) { ch.push({ t: 'stats-mode', mode: i % 2 ? 'live' : 'idle' }); ch.push({ t: 'stats-sub', mode: 'live' }); ch.push({ t: 'whatever' }); await clock.advance(100); }
  await clock.advance(30000);
  const ts = ch.stats().map((s) => s.ts);
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] - ts[i - 1] >= 5000, `gap ${ts[i] - ts[i - 1]}`);
});

test('unsubscribe: stats-end, no more reads, no more snapshots', async () => {
  const { clock, reader, ch, sub, feed } = setup();
  const done = sub('live'); await clock.advance(6000);
  const n = ch.stats().length, r = reader.reads;
  ch.push({ t: 'stats-unsub' }); await clock.advance(0);
  assert.deepEqual(await done, { reason: 'unsub' });
  assert.deepEqual(ch.out.at(-1), { t: 'stats-end', reason: 'unsub' });
  await clock.advance(120000);
  assert.equal(ch.stats().length, n); assert.equal(reader.reads, r); assert.equal(feed.subscribers, 0); assert.ok(ch.closed);
});

test('hub drops the connection: subscription ends silently and the timer stops', async () => {
  const { clock, reader, ch, sub, feed } = setup();
  const done = sub('live'); await clock.advance(6000);
  ch.close(); await clock.advance(0);
  assert.deepEqual(await done, { reason: 'closed' });
  const r = reader.reads; await clock.advance(60000);
  assert.equal(reader.reads, r); assert.equal(feed.subscribers, 0);
});

test('refusals: not connected, disabled, bad request, too many', async () => {
  let a = setup({ isPaired: () => false });
  assert.deepEqual(await a.sub('live'), { reason: 'not_connected' });
  assert.deepEqual(a.ch.out[0], { t: 'stats-r', ok: false, code: 'not_connected' }); assert.equal(a.reader.reads, 0);
  a = setup({ enabled: () => false });
  assert.deepEqual(await a.sub('live'), { reason: 'disabled' }); assert.equal(a.reader.reads, 0);
  a = setup();
  assert.deepEqual(await a.feed.serve(a.ch, { id: 'p' }, { t: 'stats-sub', mode: 'turbo' }), { reason: 'bad_request' });
  const b = setup(); const feed = b.feed; const chans = [];
  for (let i = 0; i < 4; i++) { const c = fakeChannel(); chans.push(c); feed.serve(c, { id: 'p' + i }, { t: 'stats-sub', mode: 'idle' }); }
  await b.clock.advance(0); assert.equal(feed.subscribers, 4);
  const extra = fakeChannel();
  assert.deepEqual(await feed.serve(extra, { id: 'x' }, { t: 'stats-sub', mode: 'idle' }), { reason: 'busy' });
  await feed.dispose();
});

test('unpaired or switched off mid-stream ends the subscription', async () => {
  const st = { paired: true, on: true };
  const { clock, ch, sub } = setup({ isPaired: () => st.paired, enabled: () => st.on });
  const done = sub('live'); await clock.advance(6000);
  st.paired = false; await clock.advance(5000);
  assert.deepEqual(await done, { reason: 'unpaired' }); assert.deepEqual(ch.out.at(-1), { t: 'stats-end', reason: 'unpaired' });
  const b = setup({ enabled: () => st.on }); st.paired = true;
  const d2 = b.sub('live'); await b.clock.advance(1000); st.on = false; await b.clock.advance(5000);
  assert.deepEqual(await d2, { reason: 'disabled' });
});

test('the first message may be read by serve itself', async () => {
  const { clock, ch, feed } = setup();
  ch.push({ t: 'stats-sub', mode: 'live' });
  feed.serve(ch, { id: 'p1' }, null); await clock.advance(0);
  assert.equal(ch.stats().length, 1);
  await feed.dispose();
});

// ---------- sleep ----------
test('PC sleeps (power suspend): subscribers get stats-end sleep, timers stop, nothing resumes by itself', async () => {
  const handlers = {}; const power = { on: (e, f) => { handlers[e] = f; }, off: () => {} };
  const { clock, reader, ch, sub, feed } = setup({ power });
  const done = sub('live'); await clock.advance(6000);
  handlers.suspend(); await clock.advance(0);
  assert.deepEqual(await done, { reason: 'sleep' }); assert.deepEqual(ch.out.at(-1), { t: 'stats-end', reason: 'sleep' });
  const r = reader.reads; handlers.resume && handlers.resume(); await clock.advance(120000);
  assert.equal(reader.reads, r); assert.equal(feed.subscribers, 0);
});

test('PC slept without a power event (clock jumped): the next tick stops instead of sending a stale burst', async () => {
  const { clock, ch, sub } = setup();
  const done = sub('live'); await clock.advance(6000);
  const n = ch.stats().length;
  clock.t += 3600 * 1000;                               // the machine was asleep for an hour
  await clock.advance(5000);
  assert.deepEqual(await done, { reason: 'sleep' }); assert.equal(ch.stats().length, n);
});

// ---------- PC Manager absent ----------
test('PC Manager not installed: reply says pcm false, nothing sent, cheap re-check, then it appears and disappears', async () => {
  const reader = fakeReader({ present: false, stats: null, gameMode: null, detect: null });
  const { clock, ch, sub } = setup({ reader });
  sub('live'); await clock.advance(0);
  assert.deepEqual(ch.out[0], { t: 'stats-r', ok: true, interval_ms: 5000, pcm: false });
  await clock.advance(30000); assert.equal(ch.stats().length, 0); assert.equal(ch.out.filter((m) => m.t === 'stats-evt').length, 0);
  reader.value = sample();
  await clock.advance(5000);
  assert.deepEqual(ch.out.filter((m) => m.t === 'stats-evt'), [{ t: 'stats-evt', ev: 'pcm_present' }]); assert.equal(ch.stats().length, 1);
  reader.value = { present: false, stats: null, gameMode: null, detect: null };
  await clock.advance(5000);
  assert.deepEqual(ch.out.filter((m) => m.t === 'stats-evt').at(-1), { t: 'stats-evt', ev: 'pcm_absent' }); assert.equal(ch.stats().length, 1);
});

test('a reader that throws counts as absent and never breaks the feed', async () => {
  const reader = { read: async () => { throw new Error('boom'); } };
  const { clock, ch, sub, feed } = setup({ reader });
  sub('live'); await clock.advance(20000);
  assert.equal(ch.stats().length, 0); assert.equal(feed.subscribers, 1);
  await feed.dispose();
});

test('show game name: asked only when opted in and a game runs', async () => {
  let asked = 0; const st = { on: false };
  const reader = fakeReader(sample({ detect: { detected: true } }));
  const { clock, ch, sub } = setup({ reader, showGameName: () => st.on, getGameName: () => { asked++; return 'Example Game'; } });
  sub('live'); await clock.advance(0);
  assert.equal(asked, 0); assert.equal('game' in ch.stats()[0], false);
  st.on = true; await clock.advance(5000);
  assert.equal(asked, 1); assert.equal(ch.stats()[1].game, 'Example Game');
});

// ---------- PC Manager reader over real loopback ----------
function fakePcm({ stats = 200, token = 'a'.repeat(64) } = {}) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401); return res.end('{"error":"unauthorized"}'); }
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/v1/system_stats') return stats === 200 ? send(200, sample().stats) : send(stats, { error: 'unavailable' });
    if (req.url === '/v1/game_mode') return send(200, { active: true, since: '2026-11-30T12:00:00.000Z' });
    if (req.url === '/v1/game_detect') return send(200, { ok: true, detected: true, reason: 'fullscreen' });
    send(404, { error: 'not_found' });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, port: srv.address().port, token })));
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'statsfeed-'));
function writeDiscovery(dir, name, { port, token, host = '127.0.0.1', pid = process.pid }) {
  fs.mkdirSync(dir, { recursive: true });
  const tokenPath = path.join(dir, name + '.token'); fs.writeFileSync(tokenPath, token + '\n');
  fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify({ app: name, apiVersion: 1, host, port, tokenPath, pid }));
}

test('reader: reads system_stats, game_mode and game_detect over loopback with the bearer token', async () => {
  const dir = tmp(); const p = await fakePcm();
  try {
    writeDiscovery(dir, 'pcmanager', p);
    const rd = createPcmReader({ discoveryDir: dir });
    assert.equal(rd.installed(), true);
    const r = await rd.read();
    assert.equal(r.present, true); assert.equal(r.stats.cpu.loadPct, 20); assert.equal(r.gameMode.active, true); assert.equal(r.detect.detected, true);
    assert.deepEqual(p.seen.map((s) => s.url).sort(), ['/v1/game_detect', '/v1/game_mode', '/v1/system_stats']);
    assert.ok(p.seen.every((s) => s.auth === 'Bearer ' + p.token));
    const m = buildSnapshot(r, { seq: 1, ts: 1 });
    assert.equal(m.game_mode, true); assert.equal(m.gaming, true); assert.deepEqual(validate(m), []);
  } finally { p.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reader: sensors stopped (503) gives null stats but still present', async () => {
  const dir = tmp(); const p = await fakePcm({ stats: 503 });
  try {
    writeDiscovery(dir, 'pcmanager', p);
    const r = await createPcmReader({ discoveryDir: dir }).read();
    assert.equal(r.present, true); assert.equal(r.stats, null); assert.equal(r.gameMode.active, true);
  } finally { p.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reader: no discovery file, dead pid, non-loopback host, bad token file, nothing listening are all "absent"', async () => {
  const dir = tmp();
  try {
    let rd = createPcmReader({ discoveryDir: path.join(dir, 'missing') });
    assert.equal(rd.installed(), false); assert.equal((await rd.read()).present, false);
    writeDiscovery(dir, 'pcmanager', { port: 1, token: 'x', pid: 999999 });
    rd = createPcmReader({ discoveryDir: dir, alive: () => false });
    assert.equal((await rd.read()).present, false);
    writeDiscovery(dir, 'pcmanager', { port: 8080, token: 'x', host: '0.0.0.0' });
    assert.equal(createPcmReader({ discoveryDir: dir }).installed(), false);
    // nothing listens on the port in a live-looking file
    const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const port = s.address().port; await new Promise((r) => s.close(r));
    writeDiscovery(dir, 'pcmanager', { port, token: 'x' });
    assert.equal((await createPcmReader({ discoveryDir: dir, timeoutMs: 500 }).read()).present, false);
    fs.rmSync(path.join(dir, 'pcmanager.token'));
    assert.equal(createPcmReader({ discoveryDir: dir }).installed(), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reader: also finds the name pc-manager', async () => {
  const dir = tmp(); const p = await fakePcm();
  try { writeDiscovery(dir, 'pc-manager', p); assert.equal((await createPcmReader({ discoveryDir: dir }).read()).present, true); }
  finally { p.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- the real encrypted channel over loopback ----------
test('end to end over the real SecureChannel on 127.0.0.1: hub subscribes, receives snapshots, unsubscribes', async () => {
  const C = require('../../sync/crypto');
  const k1 = crypto.randomBytes(32), k2 = crypto.randomBytes(32);   // i2r, r2i
  const p = await fakePcm(); const dir = tmp(); writeDiscovery(dir, 'pcmanager', p);
  const feed = createStatsFeed({ reader: createPcmReader({ discoveryDir: dir }), isPaired: (id) => id === 'hub1', enabled: () => true });
  let served;
  const lst = net.createServer((sock) => { served = feed.serve(new C.SecureChannel(new C.Conn(sock), k2, k1), { id: 'hub1' }, null); });
  await new Promise((r) => lst.listen(0, '127.0.0.1', r));
  const sock = net.connect({ host: '127.0.0.1', port: lst.address().port }); await new Promise((r) => sock.once('connect', r));
  const hub = new C.SecureChannel(new C.Conn(sock), k1, k2);
  try {
    await hub.send({ t: 'stats-sub', mode: 'live' });
    const r = await hub.recv(3000); assert.equal(r.ok, true); assert.equal(r.interval_ms, 5000);
    const s = await hub.recv(3000); assert.deepEqual(validate(s), []); assert.equal(s.cpu.load, 20); assert.equal(s.game_mode, true); assert.equal(s.gaming, true);
    await hub.send({ t: 'stats-unsub' });
    const e = await hub.recv(3000); assert.deepEqual(e, { t: 'stats-end', reason: 'unsub' });
    assert.deepEqual(await served, { reason: 'unsub' });
  } finally { sock.destroy(); lst.close(); p.srv.close(); await feed.dispose(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('review fixes: a hub that stops reading cannot pin the slot; defaults fail closed; one subscription per peer', async () => {
  const hang = () => new Promise(() => {});
  const mkCh = (recvFn) => ({ send: (m) => (m.t === 'stats-r' ? Promise.resolve() : hang()), recv: recvFn || (() => new Promise(() => {})), close() {} });
  const reader = { read: async () => ({ present: true, stats: { cpu: { load: 1 } }, game: { active: false }, detect: { detected: false } }), installed: () => true };
  // defaults: nothing configured means refused
  const bare = createStatsFeed({ reader });
  assert.equal((await bare.serve(mkCh(), { id: 'x' }, { t: 'stats-sub', mode: 'live' })).reason, 'disabled');
  const noPair = createStatsFeed({ reader, enabled: () => true });
  assert.equal((await noPair.serve(mkCh(), { id: 'x' }, { t: 'stats-sub', mode: 'live' })).reason, 'not_connected');
  // a stuck send ends the subscription instead of holding the slot for ever
  const feed = createStatsFeed({ reader, enabled: () => true, isPaired: () => true, sendTimeoutMs: 40 });
  const res = await Promise.race([feed.serve(mkCh(), { id: 'hub' }, { t: 'stats-sub', mode: 'live' }), new Promise((r) => setTimeout(() => r({ reason: 'STUCK' }), 2000))]);
  assert.notEqual(res.reason, 'STUCK');
  // the same peer subscribing again replaces its older subscription
  const f2 = createStatsFeed({ reader, enabled: () => true, isPaired: () => true });
  const first = f2.serve({ send: async () => {}, recv: () => new Promise(() => {}), close() {} }, { id: 'hub' }, { t: 'stats-sub', mode: 'live' });
  await new Promise((r) => setTimeout(r, 20));
  f2.serve({ send: async () => {}, recv: () => new Promise(() => {}), close() {} }, { id: 'hub' }, { t: 'stats-sub', mode: 'live' });
  assert.equal((await first).reason, 'replaced');
});
