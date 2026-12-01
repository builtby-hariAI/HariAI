// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createOrbMachine } = require('../src/orb-machine');
const { registerVoiceIpc } = require('../src/voice-ipc');

function mk() {
  const fx = [];
  const m = createOrbMachine({ holdMs: 300, onEffect: (e) => fx.push(e.type) });
  return { m, fx };
}

test('starts idle and never starts by itself', () => {
  const { m, fx } = mk();
  assert.equal(m.state, 'idle'); assert.deepEqual(fx, []);
  assert.equal(m.replyStarted(), false); // no spoken reply without a question
  assert.equal(m.state, 'idle');
});

test('hold to talk: long hold stops on release', () => {
  const { m, fx } = mk();
  m.press(0); assert.equal(m.state, 'listening');
  m.release(1000); assert.equal(m.state, 'thinking');
  assert.deepEqual(fx, ['start', 'stop']);
});

test('tap-tap: quick release keeps listening, second tap stops', () => {
  const { m, fx } = mk();
  m.press(0); m.release(100);
  assert.equal(m.state, 'listening'); assert.equal(m.snapshot().mode, 'tap');
  m.press(2000); m.release(2050);
  assert.equal(m.state, 'thinking');
  assert.deepEqual(fx, ['start', 'stop']);
});

test('Esc cancels while listening, thinking and speaking', () => {
  let { m, fx } = mk();
  m.press(0); m.escape(); assert.equal(m.state, 'idle'); assert.deepEqual(fx, ['start', 'cancel']);
  ({ m, fx } = mk());
  m.press(0); m.release(900); m.escape(); assert.equal(m.state, 'idle'); assert.equal(fx.at(-1), 'cancel');
  ({ m, fx } = mk());
  m.press(0); m.release(900); m.transcribed('hi'); assert.equal(m.replyStarted(), true);
  m.escape(); assert.equal(m.state, 'idle'); assert.equal(fx.at(-1), 'stopSpeech'); assert.equal(m.armed, false);
});

test('spoken reply only after the user spoke; one reply per question', () => {
  const { m, fx } = mk();
  m.press(0); m.release(900);
  m.transcribed('what time is it');
  assert.equal(m.armed, true);
  assert.equal(m.replyStarted(), true); assert.equal(m.state, 'speaking');
  m.replyDone(); assert.equal(m.state, 'idle'); assert.equal(fx.at(-1), 'finishReply');
  assert.equal(m.replyStarted(), false); // typed chat later stays silent
});

test('empty transcript goes back to idle and does not arm', () => {
  const { m } = mk();
  m.press(0); m.release(900); m.transcribed('  ');
  assert.equal(m.state, 'idle'); assert.equal(m.armed, false); assert.equal(m.replyStarted(), false);
});

test('pressing during speech barges in and starts listening', () => {
  const { m, fx } = mk();
  m.press(0); m.release(900); m.transcribed('hi'); m.replyStarted();
  m.release(); m.press(5000);
  assert.equal(m.state, 'listening'); assert.ok(fx.includes('stopSpeech')); assert.equal(m.armed, false);
});

test('Game Mode cancels everything, refuses input, and unlocking does not start anything', () => {
  const { m, fx } = mk();
  m.press(0); m.setGameMode(true);
  assert.equal(m.state, 'idle'); assert.equal(m.locked, true);
  assert.deepEqual(fx.slice(-2), ['cancel', 'stopSpeech']);
  const n = fx.length; m.press(10); assert.equal(m.state, 'idle'); assert.equal(fx.length, n);
  m.setGameMode(false); assert.equal(m.state, 'idle'); assert.equal(fx.length, n);
});

test('failure returns to idle with an error code, next press clears it', () => {
  const { m } = mk();
  m.press(0); m.failed('STT_NOT_INSTALLED');
  assert.equal(m.state, 'idle'); assert.equal(m.snapshot().error, 'STT_NOT_INSTALLED');
  m.press(1); assert.equal(m.snapshot().error, null);
});

test('press is ignored while thinking', () => {
  const { m, fx } = mk();
  m.press(0); m.release(900); m.release(); m.press(950);
  assert.equal(m.state, 'thinking'); assert.deepEqual(fx, ['start', 'stop']);
});

test('voice-ipc wires channels, converts errors, forwards level and Game Mode', async () => {
  const handlers = {}, listeners = {}, sent = [];
  const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { listeners[c] = f; }, removeHandler() {}, removeListener() {} };
  const voice = Object.assign(new EventEmitter(), {
    pushed: [], gm: [],
    async startListening() { throw Object.assign(new Error('paused'), { code: 'GAME_MODE' }); },
    pushAudio(b) { this.pushed.push(b); },
    async speak(text, o) { return { wav: Buffer.from([1, 2, 3]), engine: 'os', text, o }; },
    setGameMode(on) { this.gm.push(on); },
  });
  const gameMode = new EventEmitter();
  registerVoiceIpc({ ipcMain, voice, send: (c, p) => sent.push([c, p]), gameMode });
  assert.deepEqual(await handlers['voice:start'](), { ok: false, code: 'GAME_MODE', message: 'paused' });
  listeners['voice:audio']({}, new Uint8Array([9, 9])); assert.equal(voice.pushed[0].length, 2);
  const r = await handlers['voice:speak']({}, 'hello', { userInitiated: true });
  assert.equal(r.ok, true); assert.equal(r.value.engine, 'os'); assert.deepEqual([...r.value.wav], [1, 2, 3]);
  voice.emit('level', 0.5); assert.deepEqual(sent.at(-1), ['voice:level', 0.5]);
  gameMode.emit('change', true); assert.deepEqual(voice.gm, [true]); assert.deepEqual(sent.at(-1), ['voice:gamemode', true]);
});
