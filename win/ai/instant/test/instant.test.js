// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { match } = require('../matcher');
const { createInstant } = require('..');
const { setup } = require('../../core/test/helpers/fixtures');

const NOW = new Date(2026, 10, 30, 14, 5, 0);
const intent = (t) => { const m = match(t, NOW); return m && m.intent; };

const CASES = {
  time: ['what time is it', "What's the time?", 'time please', 'hey hari, what time is it right now', 'tell me the time', 'what is the current time', 'can you tell me what time it is'],
  date: ["what's the date", "what's today's date", 'what day is it', 'what is the date today', 'what day is it today?', 'current date'],
  math: ['what is 12 * 7', '2+2', 'calculate 15% of 80', 'what is 5 plus 3', 'what is 100 divided by 4', 'whats 9 times 9', 'square root of 144', 'what is 2 to the power of 10', 'compute (3 + 4) * 5', 'what is 7 squared', '12 x 12'],
  units: ['convert 5 km to miles', 'how many miles in 10 km', '72 f to c', 'convert 100 celsius to fahrenheit', 'how many cups in 2 liters', '5 kg in pounds', 'convert 12 inches to cm'],
  timer_set: ['set a timer for 10 minutes', 'timer 5 min', 'set a 20 minute timer', 'start a timer for 1 hour', 'remind me in 20 minutes to stretch', 'remind me to call mom in 2 hours', 'remind me at 5pm to take out the trash', 'set a timer for half an hour'],
  timer_list: ['list my timers', 'what timers do i have', 'show my reminders', 'do i have any timers'],
  timer_cancel: ['cancel the timer', 'cancel my timers', 'cancel all timers', 'stop the timer', 'cancel timer pasta'],
  open_app: ['open spotify', 'launch notepad', 'please open discord', 'can you open calculator', 'start steam', 'open visual studio code'],
  open_site: ['open youtube', 'go to github.com', 'open google', 'take me to reddit', 'open https://example.com'],
  stats: ['how is my pc doing', 'cpu usage', "what's my gpu temperature", 'how much ram am i using', 'pc stats', 'how hot is my cpu', 'system status'],
  game_on: ['turn on game mode', 'game mode on', 'enable game mode', 'start game mode', 'switch game mode on'],
  game_off: ['turn off game mode', 'disable game mode', 'game mode off'],
  game_status: ['is game mode on', 'game mode status'],
  help: ['what can you do', 'help', 'what are your features', 'what can i ask you'],
  undo: ['undo', 'undo that', 'take that back'],
};
for (const [want, phrases] of Object.entries(CASES)) {
  test(`intent ${want}: ${phrases.length} phrasings`, () => {
    for (const p of phrases) assert.equal(intent(p), want, p);
  });
}

test('math answers are right', () => {
  const v = (t) => match(t, NOW).value;
  assert.equal(v('what is 12 * 7'), 84);
  assert.equal(v('15% of 80'), 12);
  assert.equal(v('what is 2 to the power of 10'), 1024);
  assert.equal(v('compute (3 + 4) * 5'), 35);
  assert.equal(v('square root of 144'), 12);
  assert.equal(v('what is 10 minus 3 times 2'), 4);
  assert.ok(!Number.isFinite(v('what is 5 / 0')));
});
test('unit answers are right', () => {
  const r = (t) => match(t, NOW).result;
  assert.ok(Math.abs(r('convert 5 km to miles') - 3.10686) < 1e-4);
  assert.ok(Math.abs(r('72 f to c') - 22.2222) < 1e-3);
  assert.ok(Math.abs(r('convert 100 c to f') - 212) < 1e-9);
  assert.equal(match('convert 5 km to kg', NOW), null); // different kinds
});
test('timer durations', () => {
  assert.equal(match('set a timer for 10 minutes', NOW).seconds, 600);
  assert.equal(match('timer 90 seconds', NOW).seconds, 90);
  assert.equal(match('set a timer for an hour and a half', NOW).seconds, 5400);
  assert.equal(match('remind me at 5pm to stretch', NOW).seconds, 10500);
  assert.equal(match('remind me at 1pm to stretch', NOW).seconds, 82500); // next day
});
