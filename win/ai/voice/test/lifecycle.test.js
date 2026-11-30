// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Lifecycle } = require('../src/lifecycle');

function make(extra = {}) {
  const timers = [];
  const calls = { load: 0, unload: [] };
  const life = new Lifecycle({
    idleMs: 1000,
    load: async () => { calls.load++; },
    unload: async (r) => { calls.unload.push(r); },
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
    ...extra,
  });
  const fire = () => { const t = timers.filter((x) => !x.cleared).pop(); t.cleared = true; return t.fn(); };
  return { life, calls, timers, fire };
}

test('starts unloaded and lazy-loads once on first use', async () => {
  const { life, calls } = make();
  assert.equal(life.state, 'unloaded');
  await Promise.all([life.use(async () => 1), life.use(async () => 2)]);
  assert.equal(calls.load, 1);
  assert.equal(life.state, 'ready');
});

test('unloads after idle, and reloads on next use', async () => {
  const { life, calls, fire } = make();
  await life.use(async () => {});
  await fire();
  assert.deepEqual(calls.unload, ['idle']);
  assert.equal(life.state, 'unloaded');
  await life.use(async () => {});
  assert.equal(calls.load, 2);
});

test('idle timer does not run while work is in flight', async () => {
  const { life, timers } = make();
  let release;
  const p = life.use(() => new Promise((r) => { release = r; }));
  await new Promise((r) => setImmediate(r));
  assert.equal(timers.filter((t) => !t.cleared).length, 0);
  release(); await p;
  assert.equal(timers.filter((t) => !t.cleared).length, 1);
});

test('game mode unloads immediately and blocks new work with GAME_MODE', async () => {
  const { life, calls } = make();
  await life.use(async () => {});
  await life.setGameMode(true);
  assert.deepEqual(calls.unload, ['game-mode']);
  await assert.rejects(life.use(async () => {}), { code: 'GAME_MODE' });
  assert.equal(calls.load, 1);
  await life.setGameMode(false);
  assert.equal(life.state, 'unloaded'); // never starts by itself
  await life.use(async () => {});
  assert.equal(life.state, 'ready');
});

test('game mode during loading ends unloaded and rejects', async () => {
  let done;
  const { life } = make({ load: () => new Promise((r) => { done = r; }) });
  const p = life.use(async () => 'x');
  await new Promise((r) => setImmediate(r));
  life.gameMode = true;
  done();
  await assert.rejects(p, { code: 'GAME_MODE' });
  assert.equal(life.state, 'unloaded');
});

test('failed load returns to unloaded and can retry', async () => {
  let n = 0;
  const { life } = make({ load: async () => { if (!n++) throw new Error('x'); } });
  await assert.rejects(life.use(async () => {}), /x/);
  assert.equal(life.state, 'unloaded');
  await life.use(async () => {});
  assert.equal(life.state, 'ready');
});
