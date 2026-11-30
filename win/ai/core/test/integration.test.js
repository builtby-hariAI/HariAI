// Built by Hari - MIT License
'use strict';
// Behaviour added while integrating the branches: undo_info, 30-day log cleanup, spoken vs typed prompts, ask-before-remembering,
// the game_mode tool against PC Manager's real shape, Stop cancelling queued tool calls, open_app resolution, memory storage layer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setup, collect } = require('./helpers/fixtures');
const { buildSystemPrompt } = require('../src/persona');
const { ActionLog } = require('../src/actions');
const { Memory } = require('../src/memory');
const { runAgent } = require('../src/agent');
const { resolveApp, isDenied, listInstalledApps } = require('../src/platform/apps');
const { createWinPlatform } = require('../src/platform/win');

test('actions.log accepts the optional undo_info field (string or small object), drops anything else', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'hari-ui-'));
  const log = new ActionLog(path.join(dir, 'actions.log'));
  log.append({ action: 'add_note', target: 'a', brain: 'local', dry_run: false, result: 'ok', undo_info: 'trash:/x/a.md' });
  log.append({ action: 'add_note', target: 'b', brain: 'local', dry_run: false, result: 'ok', undo_info: { kind: 'note', name: 'b.md' } });
  log.append({ action: 'add_note', target: 'c', brain: 'local', dry_run: false, result: 'ok', undo_info: [1, 2, 3] });
  // a line written by the Swift side
  fs.appendFileSync(log.logPath, JSON.stringify({ time: new Date().toISOString(), action: 'open_app', target: 'Notes', brain: 'local', dry_run: false, result: 'ok', undo_info: 'x'.repeat(900) }) + '\n');
  const rows = log.read(10);
  assert.equal(rows[0].undo_info, 'trash:/x/a.md');
  assert.deepEqual(rows[1].undo_info, { kind: 'note', name: 'b.md' });
  assert.equal('undo_info' in rows[2], false);
  assert.equal(rows[3].undo_info.length, 500, 'long strings are capped');
});

test('logs older than 30 days are deleted, newer ones kept', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'hari-prune-'));
  const log = new ActionLog(path.join(dir, 'actions.log'));
  const now = Date.parse('2026-11-30T12:00:00Z');
  const line = (iso, t) => JSON.stringify({ time: iso, action: 'add_note', target: t, brain: 'local', dry_run: false, result: 'ok' });
  fs.writeFileSync(log.logPath, [line('2026-09-01T00:00:00Z', 'old'), line('2026-11-05T00:00:00Z', 'edge-new'), line('2026-11-29T00:00:00Z', 'new')].join('\n') + '\n');
  assert.equal(log.prune(30, now), 1);
  assert.deepEqual(log.read(10).map((r) => r.target), ['edge-new', 'new']);
  assert.equal(log.prune(30, now), 0);
});

test('prompt: short when spoken, detailed when typed; personality profile is included but bounded', () => {
  const spoken = buildSystemPrompt({ name: 'Sam', spoken: true });
  const typed = buildSystemPrompt({ name: 'Sam', spoken: false });
  assert.match(spoken, /read aloud/);
  assert.match(typed, /typed/);
  assert.ok(!/read aloud/.test(typed));
  const withP = buildSystemPrompt({ name: 'Sam', personality: '## How I talk\n- dry humour' });
  assert.match(withP, /dry humour/);
  assert.ok(buildSystemPrompt({ name: 'Sam', personality: 'x'.repeat(50000) }).length < 8000);
});

test('engine.chat passes spoken through to the system prompt', async () => {
  const { startMock } = require('./helpers/mock-ollama');
  const mock = await startMock([{ text: 'ok' }, { text: 'ok' }]);
  const t = setup({ host: mock.url, personality: () => '- likes tea' });
  try {
    await collect(t.engine.chat('hi', [], undefined, { spoken: true }));
    await collect(t.engine.chat('hi', [], undefined, { spoken: false }));
    const sys = (r) => r.messages.find((m) => m.role === 'system').content;
    assert.match(sys(mock.requests[0]), /read aloud/);
    assert.match(sys(mock.requests[1]), /typed/);
    assert.match(sys(mock.requests[0]), /likes tea/);
  } finally { await mock.close(); t.cleanup(); }
});

test('remember asks first: yes saves, no does not, and the answer decides', async () => {
  const asked = [];
  let answer = true;
  const t = setup({ confirmMemory: async (fact) => { asked.push(fact); return answer; } });
  try {
    const yes = await t.engine.toolbox.call('remember', { fact: 'my dog is Rex' });
    assert.equal(yes.ok, true);
    assert.equal(yes.result.status, 'added');
    answer = false;
    const no = await t.engine.toolbox.call('remember', { fact: 'my cat is Tom' });
    assert.equal(no.result.status, 'declined');
    assert.deepEqual(asked, ['my dog is Rex', 'my cat is Tom']);
    assert.deepEqual(t.engine.memory.list().map((m) => m.fact), ['my dog is Rex']);
  } finally { t.cleanup(); }
});

test('Memory works through an injected storage layer (the app encrypts memory.md with it)', () => {
  const store = new Map();
  const io = { read: (f) => (store.has(f) ? store.get(f) : null), write: (f, t) => store.set(f, 'ENC:' + Buffer.from(t).toString('base64')) };
  const wrap = { read: (f) => { const v = io.read(f); return v === null ? null : Buffer.from(v.slice(4), 'base64').toString(); }, write: io.write };
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'hari-mem-'));
  const m = new Memory(path.join(dir, 'memory.md'), wrap);
  const r = m.add('my dog is Rex', 'owner');
  assert.equal(r.status, 'added');
  assert.equal(fs.existsSync(path.join(dir, 'memory.md')), false, 'nothing plain on disk');
  assert.deepEqual(m.list().map((x) => x.fact), ['my dog is Rex']);
  m.undoAdd(r.undo);
  assert.deepEqual(m.list(), []);
});

test('game_mode tool understands PC Manager\'s real shape {active, available} and turns it on with set(true)', async () => {
  let active = false; let setTo = null;
  const gm = { isOn: () => active, refresh: async () => ({ active, since: null, available: true }), set: async (v) => { setTo = v; active = v; } };
  const t = setup({ gameMode: gm });
  try {
    assert.deepEqual((await t.engine.toolbox.call('game_mode', { action: 'status' })).result, { on: false });
    assert.deepEqual((await t.engine.toolbox.call('game_mode', { action: 'on' })).result, { on: true });
    assert.equal(setTo, true);
    const paused = await t.engine.toolbox.call('game_mode', { action: 'status' }); // Game Mode on: the agent is paused and tools are denied
    assert.equal(paused.ok, false);
    assert.match(paused.error, /Game Mode/);
  } finally { t.cleanup(); }
  const t2 = setup({ gameMode: { isOn: () => false, refresh: async () => ({ active: false, since: null, available: false }), set: async () => {} } });
  try { assert.equal((await t2.engine.toolbox.call('game_mode', { action: 'status' })).result.status, 'unavailable'); } finally { t2.cleanup(); }
});

test('Stop cancels the queued tool calls; Game Mode turning on mid-turn stops the rest', async () => {
  const ran = [];
  const mkTool = (paused) => ({ isPaused: () => paused.v, definitions: () => [], call: async (n) => { ran.push(n); paused.after && paused.after(); return { ok: true, result: {} }; } });
  const brain = { chat: async function* () { yield { type: 'tool_calls', calls: [{ name: 'a', arguments: {} }, { name: 'b', arguments: {} }, { name: 'c', arguments: {} }] }; yield { type: 'done' }; } };
  const ac = new AbortController();
  const tb = mkTool({ v: false, after: () => ac.abort() });
  const ev = await collect(runAgent({ brain, toolbox: tb, messages: [{ role: 'user', content: 'x' }], signal: ac.signal }));
  assert.deepEqual(ran, ['a'], 'b and c were queued but never ran');
  assert.equal(ev.at(-1).stopped, true);

  ran.length = 0;
  const p = { v: false, after: () => { p.v = true; } };
  const ev2 = await collect(runAgent({ brain, toolbox: mkTool(p), messages: [{ role: 'user', content: 'x' }] }));
  assert.deepEqual(ran, ['a']);
  assert.equal(ev2.at(-1).code, 'game_mode');
});

test('open_app: shells, script hosts and anything with arguments are refused; names resolve only against installed apps', async () => {
  const apps = [{ name: 'Spotify', file: 'C:\\sm\\Spotify.lnk' }, { name: 'Notepad', file: 'C:\\sm\\Notepad.lnk' }, { name: 'Windows PowerShell', file: 'C:\\sm\\Windows PowerShell.lnk' },
    { name: 'Command Prompt', file: 'C:\\sm\\Command Prompt.lnk' }, { name: 'Visual Studio Code', file: 'C:\\sm\\Visual Studio Code.lnk' }, { name: 'Visual Studio Installer', file: 'C:\\sm\\vsi.lnk' }];
  for (const bad of ['powershell -enc AAAA', 'powershell', 'cmd', 'cmd.exe', 'pwsh', 'wscript', 'cscript.exe', 'mshta', 'rundll32', 'regsvr32', 'Windows PowerShell', 'Command Prompt',
    'shutdown -s -t 0', 'taskkill -f -im explorer.exe', 'C:\\Windows\\System32\\cmd.exe', 'notepad & calc', '..\\evil', 'spotify "x"', '']) {
    assert.throws(() => resolveApp(bad, apps), undefined, bad);
  }
  assert.equal(resolveApp('spotify', apps).file, 'C:\\sm\\Spotify.lnk');
  assert.equal(resolveApp('Visual Studio Code', apps).name, 'Visual Studio Code');
  assert.throws(() => resolveApp('visual studio', apps), /more than one/);
  assert.throws(() => resolveApp('not installed anywhere', apps), /no installed app/);
  assert.equal(isDenied('mshta.exe'), true);

  const launched = [];
  const win = createWinPlatform({ listApps: () => apps, launch: async (file) => { launched.push(file); } });
  await win.openApp('spotify');
  assert.deepEqual(launched, ['C:\\sm\\Spotify.lnk'], 'only the resolved shortcut is launched, never model text');
  await assert.rejects(win.openApp('powershell -enc AAAA'));
  assert.equal(launched.length, 1);
});

test('installed apps come from Start Menu shortcuts only', () => {
  const tree = { r: [{ name: 'Spotify.lnk', f: true }, { name: 'Tools', d: true }, { name: 'readme.txt', f: true }], 'r/Tools': [{ name: 'Notepad.lnk', f: true }] };
  const readdir = (dir) => (tree[dir.replace(/\\/g, '/')] || []).map((e) => ({ name: e.name, isDirectory: () => !!e.d, isSymbolicLink: () => false }));
  const apps = listInstalledApps({ roots: ['r'], readdir });
  assert.deepEqual(apps.map((a) => a.name).sort(), ['Notepad', 'Spotify']);
});
