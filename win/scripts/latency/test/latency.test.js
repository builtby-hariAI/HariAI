// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFixtures } = require('../fixtures');
const { runBrain } = require('../run');
const { TurnTimer, summarize, MARKS } = require('../../../ai/voice/src/turn-timing');
const budget = require('../budget.json');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-lat-test-'));
const clips = writeFixtures(path.join(work, 'fx'));

test('fixtures are valid WAV files', () => {
  for (const f of Object.values(clips)) assert.equal(fs.readFileSync(f).subarray(0, 4).toString(), 'RIFF');
});

test('TurnTimer: first mark wins, unknown/early marks ignored, abort drops the turn', () => {
  let t = 0;
  const tm = new TurnTimer({ now: () => t });
  tm.mark('mic_open'); assert.equal(tm.active, false);
  tm.begin(); t = 10; tm.mark('mic_open'); t = 20; tm.mark('mic_open'); tm.mark('bogus');
  assert.deepEqual(tm.marks, { press: 0, mic_open: 10 });
  tm.abort(); assert.equal(tm.end(), null);
});

test('JSONL holds stage names and numbers only, no text', async () => {
  const file = path.join(work, 'turns.jsonl');
  const timer = new TurnTimer({ file });
  await runBrain({ profile: 'local', turns: 3, clip: clips['tone-2s'], timer });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  for (const r of lines) {
    assert.deepEqual(Object.keys(r.marks), MARKS);
    assert.ok(Object.values(r.marks).every((v) => typeof v === 'number'));
  }
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!/half past|what time/.test(raw), 'no transcript or reply text in the log');
});

test('fake pipeline adds at most 50 ms overhead per stage (p95)', async () => {
  const limit = budget.maxFakeOverheadPerStageMs;
  assert.equal(limit, 50);
  for (const profile of ['local', 'claude-cli']) {
    const { overhead: o } = await runBrain({ profile, turns: 12, clip: clips['tone-5s'], timer: new TurnTimer() });
    for (const [stage, ms] of Object.entries(o)) assert.ok(ms <= limit, `${profile}/${stage} overhead ${ms} ms > ${limit} ms`);
    assert.ok(Object.keys(o).length >= 8, 'every stage measured');
  }
});

test('budget file has the SIRI-PLAN headline numbers', () => {
  assert.equal(budget.profiles.local.release_to_first_audio, 2000);
  assert.equal(budget.profiles['claude-cli'].release_to_first_audio, 4000);
  assert.equal(budget.profiles['claude-cli'].request_to_first_token, 3000);
});
