#!/usr/bin/env node
// Built by Hari - MIT License
'use strict';
// Latency harness: `npm run latency` runs N scripted turns on fake engines and prints p50/p95 per stage.
//   --turns N          turns per brain (default 20)
//   --out FILE         JSONL of per-turn marks (default <tmp>/hariai-latency.jsonl); durations only
//   --brain claude-cli OPT-IN real Claude Code CLI as the brain (STT/TTS stay fake). Off by default; never used in tests.
//   --claude-bin PATH  claude executable (default "claude")
//   --real-delays      fake delays at typical real-world values instead of tiny ones
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { writeFixtures } = require('./fixtures');
const { runTurn, fakeStt, fakeBrain, fakeTts, TurnTimer } = require('./pipeline');
const { summarize, STAGES } = require('../../ai/voice/src/turn-timing');
const budget = require('./budget.json');

/** Configured fake delays (ms) and the stage each one lands in, so overhead can be computed. */
function plan(profile, realDelays) {
  const d = realDelays
    ? { micOpenMs: 40, sttMs: 350, firstTokenMs: profile === 'claude-cli' ? 2200 : 700, tokenGapMs: 30, ttsMs: 250, playMs: 100 }
    : { micOpenMs: 10, sttMs: 20, firstTokenMs: 30, tokenGapMs: 5, ttsMs: 15, playMs: 5 };
  return { ...d, expected: { press_to_mic: d.micOpenMs, release_to_text: d.sttMs, text_to_request: 0, request_to_first_token: d.firstTokenMs,
    first_token_to_done: d.tokenGapMs * 2, brain_done_to_audio: d.ttsMs, release_to_first_audio: d.sttMs + d.firstTokenMs + d.tokenGapMs * 2 + d.ttsMs, audio_to_done: d.playMs } };
}

async function runBrain({ profile, turns, clip, timer, realDelays, real }) {
  const p = plan(profile, realDelays);
  const recs = [];
  const over = {};   // stage -> per-turn (measured - actual wait) list
  for (let i = 0; i < turns; i++) {
    const brain = real ? new (require('../../electron/brains').ClaudeCliBrain)({ spawn, bin: real.bin, cwd: real.cwd }) : fakeBrain(p);
    const r = await runTurn({ clip, stt: fakeStt(p), brain, tts: fakeTts(p), timer, micOpenMs: p.micOpenMs, playMs: p.playMs, label: 'turn' + (i + 1), brainName: profile });
    recs.push(r.rec);
    for (const [k, v] of Object.entries(r.rec.stages)) (over[k] ||= []).push(v - (r.slept[k] || 0));
  }
  return { recs, plan: p, overhead: p95s(over) };
}

/** p95 of per-turn overhead (measured stage time minus the time the fake engines really waited). */
function p95s(over) {
  const o = {};
  for (const [k, a] of Object.entries(over)) { a.sort((x, y) => x - y); o[k] = Math.round(a[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)] * 100) / 100; }
  return o;
}

async function main(argv) {
  const arg = (f, d) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : d; };
  const turns = Number(arg('--turns', 20));
  const out = arg('--out', path.join(os.tmpdir(), 'hariai-latency.jsonl'));
  const realDelays = argv.includes('--real-delays');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-lat-'));
  const clip = writeFixtures(path.join(work, 'fixtures'))['tone-2s'];
  fs.writeFileSync(out, '');
  const timer = new TurnTimer({ file: out });
  const profiles = [{ id: 'local' }];
  if (arg('--brain') === 'claude-cli') {
    const cwd = path.join(work, 'claude-cwd'); fs.mkdirSync(cwd);
    profiles.push({ id: 'claude-cli', real: { bin: arg('--claude-bin', 'claude'), cwd } });
  } else profiles.push({ id: 'claude-cli' });   // fake brain with claude-like delay, so the budget row still prints
  for (const pr of profiles) {
    const { recs, overhead } = await runBrain({ profile: pr.id, turns, clip, timer, realDelays, real: pr.real });
    const s = summarize(recs);
    console.log(`\n== ${pr.id} (${pr.real ? 'REAL claude CLI' : 'fake engines'}, ${recs.length} turns) ==`);
    console.log('stage'.padEnd(26) + 'p50 ms'.padStart(9) + 'p95 ms'.padStart(9) + 'budget'.padStart(9));
    for (const st of STAGES) {
      const v = s[st.name]; if (!v) continue;
      const b = budget.profiles[pr.id][st.name];
      console.log(st.name.padEnd(26) + v.p50.toFixed(1).padStart(9) + v.p95.toFixed(1).padStart(9) + (b ? String(b).padStart(9) + (v.p95 > b && pr.real ? '  OVER' : '') : ''.padStart(9)));
    }
    if (!pr.real) console.log('fake-pipeline overhead p95 ms (excl. timer waits):', JSON.stringify(overhead));
  }
  console.log('\nmarks written to ' + out + ' (stage names and durations only)');
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
module.exports = { plan, runBrain };
