// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, MODEL } = require('./rig');
const { KEEP_ALIVE, KEEP_ALIVE_MS, createLifecycle } = require('../src/lifecycle');

test('keep-alive policy is 10 minutes', async () => {
  const r = await rig();
  try {
    assert.equal(KEEP_ALIVE, '10m'); assert.equal(KEEP_ALIVE_MS, 600000);
    assert.equal(r.runtime.idleMs, 600000); assert.equal(r.mgr.keepAlive, '10m');
  } finally { await r.close(); }
});

test('the AI never starts by itself: construction, system check, catalog, recommend, installed, pending start nothing', async () => {
  const r = await rig();
  try {
    await r.mgr.checkSystem(); await r.mgr.catalog(); await r.mgr.recommend('standard'); await r.mgr.installed(); r.mgr.pending();
    assert.equal(r.spawned.length, 0);
    assert.equal(r.mock.log.length, 0); // not even a probe reached the server
    await assert.rejects(r.mgr.lifecycle.ensureUp(), (e) => e.code === 'not_user_action');
    await assert.rejects(r.mgr.lifecycle.ensureUp({ userAction: 'yes' }), (e) => e.code === 'not_user_action');
    assert.equal(r.spawned.length, 0);
  } finally { await r.close(); }
});

test('a user action starts Ollama; sleep stops it because we started it', async () => {
  const r = await rig();
  try {
    await r.mgr.download(MODEL);
    assert.equal(r.spawned.length, 1);
    await r.mgr.lifecycle.sleep();
    assert.equal(r.killed.length, 1);
  } finally { await r.close(); }
});

test('an Ollama the user already runs is left running', async () => {
  const r = await rig({ preUp: true });
  try {
    await r.mgr.download(MODEL);
    assert.equal(r.spawned.length, 0);
    await r.mgr.lifecycle.sleep();
    assert.equal(r.killed.length, 0);
  } finally { await r.close(); }
});

test('the idle timer does not stop Ollama while a pull is in flight', async () => {
  const fake = { origin: 'http://127.0.0.1:1', n: 0, setIdleMs() {}, acquire() { fake.n++; return () => { fake.n--; }; }, isUp: async () => true, ensureUp: async () => ({}), sleep: async () => {} };
  const lc = createLifecycle(fake);
  const release = lc.acquire();
  assert.equal(fake.n, 1); release(); assert.equal(fake.n, 0);
});
