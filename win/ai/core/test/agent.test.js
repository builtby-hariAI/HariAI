// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startMock } = require('./helpers/mock-ollama');
const { setup, collect } = require('./helpers/fixtures');
const { OllamaBrain, assertLocalHost } = require('../src/ollama');
const { validate } = require('../src/schema');

test('refuses non-local Ollama hosts', () => {
  assert.throws(() => new OllamaBrain({ host: 'http://192.168.1.5:11434', model: 'x' }), /non-local/);
  assert.throws(() => assertLocalHost('https://example.com'), /non-local|Refusing/);
  assert.throws(() => assertLocalHost('http://127.0.0.1.evil.com'), /non-local/);
  assert.equal(assertLocalHost('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
  assert.equal(assertLocalHost('http://localhost:11434'), 'http://localhost:11434');
});

test('streams tokens, runs a tool, sends think:false and keep_alive', async () => {
  const mock = await startMock([{ tool: { name: 'system_stats', arguments: {} } }, { text: 'All good, Sam.' }]);
  const t = setup({ host: mock.url, keepAlive: '2m', stats: { get: () => ({ cpu: 12 }) } });
  try {
    const ev = await collect(t.engine.chat('how is my pc?'));
    const types = ev.map((e) => e.type);
    assert.deepEqual(types.filter((x) => x !== 'token'), ['tool_start', 'tool_end', 'done']);
    assert.ok(types.filter((x) => x === 'token').length >= 3);
    assert.deepEqual(ev.find((e) => e.type === 'tool_end').result, { cpu: 12 });
    assert.equal(ev.at(-1).text, 'All good, Sam.');
    assert.equal(mock.requests[0].think, false);
    assert.equal(mock.requests[0].keep_alive, '2m');
    assert.equal(mock.requests[0].stream, true);
    assert.equal(mock.requests[0].tools.length, 10);
    assert.match(mock.requests[0].messages[0].content, /Sam/);
    assert.equal(mock.requests[1].messages.at(-1).role, 'tool');
  } finally { t.cleanup(); await mock.close(); }
});

test('caps tool rounds at 5 then asks for a final answer without tools', async () => {
  const mock = await startMock([{ tool: { name: 'system_stats', arguments: {} } }]);
  const t = setup({ host: mock.url });
  try {
    const ev = await collect(t.engine.chat('loop forever'));
    assert.equal(ev.filter((e) => e.type === 'tool_start').length, 5);
    assert.equal(mock.requests.length, 6);
    assert.equal(mock.requests[5].tools, undefined);
    assert.equal(ev.at(-1).type, 'done');
  } finally { t.cleanup(); await mock.close(); }
});

test('validation rejects bad tool input and reports it to the model', async () => {
  const mock = await startMock([{ tool: { name: 'move_to_trash', arguments: { path: 5, extra: 1 } } }, { text: 'ok' }]);
  const t = setup({ host: mock.url });
  try {
    const ev = await collect(t.engine.chat('delete'));
    const end = ev.find((e) => e.type === 'tool_end');
    assert.equal(end.ok, false);
    assert.match(end.result, /invalid input/);
    assert.equal(t.engine.log.read()[0].result, 'error');
  } finally { t.cleanup(); await mock.close(); }
});

test('unknown tool is an error, not a crash', async () => {
  const mock = await startMock([{ tool: { name: 'rm_rf', arguments: {} } }, { text: 'sorry' }]);
  const t = setup({ host: mock.url });
  try {
    const ev = await collect(t.engine.chat('x'));
    assert.equal(ev.find((e) => e.type === 'tool_end').ok, false);
    assert.equal(ev.at(-1).type, 'done');
  } finally { t.cleanup(); await mock.close(); }
});

test('error event when Ollama is down', async () => {
  const t = setup({ host: 'http://127.0.0.1:1' });
  try {
    const ev = await collect(t.engine.chat('hi'));
    assert.equal(ev.at(-1).type, 'error');
  } finally { t.cleanup(); }
});

test('schema-lite', () => {
  const s = { type: 'object', required: ['a'], properties: { a: { type: 'string', maxLength: 3 }, n: { type: 'integer', minimum: 1 }, e: { enum: ['x'] , type: 'string' } } };
  assert.ok(validate(s, { a: 'abc', n: 2, e: 'x' }).ok);
  assert.ok(!validate(s, {}).ok);
  assert.ok(!validate(s, { a: 'abcd' }).ok);
  assert.ok(!validate(s, { a: 'a', n: 1.5 }).ok);
  assert.ok(!validate(s, { a: 'a', e: 'y' }).ok);
  assert.ok(!validate(s, { a: 'a', zzz: 1 }).ok);
});

test('game mode pauses the agent and tools; log says denied', async () => {
  const mock = await startMock([{ tool: { name: 'open_app', arguments: { name: 'notepad' } } }, { text: 'done' }]);
  const t = setup({ host: mock.url });
  try {
    t.gameMode.set(true);
    const ev = await collect(t.engine.chat('open notepad'));
    assert.equal(ev[0].type, 'error');
    assert.equal(ev[0].code, 'game_mode');
    assert.equal(mock.requests.length, 0);
    const r = await t.engine.toolbox.call('open_app', { name: 'notepad' });
    assert.equal(r.ok, false);
    assert.equal(t.engine.log.read().at(-1).result, 'denied');
    assert.equal(t.platform.calls.length, 0);
  } finally { t.cleanup(); await mock.close(); }
});

test('actions.log format: exact keys, ISO offset time, no contents', async () => {
  const t = setup();
  try {
    await t.engine.toolbox.call('add_note', { title: 'Plan', text: 'SECRET-CONTENT-123' });
    await t.engine.toolbox.call('remember', { fact: 'my dog is Rex' });
    const raw = fs.readFileSync(path.join(t.data, 'actions.log'), 'utf8');
    assert.ok(!raw.includes('SECRET-CONTENT'));
    assert.ok(!raw.includes('Rex'));
    for (const l of raw.trim().split('\n')) {
      const o = JSON.parse(l);
      assert.deepEqual(Object.keys(o), ['time', 'action', 'target', 'brain', 'dry_run', 'result']);
      assert.match(o.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
      assert.equal(o.brain, 'local');
      assert.equal(o.result, 'ok');
    }
  } finally { t.cleanup(); }
});

test('dry run logs but changes nothing', async () => {
  const t = setup({ dryRun: true });
  try {
    const f = path.join(t.home, 'a.txt'); fs.writeFileSync(f, 'x');
    const r = await t.engine.toolbox.call('move_to_trash', { path: f });
    assert.equal(r.result.dry_run, true);
    assert.ok(fs.existsSync(f));
    const l = t.engine.log.read();
    assert.equal(l[0].dry_run, true);
    assert.equal(t.engine.log.journal().length, 0);
  } finally { t.cleanup(); }
});

test('move_to_trash is confined to allowed roots and undo restores', async () => {
  const t = setup();
  try {
    const f = path.join(t.home, 'old.txt'); fs.writeFileSync(f, 'keep me');
    const outside = path.join(t.root, 'outside.txt'); fs.writeFileSync(outside, 'x');
    assert.equal((await t.engine.toolbox.call('move_to_trash', { path: outside })).ok, false);
    assert.equal((await t.engine.toolbox.call('move_to_trash', { path: t.home })).ok, false);
    assert.equal((await t.engine.toolbox.call('move_to_trash', { path: f })).ok, true);
    assert.ok(!fs.existsSync(f));
    const u = await t.engine.undo(1);
    assert.equal(u[0].result, 'ok');
    assert.equal(fs.readFileSync(f, 'utf8'), 'keep me');
    assert.equal(t.engine.log.read().at(-1).action, 'undo_move_to_trash');
    assert.deepEqual(await t.engine.undo(1), []); // already undone
  } finally { t.cleanup(); }
});

test('undo of notes and memory, newest first, multiple at once', async () => {
  const t = setup();
  try {
    await t.engine.toolbox.call('add_note', { title: 'Todo', text: 'one' });
    await t.engine.toolbox.call('add_note', { title: 'Todo', text: 'two' });
    await t.engine.toolbox.call('remember', { fact: 'I like tea' });
    assert.equal((await t.engine.undo(3)).length, 3);
    assert.equal(t.engine.memory.list().length, 0);
    assert.ok(!fs.existsSync(path.join(t.data, 'notes', 'todo.md')));
  } finally { t.cleanup(); }
});

test('read tools: find_files, read_notes, frontmost_app, game_mode', async () => {
  const t = setup();
  try {
    fs.writeFileSync(path.join(t.home, 'tax-2025.pdf'), '');
    const f = await t.engine.toolbox.call('find_files', { query: 'tax' });
    assert.equal(f.result.files.length, 1);
    assert.equal((await t.engine.toolbox.call('find_files', { query: 'x', root: t.root })).ok, false);
    await t.engine.toolbox.call('add_note', { title: 'Ideas', text: 'build a robot' });
    assert.equal((await t.engine.toolbox.call('read_notes', { query: 'robot' })).result.matches.length, 1);
    assert.match((await t.engine.toolbox.call('read_notes', { name: 'ideas' })).result.text, /build a robot/);
    assert.equal((await t.engine.toolbox.call('frontmost_app', {})).result.app, 'Notepad');
    assert.equal((await t.engine.toolbox.call('game_mode', { action: 'on' })).ok, true);
    assert.equal((await t.engine.toolbox.call('game_mode', { action: 'status' })).ok, false); // paused
    await t.engine.undo(1); // user undo turns it back off
    assert.equal(t.gameMode.isOn(), false);
  } finally { t.cleanup(); }
});
