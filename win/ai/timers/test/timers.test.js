// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createToolbox } = require('../../core/src/tools');
const { ActionLog } = require('../../core/src/actions');
const { createTimers } = require('../index');

let createInstant = null; // lives on feat/s05-instant; the matching test runs once that branch is merged
try { ({ createInstant } = require('../../instant')); } catch { /* not merged yet */ }

function rig(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-timers-'));
  const clock = { t: Date.parse('2026-12-01T10:00:00') };
  const toasts = []; const sounds = [];
  const game = { on: false };
  const mk = () => createTimers({
    file: path.join(dir, 'timers.json'), now: () => clock.t, isGameMode: () => game.on,
    notify: (n) => toasts.push(n), playSound: () => sounds.push(1), ...extra,
  });
  const r = { dir, clock, toasts, sounds, game, timers: mk() };
  r.box = () => createToolbox({ platform: {}, notes: {}, memory: {}, log: new ActionLog(path.join(dir, 'actions.log')), roots: [], timers: r.timers, gameMode: { isOn: () => game.on, set() {} } });
  r.restart = () => { r.timers.stop(); r.timers = mk(); r.timers.start(); return r.timers; };
  r.done = () => { r.timers.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  return r;
}
const HEX8 = /^[0-9a-f]{8}$/;

test('set_timer, list_timers, cancel_timer return 8 hex ids and spec shapes', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start(); const tb = r.box();
  const s = await tb.call('set_timer', { seconds: 600, label: 'tea' });
  assert.ok(s.ok); assert.match(s.result.id, HEX8); assert.deepEqual(Object.keys(s.result), ['id']);
  const l = await tb.call('list_timers', {});
  assert.deepEqual(l.result.timers, [{ id: s.result.id, label: 'tea', seconds_left: 600 }]);
  r.clock.t += 100000;
  assert.equal((await tb.call('list_timers', {})).result.timers[0].seconds_left, 500);
  assert.ok(!(await tb.call('set_timer', { seconds: 0 })).ok);
  assert.ok(!(await tb.call('set_timer', { seconds: 86401 })).ok);
  assert.ok((await tb.call('cancel_timer', { id: s.result.id })).ok);
  assert.deepEqual((await tb.call('list_timers', {})).result.timers, []);
  assert.ok(!(await tb.call('cancel_timer', {})).ok);
});

test('cancel_timer by label; ambiguity needs a label or id', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start(); const tb = r.box();
  await tb.call('set_timer', { seconds: 60, label: 'pasta' });
  await tb.call('set_timer', { seconds: 90, label: 'eggs' });
  assert.ok(!(await tb.call('cancel_timer', {})).ok);
  assert.ok((await tb.call('cancel_timer', { label: 'pasta' })).ok);
  assert.ok((await tb.call('cancel_timer', {})).ok); // only one left
});

test('reminders: add, list, include_done, complete', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start(); const tb = r.box();
  const a = await tb.call('add_reminder', { text: 'buy milk', list: 'Shopping', due: '2026-12-02' });
  assert.ok(a.ok); assert.match(a.result.id, HEX8);
  assert.ok(!(await tb.call('add_reminder', { text: 'x', due: 'tomorrow' })).ok);
  assert.ok(!(await tb.call('add_reminder', { text: 'x', due: '2026-02-31' })).ok);
  assert.deepEqual((await tb.call('list_reminders', {})).result.reminders, [{ id: a.result.id, text: 'buy milk', list: 'Shopping', due: '2026-12-02', done: false }]);
  assert.ok((await tb.call('complete_reminder', { id: a.result.id })).ok);
  assert.equal((await tb.call('list_reminders', {})).result.reminders.length, 0);
  const all = (await tb.call('list_reminders', { include_done: true })).result.reminders;
  assert.equal(all.length, 1); assert.equal(all[0].done, true);
  assert.ok(!(await tb.call('complete_reminder', { id: 'deadbeef' })).ok);
});

test('undo through the actions journal', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start(); const tb = r.box();
  await tb.call('set_timer', { seconds: 60, label: 'a' });
  assert.equal((await tb.undo(1))[0].result, 'ok');
  assert.equal((await tb.call('list_timers', {})).result.timers.length, 0);
  await tb.call('add_reminder', { text: 'walk dog' });
  assert.equal((await tb.undo(1))[0].result, 'ok');
  assert.equal((await tb.call('list_reminders', { include_done: true })).result.reminders.length, 0);
});

test('timers and reminders survive a restart; past-due fire once as missed', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start(); const tb = r.box();
  await tb.call('set_timer', { seconds: 60, label: 'soon' });
  await tb.call('set_timer', { seconds: 7200, label: 'later' });
  await tb.call('add_reminder', { text: 'call mum', due: '2026-12-01T10:30' });
  r.clock.t += 3600 * 1000; // 11:00: "soon" and the reminder are past due, "later" is not
  r.restart();
  assert.deepEqual(r.toasts.map((n) => `${n.kind}:${n.missed}:${n.title}`).sort(), ['reminder:true:Missed reminder', 'timer:true:Missed timer']);
  assert.deepEqual((await r.box().call('list_timers', {})).result.timers.map((x) => x.label), ['later']);
  r.restart(); // a second restart must not repeat them
  assert.equal(r.toasts.length, 2);
});

test('a timer that runs out while running toasts once with sound', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start();
  await r.timers.timersProvider.set({ seconds: 5, label: 'now' });
  r.clock.t += 5000; r.timers.tick();
  assert.equal(r.toasts.length, 1);
  assert.equal(r.toasts[0].silent, false); assert.equal(r.toasts[0].missed, false); assert.equal(r.toasts[0].body, 'now');
  assert.equal(r.sounds.length, 1);
  r.timers.tick(); assert.equal(r.toasts.length, 1);
});

test('Game Mode: toast is silent, sound skipped; timer tools still work, others stay paused', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start(); const tb = r.box();
  r.game.on = true;
  assert.ok((await tb.call('set_timer', { seconds: 5, label: 'g' })).ok);
  assert.ok(!(await tb.call('open_app', { name: 'x' })).ok);
  r.clock.t += 5000; r.timers.tick();
  assert.equal(r.toasts.length, 1); assert.equal(r.toasts[0].silent, true); assert.equal(r.sounds.length, 0);
  r.game.on = false;
  await tb.call('set_timer', { seconds: 5 });
  r.clock.t += 5000; r.timers.tick();
  assert.equal(r.toasts[1].silent, false); assert.equal(r.sounds.length, 1);
});

test('soundOn false skips the sound but still toasts', async (t) => {
  const r = rig({ soundOn: () => false }); t.after(r.done); r.timers.start();
  await r.timers.timersProvider.set({ seconds: 1 });
  r.clock.t += 1000; r.timers.tick();
  assert.equal(r.toasts.length, 1); assert.equal(r.sounds.length, 0);
});

test('timersProvider matches the instant-answers interface', async (t) => {
  const r = rig(); t.after(r.done); r.timers.start();
  const p = r.timers.timersProvider;
  const { id } = await p.set({ seconds: 600, label: 'x' });
  assert.match(id, HEX8);
  const items = await p.list();
  assert.equal(items.length, 1); assert.equal(items[0].label, 'x'); assert.ok(Date.parse(items[0].endsAt) > r.clock.t);
  assert.equal(await p.cancel(id), 1);
  await p.set({ seconds: 5, label: 'x' }); await p.set({ seconds: 9, label: 'y' });
  assert.equal(await p.cancel(null), 2);
  if (!createInstant) return t.skip('win/ai/instant not merged yet');
  const inst = createInstant({ toolbox: { call: async () => ({ ok: false }), undo: async () => [] }, timers: p, now: () => new Date(r.clock.t) });
  assert.equal((await inst.answer('set a timer for 10 minutes')).intent, 'timer_set');
  assert.equal((await inst.answer('undo that')).intent, 'undo');
  assert.equal((await p.list()).length, 0);
});
