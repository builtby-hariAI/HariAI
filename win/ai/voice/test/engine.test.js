// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VoiceEngine } = require('../src');
const { sinePcm16 } = require('../src/wav');

const fx = (n) => path.join(__dirname, 'fixtures', n);
const sayCmd = (t, out) => ({ command: process.execPath, args: [fx('fake-say.js'), t, out], env: {} });

function make(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-eng-'));
  const model = path.join(dir, 'm.bin');
  fs.writeFileSync(model, 'x');
  const timers = [];
  process.env.FAKE_MODE = extra.whisperMode || '';
  const e = new VoiceEngine({
    dirs: { models: dir, bin: dir, tmp: path.join(dir, 'tmp') },
    whisperBinary: process.execPath, whisperBinaryArgs: [fx('fake-whisper.js')], whisperModelPath: model,
    kokoro: { args: [fx('fake-kokoro.js')] },
    setTimer: (fn) => { const t = { fn, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
    osSpeechCommand: sayCmd,
    ...extra,
  });
  return { e, idle: () => timers.filter((t) => !t.cleared).pop().fn() };
}
const talk = async (e) => { await e.startListening(); e.pushAudio(sinePcm16(600)); return e.stopListening(); };

test('nothing starts until first use; push to talk transcribes', async () => {
  const { e } = make();
  assert.equal(e.status().state, 'unloaded');
  const levels = [];
  e.on('level', (l) => levels.push(l));
  assert.equal(await talk(e), 'Hello from the fake whisper.');
  assert.equal(e.status().state, 'ready');
  assert.ok(levels.some((l) => l > 0));
  await e.shutdown();
});

test('spoken reply is refused until the user spoke, then allowed, then silent again', async () => {
  const { e } = make();
  await assert.rejects(e.speak('hi'), { code: 'NOT_ARMED' });
  await talk(e);
  const r = await e.speak('hi', { voice: 'af_bella' });
  assert.equal(r.engine, 'kokoro');
  assert.match(r.wav.toString('latin1'), /voice=af_bella/);
  e.finishReply();
  await assert.rejects(e.speak('typed chat'), { code: 'NOT_ARMED' });
  await e.shutdown();
});

test('voice test is allowed when user initiated; unknown voice rejected', async () => {
  const { e } = make();
  assert.equal((await e.speak('test', { userInitiated: true })).engine, 'kokoro');
  assert.throws(() => e.setVoice('nope'));
  e.setVoice('bm_george');
  assert.equal(e.status().voice, 'bm_george');
  await e.shutdown();
});

test('falls back to OS speech when Kokoro fails to start, fails to speak, or is absent', async () => {
  const a = make({ kokoro: { args: [fx('fake-kokoro.js')], env: { FAKE_MODE: 'noready' } } });
  const warns = [];
  a.e.on('warning', (x) => warns.push(x));
  assert.equal((await a.e.speak('hello', { userInitiated: true })).engine, 'os');
  assert.equal(warns.length, 1);
  assert.ok(a.e.status().kokoroError);
  const b = make({ kokoro: { args: [fx('fake-kokoro.js')], env: { FAKE_MODE: 'fail' } } });
  assert.equal((await b.e.speak('hello', { userInitiated: true })).engine, 'os');
  const c = make({ kokoro: null });
  assert.equal((await c.e.speak('hello', { userInitiated: true })).engine, 'os');
  const d = make({ kokoro: null, osFallback: false });
  await assert.rejects(d.e.speak('x', { userInitiated: true }), { code: 'NO_TTS' });
  for (const x of [a, b, c, d]) await x.e.shutdown();
});

test('idle timeout unloads children; next use reloads', async () => {
  const { e, idle } = make();
  await talk(e);
  assert.ok(e.kokoro);
  await idle();
  assert.equal(e.status().state, 'unloaded');
  assert.equal(e.kokoro, null);
  await e.speak('again', { userInitiated: true });
  assert.equal(e.status().state, 'ready');
  await e.shutdown();
});

test('Game Mode cancels recording, stops engines immediately, blocks use', async () => {
  const { e } = make();
  await e.startListening();
  e.pushAudio(sinePcm16(300));
  await e.setGameMode(true);
  assert.equal(e.status().listening, false);
  assert.equal(e.status().state, 'unloaded');
  assert.equal(e.kokoro, null);
  await assert.rejects(e.startListening(), { code: 'GAME_MODE' });
  await assert.rejects(e.speak('x', { userInitiated: true }), { code: 'GAME_MODE' });
  await e.setGameMode(false);
  assert.equal(e.status().state, 'unloaded');
});

test('Game Mode aborts an in-flight transcription', async () => {
  const { e } = make({ whisperMode: 'hang' });
  await e.startListening();
  e.pushAudio(sinePcm16(600));
  const p = e.stopListening();
  await new Promise((r) => setTimeout(r, 300));
  await e.setGameMode(true);
  await assert.rejects(p);
});

test('missing whisper install reports STT_NOT_INSTALLED', async () => {
  const { e } = make({ whisperModelPath: path.join(os.tmpdir(), 'definitely-missing-model.bin') });
  await assert.rejects(talk(e), { code: 'STT_NOT_INSTALLED' });
  await e.shutdown();
});
