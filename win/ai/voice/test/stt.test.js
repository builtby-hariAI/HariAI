// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WhisperRunner, cleanTranscript } = require('../src/stt');
const { sinePcm16 } = require('../src/wav');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-stt-'));
const model = path.join(tmp, 'm.bin');
fs.writeFileSync(model, 'x');
const mk = (env = {}, extra = {}) => {
  process.env.FAKE_MODE = env.FAKE_MODE || '';
  return new WhisperRunner({ binary: process.execPath, binaryArgs: [path.join(__dirname, 'fixtures', 'fake-whisper.js')], model, tmpDir: tmp, ...extra });
};

test('cleanTranscript strips timestamps and markers', () => {
  assert.equal(cleanTranscript('[00:00:00.000 --> 00:00:02.000]  hi   there [BLANK_AUDIO]\n'), 'hi there');
});

test('transcribes through the child process and removes the temp wav', async () => {
  const r = mk();
  assert.equal(await r.transcribe(sinePcm16(500)), 'Hello from the fake whisper.');
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.endsWith('.wav')), []);
});

test('non-zero exit gives STT_FAILED with stderr', async () => {
  const r = mk({ FAKE_MODE: 'fail' });
  await assert.rejects(r.transcribe(sinePcm16(300)), (e) => e.code === 'STT_FAILED' && /bad model/.test(e.message));
});

test('timeout kills the child', async () => {
  const r = mk({ FAKE_MODE: 'hang' }, { timeoutMs: 200 });
  await assert.rejects(r.transcribe(sinePcm16(300)), { code: 'TIMEOUT' });
});

test('abort signal cancels', async () => {
  const r = mk({ FAKE_MODE: 'hang' });
  const ac = new AbortController();
  const p = r.transcribe(sinePcm16(300), { signal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(p, { code: 'CANCELLED' });
});

test('missing binary rejects', async () => {
  const r = new WhisperRunner({ binary: path.join(tmp, 'nope'), model, tmpDir: tmp });
  await assert.rejects(r.transcribe(sinePcm16(300)));
});
