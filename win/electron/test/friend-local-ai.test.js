// Built by Hari - MIT License
'use strict';
// The friend build with LOCAL AI (Ollama) only: where Ollama is found, the models a friend already has, a sensible pick for the PC,
// friendly errors instead of hangs, idle unloading, Game Mode, voice in the wizard, and no Claude anywhere. Everything runs against
// the mock Ollama (helpers/ollama-mock.js) or fake folders; the real Ollama is never started or called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createShell } = require('../shell');
const { OllamaRuntime, findOllama } = require('../runtime');
const { brainOrder } = require('../setupprofile');
const { OllamaBrain, normalizeOllamaHost, resolveOllamaHost, friendlyOllamaError } = require('../../ai/core/src/ollama');
const { listModelsOnDisk, suggestInstalled, isChatModel, fits } = require('../../ai/models/src/installed');
const setup = require('../../vendor/hari-app-kit/packages/setup/src');
const { startOllamaMock, fakeChild } = require('./helpers/ollama-mock');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = (p = 'hariai-friend-') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); made.push(d); return d; };
const inertPlatform = { id: 'test', trash: {}, openApp: async () => ({}), openFile: async () => {}, frontmostApp: async () => '', findFiles: async () => ({ files: [] }) };
class FakePcm extends EventEmitter {
  constructor(on = false) { super(); this.on_ = on; }
  async refresh() { return this.status(); } status() { return { active: this.on_, since: null, available: true }; } isOn() { return this.on_; }
  async stats() { return null; } async set() {} watch() {} unwatch() {}
}
const noGpu = async () => '';   // hardware probe stub: no nvidia-smi, no WMI
function make(extra = {}) {
  const events = [];
  const dataDir = extra.dataDir || tmp();
  const shell = createShell({ dataDir, send: (ch, p) => events.push([ch, p]), pcm: new FakePcm(), platform: () => inertPlatform, findExe: () => null, exec: noGpu, env: {}, ...extra });
  const chatEvents = (id) => events.filter(([c, p]) => c === 'chat:event' && p.id === id).map(([, p]) => p.ev);
  return { shell, events, chatEvents, dataDir };
}
/** A fake Ollama model folder: manifests/<registry>/<ns>/<name>/<tag> with one layer of the given size. */
function modelsFolder(models) {
  const dir = tmp('hariai-models-');
  for (const [id, size] of Object.entries(models)) {
    const [left, tag] = id.split(':');
    const parts = left.split('/');
    const ns = parts.length > 1 ? parts[0] : 'library';
    const f = path.join(dir, 'manifests', 'registry.ollama.ai', ns, parts[parts.length - 1]);
    fs.mkdirSync(f, { recursive: true });
    fs.writeFileSync(path.join(f, tag), JSON.stringify({ schemaVersion: 2, layers: [{ mediaType: 'application/vnd.ollama.image.model', size }] }));
  }
  return dir;
}

// ---- where Ollama is ---------------------------------------------------------------------------------------------------

test('host: OLLAMA_HOST is honoured (as Ollama and PC Manager read it), "listen everywhere" becomes this PC, remote addresses are refused', () => {
  assert.equal(normalizeOllamaHost('0.0.0.0:11500'), 'http://127.0.0.1:11500');
  assert.equal(normalizeOllamaHost('127.0.0.1'), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaHost('http://localhost:12000/'), 'http://localhost:12000');
  assert.equal(normalizeOllamaHost('192.168.1.20:11434'), null, 'HariAI stays local only');
  assert.equal(normalizeOllamaHost('https://127.0.0.1:11434'), null);
  assert.equal(normalizeOllamaHost(''), null);
  assert.equal(resolveOllamaHost({}), 'http://127.0.0.1:11434');
  assert.equal(resolveOllamaHost({ OLLAMA_HOST: '0.0.0.0:11555' }), 'http://127.0.0.1:11555');
  assert.equal(resolveOllamaHost({ OLLAMA_HOST: '10.0.0.5:11434' }), 'http://127.0.0.1:11434', 'a LAN Ollama falls back to this PC');
  assert.equal(resolveOllamaHost({ OLLAMA_HOST: '0.0.0.0:11555', HARIAI_OLLAMA_HOST: '127.0.0.1:11600' }), 'http://127.0.0.1:11600');
});

test('host: the shell talks to the Ollama named by OLLAMA_HOST when no address is passed in', async () => {
  const mock = await startOllamaMock({ reply: 'Hi from the port in OLLAMA_HOST' });
  const { shell, chatEvents } = make({ env: { OLLAMA_HOST: mock.url.replace('http://', '') } });
  await shell.settings.set({ aiModelId: 'mock:1b' });
  await shell.chat.send({ id: 'h', text: 'hello' });
  assert.equal(chatEvents('h').at(-1).type, 'done');
  assert.ok(mock.seen.includes('/api/chat'));
  assert.equal(shell._runtime.origin, mock.url);
  await shell.shutdown(); await mock.close();
});

test('findOllama also finds the portable Ollama the old Hari\'s Gift setup installed', () => {
  const want = path.join('C:\\Users\\f', 'Developer', 'AI', 'Ollama', 'Program', 'ollama.exe');
  assert.equal(findOllama({ env: { USERPROFILE: 'C:\\Users\\f', PATH: '' }, platform: 'win32', exists: (f) => f === want }), want);
});

// ---- the models a friend already has ------------------------------------------------------------------------------------

test('models on disk: read from Ollama\'s folder while it sleeps, named as Ollama names them; embedding models are not chat models', () => {
  const dir = modelsFolder({ 'huihui_ai/qwen3-abliterated:4b': 2.5e9, 'qwen3:8b': 5.2e9, 'nomic-embed-text:latest': 2.7e8 });
  const list = listModelsOnDisk(dir);
  assert.deepEqual(list.map((m) => m.id), ['huihui_ai/qwen3-abliterated:4b', 'nomic-embed-text:latest', 'qwen3:8b']);
  assert.equal(list.find((m) => m.id === 'qwen3:8b').sizeBytes, 5.2e9);
  assert.equal(isChatModel('nomic-embed-text:latest'), false);
  assert.equal(isChatModel('qwen3:8b'), true);
  for (const id of ['embeddinggemma:latest', 'qwen3-embedding:0.6b', 'mxbai-embed-large:latest', 'bge-m3:latest', 'all-minilm:l6-v2']) assert.equal(isChatModel(id), false, id);
  for (const id of ['huihui_ai/qwen3.5-abliterated:2b', 'huihui_ai/qwen3-vl-abliterated:4b', 'gemma3:4b', 'llama3.2:3b']) assert.equal(isChatModel(id), true, id);
  assert.deepEqual(listModelsOnDisk(path.join(dir, 'nope')), []);
  assert.deepEqual(listModelsOnDisk(''), []);
});

test('pick: the recommended model when the friend has it, else the biggest one that fits (never one too big), else nothing', () => {
  const laptop = { ramGb: 8, vramGb: 0, gpuVendor: 'none' };      // CPU only: budget 4 GB
  const gamer = { ramGb: 32, vramGb: 12, gpuVendor: 'nvidia' };   // 12 GB GPU
  const owned = (ids) => ids.map((id) => ({ id, sizeBytes: 0 }));
  assert.equal(suggestInstalled(owned(['qwen3:4b', 'qwen3:8b']), gamer, { recommended: 'qwen3:4b' }), 'qwen3:4b');
  assert.equal(suggestInstalled(owned(['huihui_ai/qwen3-abliterated:8b', 'huihui_ai/qwen3-abliterated:1.7b']), gamer, { recommended: 'qwen3:4b' }), 'huihui_ai/qwen3-abliterated:1.7b', 'not bigger than the recommended tier when a smaller one is there');
  assert.equal(suggestInstalled(owned(['huihui_ai/qwen3-abliterated:8b']), gamer, { recommended: 'qwen3:4b' }), 'huihui_ai/qwen3-abliterated:8b', 'bigger but fits: still no download');
  assert.equal(suggestInstalled(owned(['qwen3:32b']), laptop, { recommended: 'qwen3:1.7b' }), null, '32B on an 8 GB laptop is never suggested');
  assert.equal(fits(laptop, 'qwen3:32b', 0), false);
  assert.equal(fits(laptop, 'qwen3:1.7b', 0), true);
  assert.equal(fits(laptop, 'someone/custom:7b', 0), null, 'unknown size: unknown');
  assert.equal(suggestInstalled(owned(['nomic-embed-text:latest']), gamer, { recommended: 'qwen3:4b' }), null);
});

test('wizard check: Ollama asleep -> models come from disk and nothing is started; Ollama running -> from Ollama itself', async () => {
  const dir = modelsFolder({ 'huihui_ai/qwen3-abliterated:4b': 2.5e9, 'nomic-embed-text:latest': 2.7e8 });
  let spawned = 0;
  const asleep = make({ env: { OLLAMA_MODELS: dir }, fetch: async () => { throw new Error('connect ECONNREFUSED'); }, findExe: () => 'C:\\x\\ollama.exe', spawn: () => { spawned++; return fakeChild(); } });
  const s1 = await asleep.shell.ai.checkSystem();
  assert.equal(s1.ollama.found, true); assert.equal(s1.ollama.running, false);
  assert.deepEqual(s1.ollama.models.map((m) => m.id), ['huihui_ai/qwen3-abliterated:4b'], 'the embedding model is left out');
  assert.equal(typeof s1.ollama.models[0].fits, 'boolean');
  assert.deepEqual((await asleep.shell.ai.installed()).map((m) => m.id), ['huihui_ai/qwen3-abliterated:4b', 'nomic-embed-text:latest']);
  assert.deepEqual((await asleep.shell.ai.models()).local.map((m) => m.id), ['huihui_ai/qwen3-abliterated:4b'], 'the chat picker can switch while Ollama sleeps');
  assert.equal(spawned, 0, 'looking never starts Ollama');

  const mock = await startOllamaMock({ models: ['qwen3:4b'] });
  const awake = make({ ollamaHost: mock.url, env: { OLLAMA_MODELS: dir } });
  const s2 = await awake.shell.ai.checkSystem();
  assert.equal(s2.ollama.running, true); assert.equal(s2.ollama.found, true, 'running counts as installed even if the exe is somewhere odd');
  assert.deepEqual(s2.ollama.models.map((m) => m.id), ['qwen3:4b']);
  assert.equal(s2.ollama.host, mock.url);
  await mock.close();
});

test('wizard check: no Ollama at all -> found false, and a download fails at once with no_runtime (no minute of retries)', async () => {
  const { shell, events } = make({ fetch: async () => { throw new Error('connect ECONNREFUSED'); } });
  const sys = await shell.ai.checkSystem();
  assert.equal(sys.ollama.found, false); assert.deepEqual(sys.ollama.models, []);
  const t0 = Date.now();
  await shell.ai.download('qwen3:1.7b');
  const last = events.filter(([c]) => c === 'ai:progress').map(([, p]) => p).at(-1);
  assert.equal(last.state, 'error'); assert.equal(last.code, 'no_runtime');
  assert.ok(Date.now() - t0 < 1500, 'not retried');
  assert.match(last.error, /not installed/);
});

test('"Get Ollama" may open ollama.com/download and nothing else on that site', async () => {
  const opened = [];
  const { shell } = make({ openUrl: (u) => opened.push(u) });
  shell.app.openExternal('https://ollama.com/download');
  assert.deepEqual(opened, ['https://ollama.com/download']);
  for (const bad of ['http://ollama.com/download', 'https://ollama.com/download?x=1', 'https://ollama.com.evil.example/download', 'https://ollama.com/library', 'https://evil.example/?ollama.com/download']) {
    assert.throws(() => shell.app.openExternal(bad), /not allowed/, bad);
  }
});

// ---- chat through the local brain ---------------------------------------------------------------------------------------

test('chat: a model that is not on the PC gives a plain message with the setup button code, not a raw 404', async () => {
  const mock = await startOllamaMock({ models: ['qwen3:4b'], strictModels: true });
  const { shell, chatEvents } = make({ ollamaHost: mock.url });
  await shell.settings.set({ aiModelId: 'gone:7b' });
  await shell.chat.send({ id: 'm', text: 'hello' });
  const err = chatEvents('m').at(-1);
  assert.equal(err.type, 'error'); assert.equal(err.code, 'model_missing');
  assert.match(err.message, /"gone:7b" is not on this PC/);
  assert.doesNotMatch(err.message, /404|\{/);
  await shell.shutdown(); await mock.close();
});

test('chat: a model too big for memory says so in plain words', async () => {
  const mock = await startOllamaMock({ chatStatus: 500, chatBody: JSON.stringify({ error: 'model requires more system memory (12.4 GiB) than is available (6.1 GiB)' }) });
  const { shell, chatEvents } = make({ ollamaHost: mock.url });
  await shell.settings.set({ aiModelId: 'mock:1b' });
  await shell.chat.send({ id: 'b', text: 'hello' });
  const err = chatEvents('b').at(-1);
  assert.equal(err.code, 'model_too_big'); assert.match(err.message, /too big for this PC's memory/);
  await shell.shutdown(); await mock.close();
});

test('chat: an error in the middle of the stream, and Ollama dropping the connection mid-reply, both end the turn cleanly', async () => {
  const midErr = await startOllamaMock({ reply: 'Half an answer here', streamError: 'llama runner process has terminated: exit status 2' });
  const a = make({ ollamaHost: midErr.url });
  await a.shell.settings.set({ aiModelId: 'mock:1b' });
  await a.shell.chat.send({ id: 'e', text: 'hello' });
  const ea = a.chatEvents('e');
  assert.equal(ea[ea.length - 1].type, 'error');
  assert.ok(ea.some((e) => e.type === 'token'), 'the words that did arrive were shown');
  assert.ok(['ollama_down', 'ollama'].includes(ea.at(-1).code));
  await a.shell.shutdown(); await midErr.close();

  const drop = await startOllamaMock({ reply: 'Half an answer here', dropMidChat: true });
  const b = make({ ollamaHost: drop.url });
  await b.shell.settings.set({ aiModelId: 'mock:1b' });
  await b.shell.chat.send({ id: 'd', text: 'hello' });
  const eb = b.chatEvents('d');
  assert.equal(eb.at(-1).type, 'error'); assert.equal(eb.at(-1).code, 'ollama_down');
  assert.match(eb.at(-1).message, /stopped answering/);
  await b.shell.shutdown(); await drop.close();
});

test('chat: connection refused gives "stopped answering"; Ollama not installed gives a friendly no_runtime', async () => {
  const brain = new OllamaBrain({ model: 'm', fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } });
  await assert.rejects((async () => { for await (const _ of brain.chat({ messages: [] })) void _; })(), (e) => e.code === 'ollama_down');
  const { shell, chatEvents } = make({ fetch: async () => { throw new Error('connect ECONNREFUSED'); } });
  await shell.settings.set({ aiModelId: 'qwen3:4b' });
  await shell.chat.send({ id: 'n', text: 'hello' });
  const err = chatEvents('n').at(-1);
  assert.equal(err.code, 'no_runtime'); assert.match(err.message, /not installed on this PC yet/);
  assert.doesNotMatch(err.message, /runtime\b/i);
});

test('brain: no reply at all ends with a timeout message instead of hanging; a slow first load inside the limit still answers', async () => {
  const hang = await startOllamaMock({ hangMs: 5000 });
  const slowBrain = new OllamaBrain({ host: hang.url, model: 'mock:1b', firstByteMs: 150 });
  const t0 = Date.now();
  await assert.rejects((async () => { for await (const _ of slowBrain.chat({ messages: [] })) void _; })(), (e) => e.code === 'timeout' && /took too long/.test(e.message));
  assert.ok(Date.now() - t0 < 2000);
  await hang.close();

  const slow = await startOllamaMock({ reply: 'Loaded and ready', delayMs: 400 });
  const brain = new OllamaBrain({ host: slow.url, model: 'mock:1b', firstByteMs: 3000, idleMs: 100 });
  let text = '';
  for await (const ev of brain.chat({ messages: [] })) if (ev.type === 'token') text += ev.text;
  assert.equal(text, 'Loaded and ready', 'the quiet-reply limit only starts after the first bytes, so the model load is not cut short');
  await slow.close();
});

test('brain: pressing Stop is still a plain stop, not a timeout or a "stopped answering" message', async () => {
  const hang = await startOllamaMock({ hangMs: 5000 });
  const brain = new OllamaBrain({ host: hang.url, model: 'mock:1b' });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 50);
  await assert.rejects((async () => { for await (const _ of brain.chat({ messages: [], signal: ac.signal })) void _; })(), (e) => e.name === 'AbortError');
  await hang.close();
  assert.equal(friendlyOllamaError(new Error('boom')).code, 'ollama');
});

test('first message: "Waking" stays up while the model loads; once warm the status is "thinking"', async () => {
  const mock = await startOllamaMock();
  const { shell, chatEvents } = make({ ollamaHost: mock.url });
  await shell.settings.set({ aiModelId: 'mock:1b' });
  await shell.chat.send({ id: 'w1', text: 'hello' });
  assert.deepEqual(chatEvents('w1').filter((e) => e.type === 'status').map((e) => e.status), ['waking']);
  await shell.chat.send({ id: 'w2', text: 'again' });
  assert.deepEqual([...new Set(chatEvents('w2').filter((e) => e.type === 'status').map((e) => e.status))], ['thinking']);
  await shell.shutdown(); await mock.close();
});

// ---- idle, keep-alive and Game Mode -------------------------------------------------------------------------------------

test('idle minutes are honoured from the start: the runtime timer and the keep_alive sent to Ollama both use them', async () => {
  const dataDir = tmp();
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ idleMinutes: 30, aiModelId: 'mock:1b' }));
  const mock = await startOllamaMock();
  const { shell } = make({ dataDir, ollamaHost: mock.url });
  assert.equal(shell._runtime.idleMs, 30 * 60000, 'not reset to 10 minutes by the model manager');
  await shell.chat.send({ id: 'k', text: 'hello' });
  assert.equal(mock.bodies.find((b) => b.messages && b.stream).keep_alive, '30m');
  await shell.settings.set({ idleMinutes: 5 });
  assert.equal(shell._runtime.idleMs, 5 * 60000);
  await shell.shutdown(); await mock.close();
});

test('Game Mode right after a restart unloads the model Ollama still holds from last time (and starts nothing)', async () => {
  const mock = await startOllamaMock();
  const pcm = new FakePcm();
  let spawned = 0;
  const { shell, events } = make({ ollamaHost: mock.url, pcm, spawn: () => { spawned++; return fakeChild(); } });
  await shell.settings.set({ aiModelId: 'mock:1b' });
  await shell.init();
  assert.equal(shell._runtime.state, 'off');
  pcm.emit('change', true);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(mock.bodies.some((b) => b.model === 'mock:1b' && b.keep_alive === 0), 'unload request sent');
  assert.ok(events.some(([c]) => c === 'ai:autoUnloaded'));
  assert.equal(spawned, 0);
  await shell.shutdown(); await mock.close();
});

test('runtime: sleep with no model and Ollama down sends nothing', async () => {
  const calls = [];
  const rt = new OllamaRuntime({ fetch: async (u) => { calls.push(u); throw new Error('down'); }, findExe: () => null });
  await rt.sleep({ model: 'x' });
  assert.ok(calls.every((u) => u.endsWith('/api/version')), 'only the quick probe');
  await rt.sleep();
  assert.equal(rt.state, 'off');
});

// ---- voice in the wizard ------------------------------------------------------------------------------------------------

test('wizard voice step: not set up is not a failure; set up says yes; nothing is recorded', async () => {
  const none = make();
  const r0 = await none.shell.ai.voiceTest();
  assert.equal(r0.ok, false); assert.match(r0.error, /not available/);
  const later = make({ voice: { status: () => ({ sttInstalled: false }), engine: { shutdown: async () => {} } } });
  const r1 = await later.shell.ai.voiceTest();
  assert.equal(r1.ok, false); assert.equal(r1.code, 'voice_missing'); assert.match(r1.error, /Settings > Voice/);
  const ready = make({ voice: { status: () => ({ sttInstalled: true, kokoroInstalled: false }), engine: { shutdown: async () => {} } } });
  assert.deepEqual(await ready.shell.ai.voiceTest(), { ok: true, natural: false });
});

// ---- no Claude on the friend's PC, and choices that stick ---------------------------------------------------------------

test('friend without Claude: local is the default, Claude cannot be picked, and chat never looks for the claude CLI', async () => {
  const mock = await startOllamaMock();
  let looked = 0;
  const { shell, chatEvents } = make({ ollamaHost: mock.url, findClaude: () => { looked++; return null; } });
  const s = await shell.settings.get();
  assert.equal(s.brain, 'local'); assert.equal(s.claudeEnabled, false);
  await shell.settings.set({ brain: 'claude', aiModelId: 'mock:1b' });
  assert.equal((await shell.settings.get()).brain, 'local', 'Claude is off, so local stays');
  await shell.chat.send({ id: 'c', text: 'hello' });
  assert.equal(chatEvents('c').at(-1).type, 'done');
  assert.equal(looked, 0);
  assert.deepEqual(brainOrder(setup.preset('friend', { deviceKind: 'pc' })), ['local']);
  assert.equal((await shell.claude.status()).cliFound, false);
  await shell.shutdown(); await mock.close();
});

test('the model and brain the friend picked survive a restart, and the friend flavour is kept across updates', async () => {
  const dataDir = tmp();
  const flavorFile = path.join(tmp(), 'build-flavor.json');
  fs.writeFileSync(flavorFile, JSON.stringify({ preset: 'friend' }));
  const a = make({ dataDir });
  await a.shell.settings.set({ aiModelId: 'huihui_ai/qwen3-abliterated:4b', aiFlavor: 'uncensored', idleMinutes: 30 });
  await a.shell.shutdown();
  const b = make({ dataDir });
  const s = await b.shell.settings.get();
  assert.equal(s.aiModelId, 'huihui_ai/qwen3-abliterated:4b'); assert.equal(s.aiFlavor, 'uncensored'); assert.equal(s.brain, 'local'); assert.equal(s.idleMinutes, 30);
  const { persistedFlavor } = require('../setupprofile');
  assert.equal(persistedFlavor(dataDir, flavorFile), 'friend');
  fs.writeFileSync(flavorFile, JSON.stringify({ preset: 'hari' }));   // an update shipped the other installer's flavour file
  assert.equal(persistedFlavor(dataDir, flavorFile), 'friend', 'the first flavour wins');
  assert.equal((await b.shell.app.info()).flavor, 'friend');
});

test('wizard wiring: "Get Ollama" opens the one allowed page, a no-Ollama download goes back to the check, voice never fails the wizard', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'ui', 'wizard.js'), 'utf8');
  assert.match(src, /const OLLAMA_PAGE = 'https:\/\/ollama\.com\/download';/);
  assert.match(src, /e\.code === 'no_runtime' \? go\(0\)/);
  assert.doesNotMatch(src, /fail\(4,/);
  assert.match(src, /wizard\.pick\.use/);
  const core = fs.readFileSync(path.join(__dirname, '..', '..', 'ui', 'core.js'), 'utf8');
  assert.match(core, /code: p\.code/, 'download errors keep their code for the wizard');
});
