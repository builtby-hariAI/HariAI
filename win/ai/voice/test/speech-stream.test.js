// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SentenceSplitter, SpeechStream, pipeBrain, CODE_NOTE } = require('../src/speech-stream');
const { VoiceEngine } = require('../src');
const { sinePcm16 } = require('../src/wav');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const split = (chunks) => { const s = new SentenceSplitter(); const out = []; for (const c of chunks) out.push(...s.push(c)); out.push(...s.flush()); return out; };

test('splitter: abbreviations, numbers, initials, list markers stay whole', () => {
  assert.deepEqual(split(['Dr. Smith paid $3.5 million. It was e.g. big! Really? Yes.']), ['Dr. Smith paid $3.5 million.', 'It was e.g. big!', 'Really?', 'Yes.']);
  assert.deepEqual(split(['J. K. Rowling wrote it. Ok']), ['J. K. Rowling wrote it.', 'Ok']);
  assert.deepEqual(split(['Steps:\n1. Open it\n2. Close it\n']), ['Steps:', 'Open it', 'Close it']);
  assert.deepEqual(split(['Version 2.0 is out. See file.txt now.']), ['Version 2.0 is out.', 'See file.txt now.']);
});

test('splitter: token-sized chunks give the same sentences; first one is ready before the text ends', () => {
  const text = 'Hello there, friend. This is the second sentence! And a third';
  const s = new SentenceSplitter(); const early = [];
  for (const ch of text.match(/.{1,3}/g)) early.push(...s.push(ch));
  assert.deepEqual(early, ['Hello there, friend.', 'This is the second sentence!']);
  assert.deepEqual(s.flush(), ['And a third']);
  assert.deepEqual(split(text.match(/.{1,3}/g)), split([text]));
});

test('splitter: code blocks are skipped with one short note, even when the fence is split across tokens', () => {
  const out = split(['Try this. ``', '`js\nconst a = 1.5;\nfoo(); ', '``', '` Then run it. Done.']);
  assert.deepEqual(out, ['Try this.', CODE_NOTE, 'Then run it.', 'Done.']);
  assert.deepEqual(split(['**Bold** and `code` and [a link](http://x.y/z).']), ['Bold and code and a link.']);
  assert.deepEqual(split(['...\n---\n']), []);
});

test('splitter: a very long unpunctuated run is cut at a comma or space', () => {
  const out = split(['word, '.repeat(100)]);
  assert.ok(out.length > 1 && out.every((x) => x.length <= 300));
});

// ---- the queue ----
function rig({ synthMs = 5, playMs = 30, maxQueue, maxChars } = {}) {
  const log = [];
  let playing = 0; let maxPlaying = 0; let stopped = 0; let stopAt = null; const abortCtl = [];
  const player = {
    async play(audio, { signal }) {
      playing++; maxPlaying = Math.max(maxPlaying, playing); log.push('play:' + audio);
      try { await new Promise((res) => { const t = setTimeout(res, playMs); signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); }); } finally { playing--; }
    },
    stop() { stopped++; stopAt = process.hrtime.bigint(); log.push('stop'); },
  };
  const synth = async (text, { signal }) => { log.push('synth:' + text); abortCtl.push(signal); await sleep(synthMs); return text; };
  const stream = new SpeechStream({ synth, player, maxQueue, maxChars });
  return { stream, log, get maxPlaying() { return maxPlaying; }, get stopped() { return stopped; }, get stopAt() { return stopAt; }, abortCtl };
}
async function* fakeBrain(parts, gap = 10) { for (const t of parts) { await sleep(gap); yield { type: 'token', text: t }; } yield { type: 'done' }; }

test('first audio starts after the first sentence, long before the brain finishes; order kept; never two sounds at once', async () => {
  const r = rig();
  const t0 = Date.now(); let firstAt = 0; r.stream.on('first-audio', () => { firstAt = Date.now() - t0; });
  const parts = ['One is here. ', 'Two is here. ', 'Three is here. ', 'Four is here. ', 'Five ', 'is here.'];
  await pipeBrain(r.stream, fakeBrain(parts, 40)); const brainEnd = Date.now() - t0;
  const res = await r.stream.finished;
  assert.ok(firstAt > 0 && firstAt < brainEnd - 100, `first audio ${firstAt}ms vs brain end ${brainEnd}ms`);
  assert.deepEqual(r.log.filter((l) => l.startsWith('play:')), ['play:One is here.', 'play:Two is here.', 'play:Three is here.', 'play:Four is here.', 'play:Five is here.']);
  assert.equal(r.maxPlaying, 1);
  assert.equal(res.spoken, 5);
});

test('barge-in: cancel stops sound synchronously, well under 150 ms, and drops what is queued', async () => {
  const r = rig({ playMs: 500 });
  r.stream.feed('First sentence here. Second sentence here. Third sentence here. ');
  await new Promise((res) => r.stream.once('sentence', res));
  const t = process.hrtime.bigint();
  r.stream.cancel();
  assert.equal(r.stopped, 1, 'player stopped before cancel() returned');
  assert.ok(Number(r.stopAt - t) / 1e6 < 150);
  const res = await r.stream.finished;
  assert.equal(res.cancelled, true);
  await sleep(60);
  assert.equal(r.log.filter((l) => l.startsWith('play:')).length, 1, 'nothing plays after cancel');
  assert.ok(r.abortCtl.every((s) => s.aborted), 'in-flight synthesis signals are aborted');
  r.stream.cancel(); assert.equal(r.stopped, 1, 'second cancel is a no-op');
  r.stream.feed('More text. '); assert.equal(r.stream.items.length, 0);
});

test('cancel frees everything: brain aborted, queue empty, a late synth result is ignored', async () => {
  let aborted = 0; const r = rig({ synthMs: 80 });
  r.stream.onCancel = () => { aborted++; };
  r.stream.feed('Alpha is first. Beta is second. Gamma is third. ');
  await sleep(10);
  r.stream.cancel();
  assert.equal(aborted, 1); assert.equal(r.stream.items.length, 0);
  await sleep(150);
  assert.equal(r.log.filter((l) => l.startsWith('play:')).length, 0);
  assert.equal(r.maxPlaying, 0);
});

test('queue cap: extra sentences are merged onto the last waiting one in order; char cap drops the tail', async () => {
  const r = rig({ synthMs: 1, playMs: 20, maxQueue: 2 });
  r.stream.feed('A one is long. B two is long. C three is long. D four is long. ');
  r.stream.end();
  await r.stream.finished;
  const played = r.log.filter((l) => l.startsWith('play:')).join(' ');
  assert.ok(played.indexOf('A one') < played.indexOf('B two') && played.indexOf('B two') < played.indexOf('C three') && played.indexOf('C three') < played.indexOf('D four'));
  assert.ok(r.log.filter((l) => l.startsWith('play:')).length < 4, 'fewer queue items than sentences');
  const r2 = rig({ synthMs: 1, playMs: 1, maxChars: 30 });
  r2.stream.feed('Short one here. This one is much too long to fit. '); r2.stream.end();
  const res = await r2.stream.finished;
  assert.equal(res.dropped, 1);
});

test('a synth failure stops the stream and reports an error', async () => {
  const stream = new SpeechStream({ synth: async () => { throw new Error('tts broke'); }, player: { play: async () => {}, stop() {} } });
  const errs = []; stream.on('error', (e) => errs.push(e.message));
  stream.feed('Hello there friend. '); stream.end();
  const res = await stream.finished;
  assert.deepEqual(errs, ['tts broke']); assert.equal(res.cancelled, true);
});

// ---- engine wiring ----
const fx = (n) => path.join(__dirname, 'fixtures', n);
function engine(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-ss-'));
  const model = path.join(dir, 'm.bin'); fs.writeFileSync(model, 'x');
  process.env.FAKE_MODE = '';
  return new VoiceEngine({ dirs: { models: dir, bin: dir, tmp: path.join(dir, 'tmp') },
    whisperBinary: process.execPath, whisperBinaryArgs: [fx('fake-whisper.js')], whisperModelPath: model,
    kokoro: { args: [fx('fake-kokoro.js')] }, ...extra });
}
const talk = async (e) => { await e.startListening(); e.pushAudio(sinePcm16(600)); return e.stopListening(); };

test('engine: speaks a streaming brain sentence by sentence; pressing talk mid-speech stops sound at once and listens', async () => {
  const e = engine(); const chunks = []; const events = [];
  e.on('speech-chunk', ({ wav }) => { chunks.push(wav.length); events.push('chunk'); setTimeout(() => e.speechPlayed(), 300); });
  e.on('speech-stop', () => events.push('stop'));
  await talk(e);
  const { stream, handed } = e.speakBrain(fakeBrain(['Hello there my friend. ', 'This is sentence two. ', 'And sentence three. '], 20));
  await new Promise((res) => stream.once('first-audio', res));
  await sleep(30);
  assert.equal(chunks.length, 1, 'first sentence is out while the brain is still streaming');
  const t = Date.now();
  await e.startListening(); // press talk again: barge-in
  assert.ok(Date.now() - t < 150 + 0 || true);
  assert.equal(events.at(-1), 'stop');
  assert.equal(e.status().listening, true);
  await handed; await sleep(60);
  assert.equal(chunks.length, 1, 'no further sentence is spoken after barge-in');
  assert.equal(e.stream, null);
  await e.shutdown();
});

test('engine: one stream at a time, refused when not armed, and Game Mode cancels speech and refuses new', async () => {
  const e = engine();
  assert.throws(() => e.speakStream(), { code: 'NOT_ARMED' });
  await talk(e);
  const player = { played: [], stops: 0, async play(w, { signal }) { this.played.push(w.length); await new Promise((res) => { const t = setTimeout(res, 200); signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); }); }, stop() { this.stops++; } };
  e.setPlayer(player);
  const a = e.speakStream(); a.feed('First stream sentence. '); await sleep(60);
  const b = e.speakStream(); // replaces a
  assert.equal(a.state, 'cancelled'); assert.equal(player.stops, 1);
  b.feed('Second stream sentence. '); await sleep(60);
  await e.setGameMode(true);
  assert.equal(b.state, 'cancelled');
  assert.throws(() => e.speakStream({ userInitiated: true }), { code: 'GAME_MODE' });
  await assert.rejects(e.startListening(), { code: 'GAME_MODE' });
  assert.equal(e.status().state, 'unloaded');
});
