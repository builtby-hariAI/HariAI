// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { KokoroClient, osSpeak, osSpeechCommand } = require('../src/tts');

const worker = path.join(__dirname, 'fixtures', 'fake-kokoro.js');

test('kokoro worker speaks with the chosen voice and stops cleanly', async () => {
  const k = new KokoroClient({ args: [worker] });
  await k.start();
  const wav = await k.speak('hello', { voice: 'bf_emma' });
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.match(wav.toString('latin1'), /voice=bf_emma/);
  k.stop();
  await assert.rejects(k.speak('x'), { code: 'TTS_FAILED' });
});

test('worker that never gets ready rejects start', async () => {
  const k = new KokoroClient({ args: [worker], env: { FAKE_MODE: 'noready' } });
  await assert.rejects(k.start());
});

test('worker error surfaces as TTS_FAILED', async () => {
  const k = new KokoroClient({ args: [worker], env: { FAKE_MODE: 'fail' } });
  await k.start();
  await assert.rejects(k.speak('x'), { code: 'TTS_FAILED' });
  k.stop();
});

test('OS speech commands keep text out of the shell string', () => {
  const text = 'it is "quoted" $(x)';
  const w = osSpeechCommand('win32', text, 'C:\\o.wav');
  assert.equal(w.env.HARI_TEXT, text);
  assert.ok(!w.args.join(' ').includes('quoted'));
  const m = osSpeechCommand('darwin', 'hi', '/tmp/o.wav');
  assert.equal(m.command, 'say');
  assert.deepEqual(m.args.slice(-2), ['--', 'hi']);
  assert.equal(osSpeechCommand('linux', 'x', 'y'), null);
});

test('osSpeak runs the command and returns the file bytes', async () => {
  const wav = await osSpeak('hi there', { command: (t, out) => ({ command: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-say.js'), t, out], env: {} }) });
  assert.equal(wav.toString(), 'RIFFfake:hi there');
});
