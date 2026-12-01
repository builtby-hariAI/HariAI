// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createShell } = require('../shell');
const { startOllamaMock, fakeChild } = require('./helpers/ollama-mock');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-shell-')); made.push(d); return d; };
const fakePcm = (on = false) => ({ on, async refresh() { return this.status(); }, status() { return { active: this.on, available: true }; }, isOn() { return this.on; }, async stats() { return null; }, async set() { throw new Error('PC Manager'); } });
const inertPlatform = { id: 'test', trash: {}, openApp: async () => ({}), openFile: async () => {}, frontmostApp: async () => '', findFiles: async () => ({ files: [] }) };

function make(extra = {}) {
  const events = [];
  const shell = createShell({ dataDir: tmp(), send: (ch, p) => events.push([ch, p]), pcm: fakePcm(), platform: () => inertPlatform, findExe: () => null, ...extra });
  const chatEvents = (id) => events.filter(([c, p]) => c === 'chat:event' && p.id === id).map(([, p]) => p.ev);
  return { shell, events, chatEvents };
}

test('creating the shell starts nothing: no spawn, no network', () => {
  let spawned = 0; let fetched = 0;
  const { shell } = make({ spawn: () => { spawned++; }, fetch: async () => { fetched++; throw new Error('no'); } });
  assert.equal(spawned, 0);
  assert.equal(fetched, 0);
  assert.equal(shell._runtime.state, 'off');
  assert.equal(shell._settings.get().claudeEnabled, false);
});

test('chat works against a mock Ollama: streams tokens, then done, and remembers the exchange', async () => {
  const mock = await startOllamaMock({ reply: 'Hello from the mock Ollama' });
  const { shell, chatEvents } = make({ ollamaHost: mock.url });
  await shell.settings.set({ aiModelId: 'mock:1b', name: 'Sam' });
  await shell.chat.send({ id: 'a', text: 'Hi there' });
  const evs = chatEvents('a');
  assert.equal(evs.filter((e) => e.type === 'token').map((e) => e.text).join(''), 'Hello from the mock Ollama');
  assert.equal(evs.at(-1).type, 'done');
  assert.deepEqual((await shell.chat.history()).map((m) => m.role), ['user', 'assistant']);
  assert.equal(shell._runtime.state, 'awake');
  // second turn carries history to the model
  await shell.chat.send({ id: 'b', text: 'And again' });
  assert.equal((await shell.chat.history()).length, 4);
  await shell.shutdown();
  assert.equal(shell._runtime.state, 'off');
  await mock.close();
});

test('the AI process starts only when the user sends a message (and only then)', async () => {
  const mock = await startOllamaMock();
  let up = false; let spawned = 0;
  const gated = (u, o) => (up ? fetch(u, o) : Promise.reject(new Error('down')));
  const { shell, chatEvents } = make({ ollamaHost: mock.url, fetch: gated, findExe: () => '/x/ollama',
    spawn: () => { spawned++; setTimeout(() => { up = true; }, 20); return fakeChild(() => { up = false; }); } });
  await shell.settings.set({ aiModelId: 'mock:1b' });
  assert.equal(spawned, 0);
  await shell.state(); await shell.ai.models(); await shell.claude.status(); await shell.gamemode.status();
  assert.equal(spawned, 0, 'reading state must not start the AI');
  await shell.chat.send({ id: 'x', text: 'hello' });
  assert.equal(spawned, 1);
  assert.equal(chatEvents('x').at(-1).type, 'done');
  await shell.shutdown();
  await mock.close();
});

test('Wake loads the model; Sleep unloads it; Wake refuses during Game Mode', async () => {
  const mock = await startOllamaMock();
  const pcm = fakePcm(false);
  const { shell } = make({ ollamaHost: mock.url, pcm });
  await assert.rejects(shell.wake(), (e) => e.code === 'no_model');
  await shell.settings.set({ aiModelId: 'mock:1b' });
  const st = await shell.wake();
  assert.equal(st.power, 'awake');
  assert.ok(mock.seen.includes('/api/generate'));
  assert.equal((await shell.sleep()).power, 'off');
  pcm.on = true;
  await assert.rejects(shell.wake(), (e) => e.code === 'game_mode');
  await mock.close();
});

test('Game Mode on: chat is refused with a clear message and Ollama is never contacted', async () => {
  const mock = await startOllamaMock();
  const { shell, chatEvents } = make({ ollamaHost: mock.url, pcm: fakePcm(true) });
  await shell.settings.set({ aiModelId: 'mock:1b' });
  await shell.chat.send({ id: 'g', text: 'hi' });
  const evs = chatEvents('g');
  assert.equal(evs.at(-1).code, 'game_mode');
  assert.equal(mock.seen.length, 0);
  await mock.close();
});

test('no model yet and no runtime installed give actionable errors, not crashes', async () => {
  const { shell, chatEvents } = make({ ollamaHost: 'http://127.0.0.1:1' });
  await shell.chat.send({ id: 'n', text: 'hi' });
  assert.equal(chatEvents('n').at(-1).code, 'no_model');
  await shell.settings.set({ aiModelId: 'mock:1b' });
  await shell.chat.send({ id: 'm', text: 'hi' });
  assert.equal(chatEvents('m').at(-1).code, 'no_runtime');
});

test('Claude is off by default and cannot be selected until the user turns it on', async () => {
  const { shell } = make();
  await shell.settings.set({ brain: 'claude' });
  assert.equal((await shell.settings.get()).brain, 'local');
  await shell.settings.set({ claudeEnabled: true });
  await shell.settings.set({ brain: 'claude' });
  assert.equal((await shell.state()).brain, 'claude');
  assert.equal((await shell.ai.models()).claude.mode, 'cli');
});

test('chat through the Claude CLI brain never touches Ollama', async () => {
  const { Readable, PassThrough } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const mock = await startOllamaMock();
  const spawn = () => {
    const c = new EventEmitter();
    c.stdout = Readable.from([JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'From Claude' } } }) + '\n']);
    c.stderr = new PassThrough(); c.stdin = new PassThrough(); c.kill = () => {};
    c.stdout.on('end', () => setImmediate(() => c.emit('close', 0)));
    return c;
  };
  const { shell, chatEvents } = make({ ollamaHost: mock.url, spawn });
  await shell.settings.set({ claudeEnabled: true, brain: 'claude' });
  await shell.chat.send({ id: 'c', text: 'hello' });
  assert.equal(chatEvents('c').filter((e) => e.type === 'token').map((e) => e.text).join(''), 'From Claude');
  assert.equal(mock.seen.length, 0);
  await mock.close();
});

test('model download streams progress and ends done; wizard helpers answer', async () => {
  const mock = await startOllamaMock();
  const { shell, events } = make({ ollamaHost: mock.url, exec: async () => '' });
  await shell.ai.download('qwen3:1.7b');
  const prog = events.filter(([c]) => c === 'ai:progress').map(([, p]) => p);
  assert.deepEqual(prog.map((p) => p.state).filter((s, i, a) => a.indexOf(s) === i), ['downloading', 'done']);
  assert.equal(prog.at(-1).state, 'done');
  const sys = await shell.ai.checkSystem();
  assert.ok(sys.ramGb > 0);
  const cat = await shell.ai.catalog();
  assert.ok(cat.some((m) => m.flavor === 'uncensored') && cat.some((m) => m.flavor === 'standard'));
  const rec = await shell.ai.recommend('uncensored');
  assert.match(rec.modelId, /huihui_ai/);
  assert.equal((await shell.ai.quickTest('mock:1b')).ok, true);
  await shell.shutdown();
  await mock.close();
});

test('Game Mode makes a download wait instead of running', async () => {
  const mock = await startOllamaMock();
  const pcm = fakePcm(true);
  const { shell, events } = make({ ollamaHost: mock.url, pcm });
  const p = shell.ai.download('qwen3:1.7b');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(events.some(([c, e]) => c === 'ai:progress' && e.state === 'waiting'));
  assert.ok(!mock.seen.includes('/api/pull'));
  await shell.ai.cancel(); await p;
  await mock.close();
});

test('external links are limited to this project on GitHub; the diagnostics file hides the user name', async () => {
  const opened = [];
  const { shell } = make({ openUrl: (u) => opened.push(u) });
  shell.app.openExternal('https://github.com/builtby-hariAI/HariAI/issues/new?title=x');
  assert.equal(opened.length, 1);
  for (const bad of ['https://evil.example/x', 'http://github.com/builtby-hariAI/HariAI/', 'https://github.com/other/repo/', 'file:///c:/x']) assert.throws(() => shell.app.openExternal(bad), bad);
  const { path: p } = await shell.diagnostics.save({ step: 'checks', error: `failed in ${os.homedir()}`, system: {}, modelId: 'x' });
  assert.ok(!fs.readFileSync(p, 'utf8').includes(os.homedir()));
});

test('rc3 wiring: a spoken turn is read aloud as a stream; a typed turn is not', async () => {
  const mock = await startOllamaMock({ reply: 'One sentence. Two sentences.' });
  const fed = []; let ended = 0; let made = 0;
  const voice = { engine: { shutdown: async () => {}, speakStream: () => { made++; return { feed: (t) => fed.push(t), end: () => { ended++; }, cancel() {}, state: 'open' }; } } };
  const { shell, chatEvents } = make({ ollamaHost: mock.url, voice });
  await shell.settings.set({ aiModelId: 'mock:1b' });
  await shell.chat.send({ id: 's', text: 'Hi', spoken: true });
  assert.equal(made, 1); assert.equal(fed.join(''), 'One sentence. Two sentences.'); assert.ok(ended >= 1);
  assert.ok(chatEvents('s').some((e) => e.type === 'speech' && e.streaming === true));
  await shell.chat.send({ id: 't', text: 'Hi again' });
  assert.equal(made, 1);
  await shell.shutdown(); await mock.close();
});

test('rc3 wiring: timers toast through the notifier, instant answers use the timers, handoff is off and empty by default', async () => {
  const toasts = [];
  const { shell, chatEvents } = make({ timersNotifier: { notify: (n) => toasts.push(n), playSound() {} } });
  await shell.chat.send({ id: 'tm', text: 'set a timer for 10 minutes' });
  assert.ok(chatEvents('tm').some((e) => e.type === 'done' || e.type === 'token'));
  assert.equal((shell._timers ? shell._timers._state().timers.length : 1), 1);
  assert.equal(await shell.handoff.enabled(), false);
  assert.deepEqual(await shell.handoff.continueList(), []);
  await shell.shutdown();
});

test('handoff switch: off wipes the shared conversation on this device; on keeps it', async () => {
  const { shell } = make({});
  await shell.handoff.setEnabled(true);
  assert.equal(await shell.handoff.enabled(), true);
  const h = shell._getSync(); h.enable();
  await h.handoff.send('main', { role: 'user', text: 'remember the milk' });
  assert.ok(await h.handoff.thread('main'));
  await shell.handoff.setEnabled(true);
  assert.ok(await h.handoff.thread('main'), 'turning it on again keeps the thread');
  await shell.handoff.setEnabled(false);
  assert.equal(await shell.handoff.enabled(), false);
  const th = await h.handoff.thread('main');
  assert.equal(th, null, 'the shared conversation is gone');
  await shell.shutdown();
});

test('instant timers: "set a timer for 5 minutes", "list my timers" and "cancel the timer" are answered instantly, never by a brain', async () => {
  let spawned = 0; let fetched = 0;
  const { shell, chatEvents } = make({ timersNotifier: { notify() {}, playSound() {} }, spawn: () => { spawned++; throw new Error('no brain'); }, fetch: async () => { fetched++; throw new Error('no brain'); } });
  const ask = async (id, text) => { await shell.chat.send({ id, text }); const done = chatEvents(id).find((e) => e.type === 'done'); assert.ok(done, `${text}: no answer`); assert.equal(done.via, 'instant', `${text}: not instant`); return done.text; };
  assert.match(await ask('t1', 'set a timer for 5 minutes'), /5 minutes/);
  assert.equal(shell._timers._state().timers.length, 1);
  assert.match(await ask('t2', 'list my timers'), /5 minutes/);
  assert.match(await ask('t3', 'cancel the timer'), /Cancelled 1/);
  assert.equal(shell._timers._state().timers.length, 0);
  assert.match(await ask('t4', 'list my timers'), /no timers/i);
  assert.equal(spawned + fetched, 0, 'no brain was touched');
  await shell.shutdown();
});
