// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { match } = require('../matcher');

const NOW = new Date(2026, 10, 30, 14, 5, 0);

const ORDINARY = [
  'how are you today', 'I have 2 dogs and a cat', 'tell me a joke', 'what is the capital of France', 'why is the sky blue',
  'write me a poem about autumn', 'can you explain how photosynthesis works', 'I am feeling tired and a bit sad', 'what should I cook for dinner',
  'open the door', 'open source projects are great', 'I opened a bank account yesterday', 'my timer app keeps crashing', 'what time zone is Tokyo in',
  'the game was amazing last night', 'who won the world cup in 2018', 'translate hello into Spanish', 'what do you think about electric cars',
  'give me tips for studying', 'summarize the plot of Hamlet', 'I need to buy milk and eggs', 'what is the meaning of life',
  'how does a CPU work', 'my computer is slow, any ideas', 'help me write an email to my boss', 'what is a good name for a puppy',
  'remember that my sister likes tea', 'I run 5 km every morning', 'it takes about 20 minutes to get there', 'start with the basics please',
  'how many people live in Canada', 'is it going to rain tomorrow', 'tell me about the history of Rome', 'what does RAM stand for',
  'play something relaxing', 'my favorite number is 7', 'open to suggestions for a movie tonight', 'what is love', 'sing me a song',
  'the date night was lovely', 'convert this paragraph into bullet points', 'launch plan for my startup needs work', 'what is the best programming language',
  'do you like games', 'how do I turn my idea into a business', 'what happened in 1969', 'I have 3 meetings today and 4 tomorrow',
  'is a tomato a fruit', 'go to sleep early is good advice', 'tell me more about game theory',
];
const HITS = [
  'what time is it', 'what day is it', 'what is 12 * 7', 'convert 5 km to miles', 'set a timer for 10 minutes', 'list my timers', 'open spotify',
  'open youtube', 'cpu usage', 'turn on game mode', 'what can you do', 'undo that', 'remind me at 5pm to stretch',
];

test('50 ordinary sentences all fall through to the brain', () => {
  assert.ok(ORDINARY.length >= 50);
  for (const t of ORDINARY) assert.equal(match(t, NOW), null, t);
});

test('near misses fall through', () => {
  const misses = ['set a timer', 'remind me', 'convert km to miles', 'convert 5 km to', 'what is', 'open', 'launch the missiles at dawn tomorrow', 'turn on the lights',
    'game mode', 'what is 5 plus', 'what is 12 dogs times 7', '', '   ', 'a'.repeat(500), 'open my notes', 'go to bed', 'open up about your feelings'];
  for (const t of misses) assert.equal(match(t, NOW), null, t);
  assert.equal(match(null), null);
  assert.equal(match(42), null);
});

test('matcher takes under 5 ms per call', () => {
  const all = [...HITS, ...ORDINARY];
  for (const p of all) match(p, NOW); // warm up
  // p95, not the single worst call: one OS scheduling pause on a busy PC (many test runs in parallel) can stall any
  // one call by tens of ms without the matcher being slow. p95 and the average still catch a real slowdown.
  const ds = []; const t0 = process.hrtime.bigint();
  for (let r = 0; r < 20; r++) for (const p of all) { const a = process.hrtime.bigint(); match(p, NOW); ds.push(Number(process.hrtime.bigint() - a) / 1e6); }
  const avg = Number(process.hrtime.bigint() - t0) / 1e6 / (20 * all.length);
  ds.sort((x, y) => x - y);
  const p95 = ds[Math.floor(ds.length * 0.95)];
  assert.ok(p95 < 5, `p95 ${p95} ms`);
  assert.ok(avg < 1, `avg ${avg} ms`);
});
