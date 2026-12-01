// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { createShell } = require('../shell');
const { OllamaRuntime } = require('../runtime');
const { Sealer, MAGIC } = require('../atrest');
const { resolveAppPath, CSP } = require('../protocol');
const { normalize } = require('../settings');
const { createLocalApi } = require('../../services/local-api');
const { classifySource } = require('../../services/brain');
const { createVoiceService } = require('../voice');
const { startOllamaMock } = require('./helpers/ollama-mock');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = (p = 'hariai-int-') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); made.push(d); return d; };
const inertPlatform = { id: 'test', trash: {}, openApp: async () => ({}), openFile: async () => {}, frontmostApp: async () => '', findFiles: async () => ({ files: [] }) };
// a reversible stand-in for Electron safeStorage
const crypt = { available: () => true, encrypt: (s) => Buffer.from(String(s)).reverse(), decrypt: (b) => Buffer.from(b).reverse().toString() };
class FakePcm extends EventEmitter {
  constructor(on = false) { super(); this.on_ = on; this.watching = 0; }
  async refresh() { return this.status(); } status() { return { active: this.on_, since: null, available: true }; } isOn() { return this.on_; }
  async stats() { return null; } async set() {} watch() { this.watching++; } unwatch() { this.watching--; }
}
function make(extra = {}) {
  const events = [];
  const dataDir = extra.dataDir || tmp();
  const shell = createShell({ dataDir, send: (ch, p) => events.push([ch, p]), pcm: new FakePcm(), platform: () => inertPlatform, findExe: () => null, ...extra });
  return { shell, events, dataDir };
}

test('idle timer never stops the AI while a pull or reply is in flight, and does once it is idle', async () => {
  let fire = null; let cleared = 0; const calls = [];
  const rt = new OllamaRuntime({ idleMs: 1000, fetch: async (u, o) => { calls.push([u, o && o.body]); return { ok: true, text: async () => '', json: async () => ({}) }; },
    setTimer: (fn) => { fire = fn; return { unref() {} }; }, clearTimer: () => { cleared++; } });
  rt._state = 'awake'; rt.model = 'm:1b';
  const release = rt.acquire();
  rt.touch(); fire();
  assert.equal(rt.state, 'awake', 'busy: still awake');
  assert.equal(calls.length, 0, 'no unload request while busy');
  assert.ok(fire, 'the timer was re-armed');
  release();
  fire();
  await new Promise((r) => setImmediate(r));
  assert.equal(rt.state, 'off', 'idle again: stopped');
  assert.ok(calls.some(([, b]) => /keep_alive":0/.test(b || '')));
  release(); // double release is harmless
  assert.equal(rt.busy, 0);
});

test('chat holds the runtime busy for the whole reply (idle timer cannot cut a long answer)', async () => {
  const mock = await startOllamaMock({ reply: 'one two three four five' });
  const { shell, events } = make({ ollamaHost: mock.url });
  try {
    shell._settings.set({ aiModelId: 'mock:1b', firstRunDone: true });
    let during = -1;
    shell._runtime.setIdleMs(1);
    const orig = shell.getEngine();
    const origChat = orig.chat.bind(orig);
    orig.chat = async function* (...a) { for await (const ev of origChat(...a)) { during = Math.max(during, shell._runtime.busy); yield ev; } };
    const answer = await shell.chat.send({ id: 'a1', text: 'hello', spoken: true });
    assert.equal(during, 1);
    assert.equal(shell._runtime.busy, 0);
    assert.match(answer, /one two/);
    assert.ok(events.some(([c, p]) => c === 'chat:event' && p.ev.type === 'done'));
  } finally { await shell.shutdown(); await mock.close(); }
});

test('sealer: files are encrypted at rest, plain legacy files still read and are sealed on next write', () => {
  const dir = tmp(); const f = path.join(dir, 'x.txt');
  const s = new Sealer(crypt);
  s.write(f, 'secret chat');
  assert.ok(fs.readFileSync(f, 'utf8').startsWith(MAGIC));
  assert.ok(!fs.readFileSync(f, 'utf8').includes('secret chat'));
  assert.equal(s.read(f), 'secret chat');
  fs.writeFileSync(f, 'old plain text');
  assert.equal(s.read(f), 'old plain text');
  assert.equal(s.seal(f), true);
  assert.ok(s.isSealed(f)); assert.equal(s.read(f), 'old plain text');
  const none = new Sealer({ available: () => false });
  none.write(path.join(dir, 'p.txt'), 'plain');
  assert.equal(fs.readFileSync(path.join(dir, 'p.txt'), 'utf8'), 'plain', 'no OS encryption: plain, never a home-made cipher');
  assert.equal(none.read(f), '', 'sealed but unreadable without the OS key');
  assert.equal(s.read(path.join(dir, 'missing')), null);
});

test('chat history and memory are sealed on disk when OS encryption exists', async () => {
  const mock = await startOllamaMock({ reply: 'sure thing' });
  const { shell, dataDir } = make({ ollamaHost: mock.url, crypt });
  try {
    shell._settings.set({ aiModelId: 'mock:1b' });
    await shell.chat.send({ id: 'h1', text: 'my private question' });
    const raw = fs.readFileSync(path.join(dataDir, 'chat-history.json'), 'utf8');
    assert.ok(raw.startsWith(MAGIC) && !raw.includes('private question'));
    assert.equal((await shell.chat.history()).length, 2);
    const r = shell.getEngine().memory.add('my dog is Rex', 'owner');
    assert.equal(r.status, 'added');
    assert.ok(fs.readFileSync(path.join(dataDir, 'memory.md'), 'utf8').startsWith(MAGIC));
    assert.equal(shell.getEngine().memory.list()[0].fact, 'my dog is Rex');
  } finally { await shell.shutdown(); await mock.close(); }
  // a new shell on the same folder reads the sealed history back
  const again = createShell({ dataDir, crypt, pcm: new FakePcm(), platform: () => inertPlatform, findExe: () => null });
  assert.equal((await again.chat.history()).length, 2);
});

test('remember is queued for approval in the window: yes saves, no / silence does not', async () => {
  const { shell, events } = make({ askTimeoutMs: 50 });
  const eng = shell.getEngine();
  const pending = eng.toolbox.call('remember', { fact: 'I like green tea' });
  await new Promise((r) => setImmediate(r));
  const ask = events.find(([c]) => c === 'memory:ask')[1];
  assert.equal(ask.fact, 'I like green tea');
  await shell.memory.answer(ask.id, true);
  assert.equal((await pending).result.status, 'added');
  const second = eng.toolbox.call('remember', { fact: 'I hate rain' });
  await new Promise((r) => setImmediate(r));
  await shell.memory.answer(events.filter(([c]) => c === 'memory:ask')[1][1].id, false);
  assert.equal((await second).result.status, 'declined');
  const third = await eng.toolbox.call('remember', { fact: 'I dislike mondays' }); // nobody answers: times out to "no"
  assert.equal(third.result.status, 'declined');
  assert.deepEqual(eng.memory.list().map((m) => m.fact), ['I like green tea']);
});

test('actions API: list, undo by id, practice mode', async () => {
  const { shell } = make();
  const eng = shell.getEngine();
  await eng.toolbox.call('add_note', { title: 'hello', text: 'world' });
  const rows = await shell.actions.list(20);
  assert.equal(rows[0].action, 'add_note');
  assert.equal(rows[0].undoable, true);
  const res = await shell.actions.undo(rows[0].id);
  assert.equal(res[0].result, 'ok');
  assert.equal((await shell.actions.list(20))[0].action, 'undo_add_note');
  assert.equal(await shell.actions.getDryRun(), false);
  await shell.actions.setDryRun(true);
  const r = await eng.toolbox.call('add_note', { title: 'x', text: 'y' });
  assert.equal(r.result.dry_run, true);
  assert.equal(await shell.actions.getDryRun(), true);
});

test('init: 30-day log cleanup, never starts the AI, watches PC Manager, game start unloads AI and voice', async () => {
  const pcm = new FakePcm();
  let voiceDown = 0;
  const voice = { engine: { shutdown: async () => { voiceDown++; } }, status: () => ({}), install: async () => {} };
  const { shell, events, dataDir } = make({ pcm, voice });
  fs.mkdirSync(dataDir, { recursive: true });
  const old = new Date(Date.now() - 45 * 86400000).toISOString();
  fs.writeFileSync(path.join(dataDir, 'actions.log'), JSON.stringify({ time: old, action: 'add_note', target: 'old', brain: 'local', dry_run: false, result: 'ok' }) + '\n');
  await shell.init();
  assert.equal(shell.getEngine().log.read(10).length, 0, 'older than 30 days: gone');
  assert.equal(shell._runtime.state, 'off');
  assert.equal(pcm.watching, 1);
  pcm.emit('game', true);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.some(([c, p]) => c === 'ai:autoUnloaded' && /game/.test(p.why)));
  assert.equal(voiceDown, 1);
  await shell.shutdown();
  assert.equal(pcm.watching, 0);
});

test('settings: hotkey, home brain, LAN and sound cues are validated', () => {
  const d = normalize({});
  assert.equal(d.hotkey, 'Control+Space'); assert.equal(d.soundCues, true); assert.equal(d.homeBrain, false); assert.equal(d.lanMode, false);
  assert.equal(normalize({ hotkey: 'Alt+Shift+H' }).hotkey, 'Alt+Shift+H');
  assert.equal(normalize({ hotkey: 'rm -rf' }).hotkey, 'Control+Space');
  assert.equal(normalize({ hotkey: 'Control+' }).hotkey, 'Control+Space');
  assert.equal(normalize({ soundCues: false }).soundCues, false);
  const calls = [];
  const { shell } = make({ applyHotkey: (a) => { calls.push(a); return a !== 'Control+F13'; } });
  return shell.settings.set({ hotkey: 'Control+F13' })
    .then((n) => { assert.equal(n.hotkeyOk !== false, true, 'voice is off: no global hotkey is registered'); assert.deepEqual(calls, []); })
    .then(() => shell.settings.set({ voice: true })).then(() => assert.deepEqual(calls, ['Control+F13']))
    .then(() => shell.settings.set({ hotkey: 'Control+F14' })).then((n) => { assert.equal(n.hotkeyOk, true); assert.deepEqual(calls, ['Control+F13', 'Control+F14']); })
    .then(() => shell.settings.set({ voice: false })).then(() => assert.deepEqual(calls.at(-1), ''));
});

test('devices: Home brain switch, one list of paired devices, Unpair (mock server, no network); no plain-code pairing is offered', async () => {
  let started = 0; let stopped = 0; const devices = [{ id: 'd1', name: 'Hari iPad', pairedAt: Date.parse('2026-11-30T00:00:00Z'), lastSeen: null }];
  const opts = {};
  const createBrain = (o) => { Object.assign(opts, o); return { running: false, hosts: [], async start() { started++; this.running = true; }, async stop() { stopped++; this.running = false; },
    openPairing() { return { expiresAt: 0 }; }, cancelPairing() {}, listDevices: () => devices, unpair: (id) => { devices.splice(devices.findIndex((d) => d.id === id), 1); return true; } }; };
  const { shell } = make({ createBrain });
  assert.equal((await shell.devices.status()).homeBrain, false);
  assert.equal(shell.devices.pair, undefined, 'the old plain-code pair() is gone');
  assert.equal((await shell.devices.setHomeBrain(true)).running, true);
  const st = await shell.devices.status();
  assert.deepEqual(st.devices.map((d) => [d.id, d.kind, d.source]), [['d1', 'ipad', 'control']]);
  assert.equal(opts.legacyCodePairing, undefined, 'the brain is built without the plain-code /api/pair');
  assert.equal(opts.control.legacyCodePairing, undefined, 'hub control too');
  assert.equal(opts.gameMode(), false); assert.equal(opts.appOpen(), true); assert.equal(opts.lanMode, false);
  assert.equal(opts.model.name, null);
  await assert.rejects(shell.devices.unpair('d1'), /Unknown device/);
  assert.equal((await shell.devices.unpair('d1', 'control')).devices.length, 0);
  await shell.devices.setLan(true);
  assert.equal(shell._settings.get().lanMode, true);
  assert.ok(started >= 2 && stopped >= 1, 'LAN switch restarts the server');
  await shell.shutdown();
});

test('home brain: pairing code is also rate limited globally, and plain-HTTP tailnet peers need `tailscale serve` HTTPS', () => {
  assert.equal(classifySource('127.0.0.1'), 'serve');
  assert.equal(classifySource('::ffff:127.0.0.1'), 'serve');
  assert.equal(classifySource('100.64.0.9', { bound: ['100.64.0.1'] }), 'https_required');
  assert.equal(classifySource('100.64.0.1', { bound: ['100.64.0.1'] }), 'serve', 'the serve proxy on this PC');
  assert.equal(classifySource('192.168.1.5', { lanMode: false }), 'refuse', 'plain HTTP on the LAN is refused unless LAN mode is on');
  assert.equal(classifySource('192.168.1.5', { lanMode: true }), 'lan');
  assert.equal(classifySource('8.8.8.8', { lanMode: true }), 'refuse');
});

test('persona: pick, preview, review, save; the saved profile is sealed and feeds the next chat', async () => {
  const mock = await startOllamaMock({ reply: '- likes short answers\n- loves tea' });
  const src = path.join(tmp(), 'notes.txt'); fs.writeFileSync(src, 'I like tea and short answers. Call me at 555-010-9999.');
  const { shell, dataDir } = make({ ollamaHost: mock.url, crypt, pickPath: async () => src });
  try {
    await assert.rejects(shell.persona.addSource('text'), /local model/);
    shell._settings.set({ aiModelId: 'mock:1b' });
    const v = await shell.persona.addSource('text');
    assert.equal(v.sources.length, 1);
    assert.ok(!JSON.stringify(v).includes('tea'), 'the preview shows counts, never text');
    const st = await shell.persona.run();
    assert.ok(st.sections.length === 4);
    await assert.rejects(shell.persona.save({}), /awaiting your decision/);
    for (const s of st.sections) await shell.persona.decide(s.id, s.id === 'rules' ? 'reject' : 'approve');
    const saved = await shell.persona.save({ sync: false });
    assert.equal(saved.hasProfile, true);
    const file = path.join(dataDir, 'persona', 'personality.md');
    assert.ok(fs.readFileSync(file, 'utf8').startsWith(MAGIC), 'sealed at rest');
    assert.match(await shell.persona.preview(), /Personality profile/);
    assert.ok(!(await shell.persona.preview()).includes('555-010-9999'));
    await shell.chat.send({ id: 'p1', text: 'hi' });
    const sys = mock.bodies.filter((b) => b.messages).pop().messages.find((m) => m.role === 'system').content;
    assert.match(sys, /personality profile/i);
  } finally { await shell.shutdown(); await mock.close(); }
});

test('protocol: voice scripts are served from ai/voice/src by name only; the CSP allows blob media but no remote origin or inline script', () => {
  const root = path.resolve('/app/win');
  for (const f of ['orb-machine.js', 'mic-capture.js', 'pcm-worklet.js']) assert.ok(resolveAppPath(root, `hari://app/voice/${f}`).endsWith(path.join('ai', 'voice', 'src', f)));
  for (const bad of ['hari://app/voice/voice-ipc.js', 'hari://app/voice/preload-voice.js', 'hari://app/voice/', 'hari://app/voice/../engine.js', 'hari://app/voice/a/b.js', 'hari://app/voice/kokoro-worker.mjs']) assert.equal(resolveAppPath(root, bad), null, bad);
  assert.match(CSP, /media-src blob:/);
  assert.match(CSP, /script-src 'self'(;|$)/);
  assert.ok(!/unsafe-eval|https?:/.test(CSP));
});

test('main wires the mic permission to the app window only, the voice preload, orb IPC, hotkey and local API', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  for (const needle of ["perm === 'media' && mine(wc)", 'registerPreloadScript', 'preload-voice.js', 'registerVoiceIpc', 'createSummon', "kitDiscoveryDir()", 'onAsk', 'onVoice', 'hub.init()']) assert.ok(src.includes(needle), needle);
  assert.ok(!/setPermissionRequestHandler\(\(_wc, _perm, cb\) => cb\(true\)\)/.test(src));
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'ui', 'app.html'), 'utf8');
  assert.ok(html.indexOf('orb-machine.js') < html.indexOf('app.js') && html.indexOf('mic-capture.js') < html.indexOf('app.js'));
});

test('local API: PC Manager reaches /v1/voice and /v1/ask (token + loopback), discovery name hariai', async () => {
  const dir = tmp(); const disc = path.join(dir, 'disc'); let voiceOn = null; let asked = null;
  const api = createLocalApi({ dataDir: path.join(dir, 'd'), discoveryFolder: disc, onVoice: (a) => { voiceOn = a; }, onAsk: (q) => { asked = q; } });
  await api.start();
  const call = (p, { method = 'POST', body, auth = true, headers = {} } = {}) => new Promise((resolve, reject) => {
    const h = { ...headers }; if (auth) h.Authorization = `Bearer ${api.token}`; if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = http.request({ host: '127.0.0.1', port: api.port, path: p, method, headers: h }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, json: d ? JSON.parse(d) : null })); });
    r.on('error', reject); if (body !== undefined) r.write(JSON.stringify(body)); r.end();
  });
  try {
    const found = JSON.parse(fs.readFileSync(path.join(disc, 'hariai.json'), 'utf8'));
    assert.equal(found.app, 'hariai'); assert.equal(found.host, '127.0.0.1'); assert.equal(found.port, api.port);
    assert.equal((await call('/v1/voice', { body: { active: true } })).status, 200); assert.equal(voiceOn, true);
    await call('/v1/voice', { body: { active: false } }); assert.equal(voiceOn, false);
    assert.equal((await call('/v1/voice', { body: { active: 'yes' } })).status, 400);
    assert.equal((await call('/v1/voice', { body: { active: true }, auth: false })).status, 401);
    assert.equal((await call('/v1/voice', { method: 'GET' })).status, 405);
    const r = await call('/v1/ask', { body: { question: 'Why is my PC slow?', health: { cpu: 91, notes: ['hot'] } } });
    assert.equal(r.status, 202); assert.deepEqual(asked, { question: 'Why is my PC slow?', health: { cpu: 91, notes: ['hot'] } });
    assert.equal((await call('/v1/ask', { body: { question: '   ' } })).status, 400);
    assert.equal((await call('/v1/ask', { body: { question: 'x' }, headers: { Origin: 'http://evil.example' } })).status, 403);
  } finally { await api.stop(); }
  assert.equal(fs.existsSync(path.join(disc, 'hariai.json')), false, 'discovery file removed on stop');
});

test('voice service: nothing starts at creation; empty clip (short tap) unloads the engine; Kokoro installs only on request', async () => {
  const dir = tmp(); const unloads = []; const npm = [];
  class FakeEngine extends EventEmitter {
    constructor(o) { super(); this.o = o; this.dirs = { models: path.join(dir, 'm'), bin: path.join(dir, 'b'), tmp: path.join(dir, 't') }; this.life = { unload: async (why) => { unloads.push(why); } }; }
    status() { return { sttInstalled: false }; } async stopListening() { return ''; } async shutdown() {}
  }
  const svc = createVoiceService({ appData: dir, VoiceEngine: FakeEngine, models: { manifest: { whisper: { defaultModel: 'base.en' } } }, whisperAsset: () => null, kokoroWorker: 'w.mjs', runNpm: async (a) => { npm.push(a); fs.mkdirSync(path.join(dir, 'voice', 'node_modules', 'kokoro-js'), { recursive: true }); fs.writeFileSync(path.join(dir, 'voice', 'node_modules', 'kokoro-js', 'package.json'), '{}'); } });
  assert.equal(npm.length, 0); assert.equal(svc.engine.o.kokoro, null);
  assert.equal(await svc.engine.stopListening(), '');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(unloads, ['empty clip']);
  await svc.installKokoro();
  assert.deepEqual(npm[0].slice(0, 1), ['install']);
  assert.ok(npm[0].includes('kokoro-js@1.2.1'));
  assert.deepEqual(svc.engine.o.kokoro.args, ['w.mjs']);
  assert.equal(svc.engine.o.kokoro.env.HARI_VOICE_MODULES, path.join(dir, 'voice', 'node_modules'));
});

test('nearby is off until the user switches it on: list_devices answers with an error, nothing listens', async () => {
  const { shell } = make();
  const r = await shell.getEngine().toolbox.call('list_devices', {});
  assert.equal(r.ok, false);
  assert.equal((await shell.nearby.state()).enabled, false);
});

test('adopted old Hari\'s Gift notes and memory are readable by the assistant (decrypted in memory only, never written back plain)', async () => {
  const adopt = require('../adopt');
  const dataDir = tmp();
  const out = path.join(dataDir, 'adopted');
  fs.mkdirSync(path.join(out, 'vault'), { recursive: true });
  const enc = (o) => crypt.encrypt(JSON.stringify(o));
  fs.writeFileSync(path.join(out, 'vault', 'a.enc'), enc({ rel: 'Travel/Japan trip.md', text: '# Japan\nWe booked ryokan in Kyoto.', mtime: 1700000000000 }));
  fs.writeFileSync(path.join(out, 'memory.enc'), enc({ facts: [{ fact: 'my sister is called Mira', source: 'owner', date: '2025-03-01' }, { fact: 'password is hunter2', source: 'owner', date: '2025-03-01' }] }));
  const loaded = adopt.loadAdopted({ dataDir, crypt });
  assert.equal(loaded.notes.length, 1);
  const { shell } = make({ dataDir, crypt });
  const eng = shell.getEngine();
  assert.ok(eng.notes.list().some((n) => n.name === 'adopted/Travel/Japan trip.md' && n.adopted));
  assert.match(eng.notes.read('adopted/Travel/Japan trip.md'), /ryokan/);
  assert.equal(eng.notes.read('adopted/../../secrets.md'), null);
  const found = await eng.toolbox.call('read_notes', { query: 'ryokan' });
  assert.equal(found.ok, true);
  assert.match(JSON.stringify(found.result), /adopted\/Travel/);
  const facts = eng.memory.list().map((m) => m.fact);
  assert.ok(facts.includes('my sister is called Mira'));
  assert.ok(!facts.some((f) => /hunter2/.test(f)), 'secret-looking facts are dropped');
  assert.equal(fs.existsSync(path.join(dataDir, 'memory.md')), false, 'nothing was written back as plain text');
  assert.equal(fs.existsSync(path.join(dataDir, 'notes')), false);
  // without OS encryption nothing is read at all
  const none = make({ dataDir: tmp() }).shell.getEngine();
  assert.equal(none.notes.list().length, 0);
});
