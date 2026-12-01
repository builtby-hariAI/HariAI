// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSummon, createKeyPoller, accelToVks } = require('../summon');
const { normalize } = require('../settings');

function rig({ canHold = true } = {}) {
  const reg = new Map(); const log = []; let down = false; let speaking = true; let micOpen = false;
  const globalShortcut = {
    register: (a, fn) => { reg.set(a, fn); return true; },
    unregister: (a) => { reg.delete(a); },
  };
  const poller = { available: () => canHold, isDown: async () => down, stop() { log.push('poller-stop'); } };
  const s = createSummon({
    globalShortcut, poller, pollMs: 15,
    cancelSpeech: () => { if (speaking) log.push('cancelSpeech'); speaking = false; },
    emit: (ch) => { log.push(ch); micOpen = ch === 'hotkey:down'; },
    showWindow: () => log.push('show'),
  });
  return { s, reg, log, setDown: (v) => { down = v; }, press: () => { down = true; [...reg.values()][0](); }, mic: () => micOpen };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test('hold: press opens the mic, release closes it within 100 ms and stops polling', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = rig(); r.s.update({ voice: true, hotkey: 'Control+Space' });
  r.press();
  assert.equal(r.mic(), true);
  t.mock.timers.tick(500); await flush();           // a 500 ms hold, still down
  assert.equal(r.mic(), true);
  r.setDown(false); let waited = 0;
  while (r.mic() && waited < 200) { t.mock.timers.tick(5); await flush(); waited += 5; }
  assert.equal(r.mic(), false);
  assert.ok(waited <= 100, `mic closed ${waited} ms after release`);
  assert.equal(r.log.filter((x) => x === 'hotkey:down').length, 1);
  assert.equal(r.log.filter((x) => x === 'hotkey:up').length, 1);
});

test('hold: auto-repeat of the held key does not open a second session', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = rig(); r.s.update({ voice: true, hotkey: 'Control+Space' });
  r.press(); [...r.reg.values()][0](); [...r.reg.values()][0]();
  assert.equal(r.log.filter((x) => x === 'hotkey:down').length, 1);
});

test('tap mode: first press starts, second press stops; no polling needed', () => {
  const r = rig(); r.s.update({ voice: true, hotkey: 'Control+Space', talkMode: 'tap' });
  r.press(); assert.equal(r.mic(), true);
  r.press(); assert.equal(r.mic(), false);
});

test('no key-state helper: hotkey falls back to tap so the mic can never stay open', () => {
  const r = rig({ canHold: false }); r.s.update({ voice: true, hotkey: 'Control+Space' });
  r.press(); assert.equal(r.mic(), true);
  r.press(); assert.equal(r.mic(), false);
});

test('nothing is registered when voice is off or Game Mode is on; registered again when allowed', () => {
  const r = rig();
  assert.equal(r.s.update({ hotkey: 'Control+Space' }), true); assert.equal(r.reg.size, 0);          // voice off
  r.s.update({ voice: true }); assert.equal(r.reg.size, 1);
  r.s.update({ gameMode: true }); assert.equal(r.reg.size, 0);                                        // Game Mode
  r.s.update({ voice: true, gameMode: false }); assert.equal(r.reg.size, 1);
  r.s.update({ voice: false }); assert.equal(r.reg.size, 0);
  r.s.update({ gameMode: true, voice: true }); assert.equal(r.reg.size, 0);
});

test('Game Mode or voice off while holding closes the mic at once', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = rig(); r.s.update({ voice: true, hotkey: 'Control+Space' }); r.press();
  r.s.update({ gameMode: true });
  assert.equal(r.mic(), false);
  assert.equal(r.s.isListening(), false);
});

test('barge-in: pressing while it is speaking stops speech first, then opens the mic', () => {
  const r = rig(); r.s.update({ voice: true, hotkey: 'Control+Space' }); r.press();
  assert.deepEqual(r.log.slice(0, 2), ['cancelSpeech', 'hotkey:down']);
});

test('tray: always shows the orb; listens only while pressed, only with voice on and Game Mode off', () => {
  const r = rig(); r.s.update({ hotkey: 'Control+Space' });
  r.s.trayPress(); assert.equal(r.mic(), false); assert.ok(r.log.includes('show'));    // voice off: window only
  r.s.update({ voice: true });
  r.s.trayPress(); assert.equal(r.mic(), true);
  r.s.trayRelease(); assert.equal(r.mic(), false);
  r.s.update({ gameMode: true }); r.s.trayPress(); assert.equal(r.mic(), false);
  r.s.update({ gameMode: false, talkMode: 'tap' });
  r.s.trayPress(); r.s.trayRelease(); assert.equal(r.mic(), true);                      // tap: release does nothing
  r.s.trayPress(); assert.equal(r.mic(), false);
});

test('a failed registration reports false and does not listen', () => {
  const s = createSummon({ globalShortcut: { register: () => false, unregister() {} }, emit() {} });
  assert.equal(s.update({ voice: true, hotkey: 'Control+Space' }), false);
  assert.equal(s.registered(), '');
});

test('accelerators map to virtual keys; the poller helper answers from its stdout and is Windows-only', async () => {
  assert.deepEqual(accelToVks('Control+Space'), [0x11, 0x20]);
  assert.deepEqual(accelToVks('Alt+Shift+H'), [0x12, 0x10, 0x48]);
  assert.deepEqual(accelToVks('Control+F13'), [0x11, 0x7C]);
  assert.equal(accelToVks('Control+'), null);
  assert.equal(createKeyPoller({ spawn: () => {}, platform: 'darwin' }).available(), false);
  const { EventEmitter } = require('node:events');
  let wrote = ''; const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdin = { write: (d) => { wrote += d; setImmediate(() => child.stdout.emit('data', '1\n')); } }; child.kill = () => {};
  const p = createKeyPoller({ spawn: () => child, platform: 'win32' });
  assert.equal(await p.isDown('Control+Space'), true);
  assert.equal(wrote, '17,32\n');
  p.stop();
});

test('settings: talkMode is hold unless the user picks tap', () => {
  assert.equal(normalize({}).talkMode, 'hold');
  assert.equal(normalize({ talkMode: 'tap' }).talkMode, 'tap');
  assert.equal(normalize({ talkMode: 'weird' }).talkMode, 'hold');
});
