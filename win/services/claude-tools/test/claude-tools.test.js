// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setup } = require('../../../ai/core/test/helpers/fixtures');
const { ClaudeCliBrain } = require('../../../electron/brains');
const { createClaudeTools } = require('../index');
const { connectBridge } = require('../broker');

const FAKE = path.join(__dirname, 'fake-claude.js');

/** A whole rig: engine (cloud brain) + tools + a ClaudeCliBrain whose "claude" is the fake. */
function rig({ answer = true, confirmMs = 2000, origin } = {}) {
  const s = setup({ brain: { name: 'cloud', chat: async function* () { /* unused */ } } });
  const asks = [];
  const confirm = async (info) => { asks.push(info); return typeof answer === 'function' ? answer(info) : answer; };
  const dir = path.join(s.root, 'mcp');
  const tools = createClaudeTools({ toolbox: s.engine.toolbox, confirm, confirmMs, dir, nodeEnv: {} });
  const seen = []; const configs = [];
  const brain = new ClaudeCliBrain({
    spawn: (bin, args, o) => { seen.push(args); configs.push(JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8'))); return spawn(process.execPath, [FAKE, ...args], o); },
    cwd: s.root, tools,
  });
  async function run(calls) {
    const out = [];
    for await (const ev of brain.chat({ messages: [{ role: 'user', content: JSON.stringify({ calls }) }], origin })) if (ev.type === 'token') out.push(JSON.parse(ev.text));
    return out;
  }
  return { ...s, asks, tools, seen, configs, run, cleanup: async () => { await tools.stop(); s.cleanup(); } };
}
const byCall = (out, name) => out.find((o) => o.call === name);

test('a read-only tool runs with no question', async () => {
  const r = rig(); try {
    const out = await r.run([{ name: 'system_stats', args: {} }]);
    assert.ok(out[0].listed.includes('system_stats') && out[0].listed.includes('add_note'));
    assert.equal(byCall(out, 'system_stats').error, false);
    assert.equal(r.asks.length, 0);
    assert.ok(r.engine.actions(5).some((a) => a.action === 'system_stats'));
  } finally { await r.cleanup(); }
});

test('a changing tool waits for yes, is logged as cloud, and can be undone', async () => {
  const r = rig(); try {
    const out = await r.run([{ name: 'add_note', args: { title: 'Plan', text: 'milk' } }, { name: 'open_app', args: { name: 'notepad' } }]);
    assert.equal(byCall(out, 'add_note').error, false);
    assert.equal(byCall(out, 'open_app').error, false);
    assert.equal(r.asks.length, 2);
    assert.equal(r.asks[0].remote, false);
    assert.ok(r.platform.calls.some((c) => c[0] === 'openApp' && c[1] === 'notepad'));
    const logged = fs.readFileSync(path.join(r.data, 'actions.log'), 'utf8');
    assert.match(logged, /"action":"add_note".*"brain":"cloud"/);
    assert.ok(r.engine.undoList().some((u) => u.action === 'add_note'));
    assert.equal((await r.engine.toolbox.call('read_notes', { name: 'Plan' })).result.name, 'Plan');
    await r.engine.undo(2);
    const left = await r.engine.toolbox.call('read_notes', { name: 'Plan' });
    assert.equal(left.result.error, 'not found');
  } finally { await r.cleanup(); }
});

test('"no" and a missing answer are refusals and change nothing', async () => {
  for (const mode of ['no', 'timeout']) {
    const r = rig({ answer: mode === 'no' ? false : () => new Promise(() => {}), confirmMs: 80 }); try {
      const out = await r.run([{ name: 'add_note', args: { title: 'X', text: 'secret' } }]);
      const c = byCall(out, 'add_note');
      assert.equal(c.error, true); assert.match(c.text, /said no/);
      assert.equal((await r.engine.toolbox.call('read_notes', { name: 'X' })).result.error, 'not found');
    } finally { await r.cleanup(); }
  }
});

test('unknown tools (shell, file write) and bad input are refused without a question', async () => {
  const r = rig(); try {
    const out = await r.run([{ name: 'run_shell', args: { cmd: 'dir' } }, { name: 'write_file', args: { path: 'a', text: 'b' } }, { name: 'add_note', args: { title: '' } }, { method: 'resources/list' }]);
    assert.equal(byCall(out, 'run_shell').error, true); assert.match(byCall(out, 'run_shell').text, /unknown tool/);
    assert.match(byCall(out, 'write_file').text, /unknown tool/);
    assert.match(byCall(out, 'add_note').text, /invalid input/);
    assert.equal(byCall(out, 'resources/list').error, true);
    assert.equal(r.asks.length, 0);
    assert.ok(!out[0].listed.some((n) => /shell|write_file|exec/.test(n)));
  } finally { await r.cleanup(); }
});

test('text from another device cannot change anything without a yes on this PC', async () => {
  const r = rig({ answer: false, origin: 'remote' }); try {
    const out = await r.run([{ name: 'system_stats', args: {} }, { name: 'remember', args: { fact: 'likes tea' } }, { name: 'send_file', args: { paths: ['a'], device: 'p' } }]);
    assert.equal(byCall(out, 'system_stats').error, false);          // read-only is fine
    assert.equal(byCall(out, 'remember').error, true);
    assert.equal(byCall(out, 'send_file').error, true);
    assert.equal(r.asks.length, 2); assert.ok(r.asks.every((a) => a.remote === true)); // even self-confirming tools ask on this PC
    assert.equal(r.engine.memory.list().length, 0);
  } finally { await r.cleanup(); }
});

test('Game Mode: read-only tools work, changing tools are refused before any question', async () => {
  const r = rig(); try {
    r.gameMode.set(true);
    const out = await r.run([{ name: 'add_note', args: { title: 'A', text: 'b' } }, { name: 'system_stats', args: {} }]);
    assert.match(byCall(out, 'add_note').text, /Game Mode/);
    assert.equal(byCall(out, 'add_note').error, true);
    assert.equal(byCall(out, 'system_stats').error, false); // read-only still works in Game Mode
    assert.equal(r.asks.length, 0);
  } finally { await r.cleanup(); }
});

test('the CLI gets only our strict MCP config and no user settings', async () => {
  const r = rig(); try {
    await r.run([]);
    const a = r.seen[0];
    assert.ok(a.includes('--strict-mcp-config'));
    assert.ok(a.includes('--mcp-config'));
    assert.ok(!a.includes('--settings'));
    assert.equal(a[a.indexOf('--setting-sources') + 1], '');
    assert.ok(a.includes('--disable-slash-commands'));
    assert.equal(a[a.indexOf('--tools') + 1], '');
    const allowed = a[a.indexOf('--allowedTools') + 1].split(',');
    assert.ok(allowed.length >= 12 && allowed.every((n) => n.startsWith('mcp__hariai__')));
    assert.deepEqual(Object.keys(r.configs[0].mcpServers), ['hariai']);
    assert.ok(!a.some((x) => /api[-_]?key/i.test(x)));
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(fs.readdirSync(path.join(r.root, 'mcp')).length, 0, 'the per-request config is removed afterwards');
  } finally { await r.cleanup(); }
});

test('a made-up token cannot connect to the bridge', async () => {
  const r = rig(); try {
    const port = await r.tools.broker.start();
    const b = connectBridge({ port, token: 'nope' });
    await assert.rejects(b.list(), /closed|ECONN|reset/i);
  } finally { await r.cleanup(); }
});
