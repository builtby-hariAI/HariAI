// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInstant } = require('..');
const { setup } = require('../../core/test/helpers/fixtures');

const NOW = new Date(2026, 10, 30, 14, 5, 0);

const fakeTimers = () => {
  const items = []; let n = 0;
  return {
    items,
    set: async ({ seconds, label }) => { const id = ++n; items.push({ id, label, endsAt: new Date(NOW.getTime() + seconds * 1000) }); return { id }; },
    list: async () => items.slice(),
    cancel: async (id) => { if (id == null) { const c = items.length; items.length = 0; return c; } const i = items.findIndex((x) => x.id === id); if (i < 0) return 0; items.splice(i, 1); return 1; },
  };
};
function rig(extra = {}) {
  const t = setup();
  const opened = [];
  const timers = fakeTimers();
  const inst = createInstant({ toolbox: t.engine.toolbox, log: t.engine.log, openUrl: (u) => opened.push(u), timers, now: () => NOW, ...extra });
  return { t, inst, opened, timers, platform: t.platform };
}

test('time, date, math, units, help answer with no model', async () => {
  const { t, inst } = rig();
  try {
    assert.match((await inst.answer('what time is it')).text, /2:05/);
    assert.match((await inst.answer('what day is it')).text, /November 30, 2026/);
    assert.equal((await inst.answer('what is 12 * 7')).text, '12 * 7 = 84');
    assert.equal((await inst.answer('what is 5 / 0')).text, 'That would divide by zero.');
    assert.match((await inst.answer('convert 5 km to miles')).text, /3\.1069 miles/);
    assert.match((await inst.answer('what can you do')).text, /timers/);
    assert.equal(await inst.answer('tell me a joke'), null);
  } finally { t.cleanup(); }
});

test('open app asks first, runs through the toolbox only after yes, and is logged', async () => {
  const { t, inst, platform } = rig();
  try {
    assert.match((await inst.answer('open spotify')).text, /Open spotify\? Say yes or no/);
    assert.equal(platform.calls.length, 0);
    assert.match((await inst.answer('yes')).text, /Opened spotify/);
    assert.deepEqual(platform.calls, [['openApp', 'spotify']]);
    assert.ok(t.engine.log.read(10).some((e) => e.action === 'open_app' && e.result === 'ok'));
    await inst.answer('open notepad');
    assert.match((await inst.answer('no')).text, /did not open/);
    assert.equal(platform.calls.length, 1);
    assert.equal(await inst.answer('yes'), null); // nothing pending: not ours
  } finally { t.cleanup(); }
});

test('a pending question is dropped by an unrelated message and by time', async () => {
  let clock = NOW.getTime();
  const { t, inst, platform } = rig({ now: () => new Date(clock) });
  try {
    await inst.answer('open spotify');
    assert.equal(await inst.answer('tell me a joke'), null);
    assert.equal(await inst.answer('yes'), null);
    await inst.answer('open spotify'); clock += 61000;
    assert.match((await inst.answer('yes')).text, /timed out/);
    assert.equal(platform.calls.length, 0);
  } finally { t.cleanup(); }
});

test('open site confirms, then opens through openUrl; missing providers fall through', async () => {
  const { t, inst, opened } = rig();
  try {
    assert.match((await inst.answer('open youtube')).text, /Open youtube in your browser/);
    assert.deepEqual(opened, []);
    await inst.answer('yes');
    assert.deepEqual(opened, ['https://www.youtube.com']);
    await inst.answer('go to github.com'); await inst.answer('yes');
    assert.equal(opened[1], 'https://github.com');
    assert.ok(t.engine.log.read(10).some((e) => e.action === 'open_website'));
    const bare = createInstant({ toolbox: t.engine.toolbox, now: () => NOW });
    assert.equal(await bare.answer('open youtube'), null);
    assert.equal(await bare.answer('set a timer for 5 minutes'), null);
  } finally { t.cleanup(); }
});

test('timers: set, list, cancel, and undo that', async () => {
  const { t, inst, timers } = rig();
  try {
    assert.match((await inst.answer('set a timer for 10 minutes')).text, /10 minutes/);
    assert.equal(timers.items.length, 1);
    assert.match((await inst.answer('remind me to stretch in 20 minutes')).text, /stretch/);
    assert.equal(timers.items.length, 2);
    assert.match((await inst.answer('list my timers')).text, /10 minutes left/);
    assert.match((await inst.answer('undo that')).text, /Undone: the timer/);
    assert.equal(timers.items.length, 1);
    assert.match((await inst.answer('cancel my timers')).text, /Cancelled 1/);
    assert.match((await inst.answer('list my timers')).text, /no timers/);
  } finally { t.cleanup(); }
});

test('game mode on goes through the tool with undo; off is refused; stats come from the stats provider', async () => {
  const stats = { get: async () => ({ cpu_load: 23.4, ram_used_gb: 8.1, gpu_temp: 61 }) };
  const t = setup({ stats });
  try {
    const inst = createInstant({ toolbox: t.engine.toolbox, now: () => NOW });
    assert.match((await inst.answer('how is my pc doing')).text, /cpu load: 23.4%.*gpu temp: 61 C/);
    assert.match((await inst.answer('turn on game mode')).text, /Game Mode is on/);
    assert.equal(t.gameMode.isOn(), true);
    assert.match((await inst.answer('turn off game mode')).text, /cannot turn Game Mode off/);
    assert.equal(t.gameMode.isOn(), true);
    assert.match((await inst.answer('undo that')).text, /Undone/);
    assert.equal(t.gameMode.isOn(), false);
    assert.match((await inst.answer('undo')).text, /nothing to undo/);
  } finally { t.cleanup(); }
});

test('while Game Mode is on, open app is still refused by the toolbox', async () => {
  const { t, inst, platform } = rig();
  try {
    t.gameMode.set(true);
    await inst.answer('open spotify');
    assert.match((await inst.answer('yes')).text, /Game Mode is on/);
    assert.equal(platform.calls.length, 0);
  } finally { t.cleanup(); }
});
