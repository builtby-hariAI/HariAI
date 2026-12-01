// Built by Hari - MIT License
'use strict';
// One scripted voice turn through the real PushToTalk and the real agent loop, with replaceable engines:
// recorded clip -> STT -> brain -> TTS. Fake engines wait a configured time so overhead = measured - configured.
const { PushToTalk } = require('../../ai/voice/src/ptt');
const { runAgent } = require('../../ai/core/src/agent');
const { TurnTimer } = require('../../ai/voice/src/turn-timing');
const { readPcm } = require('./fixtures');

const { performance } = require('node:perf_hooks');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fake STT: needs a non-empty clip, waits sttMs, returns canned text. */
function fakeStt({ sttMs = 0, text = 'what time is it' } = {}) {
  return { nap: sleep, async transcribe(pcm) { if (!pcm || !pcm.length) throw new Error('empty clip'); await this.nap('release_to_text', sttMs); return text; } };
}
/** Fake brain: firstTokenMs to the first token, then `tokens` tokens tokenGapMs apart. */
function fakeBrain({ firstTokenMs = 0, tokenGapMs = 0, tokens = ['It is ', 'half past ', 'three.'] } = {}) {
  return { name: 'fake', nap: sleep, async *chat() {
    await this.nap('request_to_first_token', firstTokenMs);
    for (let i = 0; i < tokens.length; i++) { if (i) await this.nap('first_token_to_done', tokenGapMs); yield { type: 'token', text: tokens[i] }; }
    yield { type: 'done' };
  } };
}
/** Fake TTS: waits ttsMs, returns a tiny buffer. */
function fakeTts({ ttsMs = 0 } = {}) { return { nap: sleep, async speak() { await this.nap('brain_done_to_audio', ttsMs); return Buffer.alloc(8); } }; }

const toolbox = { isPaused: () => false, definitions: () => [] };

/**
 * Run one turn and return its timing record.
 * @param {{clip:string, stt, brain, tts, timer:TurnTimer, micOpenMs?:number, playMs?:number, label?:string, brainName?:string}} o
 */
async function runTurn({ clip, stt, brain, tts, timer, micOpenMs = 0, playMs = 0, label, brainName }) {
  const ptt = new PushToTalk();
  // Fake engines wait through nap(stage, ms): the real elapsed wait is booked so overhead excludes OS timer slop.
  const slept = {};
  const nap = async (stage, ms) => { const t = performance.now(); await sleep(ms); slept[stage] = (slept[stage] || 0) + performance.now() - t; };
  stt.nap = brain.nap = tts.nap = nap;
  timer.begin({ label, brain: brainName || brain.name });          // press
  await nap('press_to_mic', micOpenMs); ptt.start(); timer.mark('mic_open');
  const pcm = readPcm(clip);
  for (let i = 0; i < pcm.length; i += 640) ptt.push(pcm.subarray(i, i + 640));   // 20 ms chunks, replayed instantly
  timer.mark('speech_end');
  const audio = ptt.stop();
  const text = await stt.transcribe(audio);
  timer.mark('transcript_ready');
  let reply = '';
  for await (const ev of runAgent({ brain, toolbox, messages: [{ role: 'user', content: text }], timer })) {
    if (ev.type === 'done') reply = ev.text; else if (ev.type === 'error') throw new Error(ev.message);
  }
  await tts.speak(reply);
  timer.mark('first_audio');
  await nap('audio_to_done', playMs);
  const rec = timer.end();
  const s = slept;
  s.release_to_first_audio = (s.release_to_text || 0) + (s.request_to_first_token || 0) + (s.first_token_to_done || 0) + (s.brain_done_to_audio || 0);
  return { rec, slept: s };
}

module.exports = { runTurn, fakeStt, fakeBrain, fakeTts, sleep, TurnTimer };
