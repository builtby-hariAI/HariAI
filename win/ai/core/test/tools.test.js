// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setup } = require('./helpers/fixtures');
const { checkPath, defaultRoots } = require('../src/safepath');
const { createPcManagerGameMode } = require('../src/pcmanager');
const { createWinPlatform } = require('../src/platform/win');
const { createEngine } = require('../src/engine');

const mockNearby = (peers = [{ id: 'p1', name: 'Hari Phone', kind: 'phone' }]) => {
  const sent = [];
  return { sent, listPeers: async () => peers, send: async (files, peer) => { sent.push({ files, peer }); return { sent: files.length }; } };
};
const T = (t, n, a) => t.engine.toolbox.call(n, a);

test('path checks: allowlist, system dirs, device/UNC paths, links', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-sp-'));
  try {
    const f = path.join(root, 'a.txt'); fs.writeFileSync(f, 'x');
    assert.equal(checkPath(f, [root]), f);
    assert.throws(() => checkPath(root, [root]), /allowed folder itself/);
    assert.equal(checkPath(root, [root], { allowRoot: true }), root);
    assert.throws(() => checkPath(path.join(root, '..', 'x.txt'), [root]), /outside/);
    assert.throws(() => checkPath('\\\\server\\share\\x', [root]), /network|outside/);
    assert.throws(() => checkPath('\\\\?\\C:\\Windows\\x', [root]), /network|device/);
    assert.throws(() => checkPath(path.join(root, 'a\0.txt'), [root]), /not valid/);
    assert.throws(() => checkPath('', [root]), /empty/);
    assert.throws(() => checkPath(path.join(root, '.ssh', 'id_rsa'), [root]), /off limits/);
    assert.throws(() => checkPath(path.join(root, 'AppData', 'x'), [root]), /off limits/);
    assert.throws(() => checkPath('C:\\Windows\\System32\\cmd.exe', [root]), /outside/);
    // a root that is itself a system dir does not unlock it
    if (process.env.SystemRoot) assert.throws(() => checkPath(path.join(process.env.SystemRoot, 'x'), [process.env.SystemRoot]), /off limits/);
    try {
      const link = path.join(root, 'lnk'); fs.symlinkSync(f, link);
      assert.throws(() => checkPath(link, [root]), /links/);
    } catch (e) { if (e.code !== 'EPERM') throw e; }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('default roots are user folders, never the whole home or system', () => {
  for (const r of defaultRoots()) assert.ok(/(Documents|Downloads|Desktop|Pictures|Music|Videos)$/.test(r));
});

test('open_file: inside roots only, never programs or scripts', async () => {
  const t = setup();
  try {
    fs.writeFileSync(path.join(t.home, 'ok.txt'), '');
    fs.writeFileSync(path.join(t.home, 'run.bat'), '');
    fs.writeFileSync(path.join(t.root, 'out.txt'), '');
    assert.equal((await T(t, 'open_file', { path: path.join(t.home, 'ok.txt') })).ok, true);
    assert.equal((await T(t, 'open_file', { path: path.join(t.home, 'run.bat') })).ok, false);
    assert.equal((await T(t, 'open_file', { path: path.join(t.root, 'out.txt') })).ok, false);
    assert.equal((await T(t, 'open_file', { path: path.join(t.home, 'missing.txt') })).ok, false);
    assert.equal(t.platform.calls.filter((c) => c[0] === 'openFile').length, 1);
  } finally { t.cleanup(); }
});

test('move_to_trash: refuses system paths, huge folders, and runs dry without touching', async () => {
  const t = setup({ limits: { trashEntries: 5 } });
  try {
    assert.equal((await T(t, 'move_to_trash', { path: 'C:\\Windows\\notepad.exe' })).ok, false);
    const big = path.join(t.home, 'big'); fs.mkdirSync(big);
    for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(big, `f${i}`), 'x');
    const r = await T(t, 'move_to_trash', { path: big });
    assert.equal(r.ok, false); assert.match(r.error, /too big/);
    assert.ok(fs.existsSync(big));
    t.engine.setDryRun(true);
    const d = await T(t, 'move_to_trash', { path: path.join(t.home, 'nope') });
    assert.equal(d.ok, false); // dry run still validates
  } finally { t.cleanup(); }
});

test('input limits and per-minute change cap', async () => {
  const t = setup({ limits: { mutationsPerMinute: 3, argBytes: 500 } });
  try {
    assert.match((await T(t, 'add_note', { title: 'x', text: 'y'.repeat(300) + 'z'.repeat(300) })).error, /too large|too long/);
    for (let i = 0; i < 3; i++) assert.equal((await T(t, 'add_note', { title: `n${i}`, text: 'a' })).ok, true);
    const r = await T(t, 'add_note', { title: 'n4', text: 'a' });
    assert.equal(r.ok, false); assert.match(r.error, /too many/);
    assert.equal(t.engine.log.read().at(-1).result, 'denied');
  } finally { t.cleanup(); }
});

test('list_devices and send_file through the Nearby interface (mock)', async () => {
  const nearby = mockNearby();
  const t = setup({ nearby, confirmSend: async () => true });
  try {
    const f = path.join(t.home, 'photo.jpg'); fs.writeFileSync(f, 'img');
    const d = await T(t, 'list_devices', {});
    assert.deepEqual(d.result.devices, [{ id: 'p1', name: 'Hari Phone', kind: 'phone' }]);
    const r = await T(t, 'send_file', { paths: [f], device: 'hari phone' });
    assert.equal(r.ok, true); assert.equal(r.result.sent, 1);
    assert.equal(nearby.sent[0].peer.id, 'p1');
    assert.equal(nearby.sent[0].files[0].name, 'photo.jpg');
    // unknown device, outside file, folder, duplicates, executables-in-allowed-folder still file but outside is refused
    assert.equal((await T(t, 'send_file', { paths: [f], device: 'Stranger' })).ok, false);
    const out = path.join(t.root, 'secret.txt'); fs.writeFileSync(out, 's');
    assert.equal((await T(t, 'send_file', { paths: [out], device: 'p1' })).ok, false);
    assert.equal((await T(t, 'send_file', { paths: [t.home], device: 'p1' })).ok, false);
    assert.equal((await T(t, 'send_file', { paths: [f, f], device: 'p1' })).ok, false);
    assert.equal((await T(t, 'send_file', { paths: [], device: 'p1' })).ok, false);
    assert.equal(nearby.sent.length, 1);
    // dry run sends nothing
    t.engine.setDryRun(true);
    assert.equal((await T(t, 'send_file', { paths: [f], device: 'p1' })).result.dry_run, true);
    assert.equal(nearby.sent.length, 1);
    // sends are logged but not undoable
    assert.ok(!t.engine.undoList().some((u) => u.action === 'send_file'));
    assert.ok(t.engine.log.read().some((l) => l.action === 'send_file' && l.result === 'ok'));
  } finally { t.cleanup(); }
});

test('send_file and list_devices say unavailable without Nearby share', async () => {
  const t = setup();
  try {
    const f = path.join(t.home, 'a.txt'); fs.writeFileSync(f, 'x');
    assert.equal((await T(t, 'list_devices', {})).result.status, 'unavailable');
    assert.equal((await T(t, 'send_file', { paths: [f], device: 'x' })).result.status, 'unavailable');
  } finally { t.cleanup(); }
});

function fakePcManager({ active = false, pid = process.pid } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-pcm-'));
  const token = 'a'.repeat(64);
  fs.writeFileSync(path.join(dir, 'token'), token + '\n');
  fs.writeFileSync(path.join(dir, 'api.json'), JSON.stringify({ apiVersion: 1, host: '127.0.0.1', port: 51234, tokenPath: path.join(dir, 'token'), pid }));
  const state = { active, calls: [] };
  const fetch = async (url, init) => {
    state.calls.push({ url, method: init.method, auth: init.headers.Authorization });
    if (init.method === 'POST') state.active = JSON.parse(init.body).active;
    return { ok: true, json: async () => ({ active: state.active }) };
  };
  return { dir, state, discoveryPath: path.join(dir, 'api.json'), fetch, token };
}

test('game_mode is unavailable when PC Manager has no discovery file', async () => {
  const t = setup({ gameMode: null, pcManager: { discoveryPath: path.join(os.tmpdir(), 'no-such-hari', 'api.json') } });
  try {
    const r = await T(t, 'game_mode', { action: 'status' });
    assert.equal(r.ok, true); assert.equal(r.result.status, 'unavailable');
    assert.equal((await T(t, 'game_mode', { action: 'on' })).result.status, 'unavailable');
    assert.equal((await T(t, 'add_note', { title: 'x', text: 'still works' })).ok, true); // not paused
  } finally { t.cleanup(); }
});

test('game_mode through PC Manager discovery file; on is undoable; loopback + token only', async () => {
  const pcm = fakePcManager();
  const t = setup({ gameMode: null, pcManager: { discoveryPath: pcm.discoveryPath, fetch: pcm.fetch } });
  try {
    assert.equal((await T(t, 'game_mode', { action: 'status' })).result.on, false);
    assert.equal((await T(t, 'game_mode', { action: 'on' })).result.on, true);
    assert.equal(pcm.state.active, true);
    assert.ok(pcm.state.calls.every((c) => c.url.startsWith('http://127.0.0.1:51234/v1/game_mode') && c.auth === `Bearer ${pcm.token}`));
    assert.equal(t.engine.gameMode.isOn(), true);
    assert.equal((await T(t, 'add_note', { title: 'x', text: 'y' })).ok, false); // paused
    const u = await t.engine.undo(1);
    assert.equal(u[0].result, 'ok');
    assert.equal(pcm.state.active, false);
  } finally { t.cleanup(); fs.rmSync(pcm.dir, { recursive: true, force: true }); }
});

test('PC Manager discovery: non-loopback host, stale pid, bad port are ignored', async () => {
  for (const patch of [{ host: '10.0.0.5' }, { port: 99999 }, { pid: 2 ** 22 + 12345 }]) {
    const pcm = fakePcManager();
    try {
      const d = JSON.parse(fs.readFileSync(pcm.discoveryPath, 'utf8'));
      fs.writeFileSync(pcm.discoveryPath, JSON.stringify({ ...d, ...patch }));
      const gm = createPcManagerGameMode({ discoveryPath: pcm.discoveryPath, fetch: pcm.fetch });
      assert.equal((await gm.refresh()).available, false);
      assert.equal(pcm.state.calls.length, 0);
    } finally { fs.rmSync(pcm.dir, { recursive: true, force: true }); }
  }
});

test('note undo survives later appends; refuses when our text was edited', async () => {
  const t = setup();
  try {
    await T(t, 'add_note', { title: 'Todo', text: 'one' });
    await T(t, 'add_note', { title: 'Todo', text: 'two' });
    await T(t, 'add_note', { title: 'Todo', text: 'three' });
    const list = t.engine.undoList();
    const two = list.find((u) => u.action === 'add_note' && u.target === 'todo.md' && list.indexOf(u) === 1);
    const r = await t.engine.undo(1, [two.id]); // undo the middle one only
    assert.equal(r[0].result, 'ok');
    const txt = fs.readFileSync(path.join(t.data, 'notes', 'todo.md'), 'utf8');
    assert.ok(txt.includes('one') && txt.includes('three') && !txt.includes('two'));
    // edit "three" by hand, then undo of "three" must refuse
    fs.writeFileSync(path.join(t.data, 'notes', 'todo.md'), txt.replace('three', 'THREE'));
    const bad = await t.engine.undo(1);
    assert.equal(bad[0].result, 'error'); assert.match(bad[0].message, /changed/);
    assert.ok(t.engine.undoList().some((u) => !u.undone)); // still listed
  } finally { t.cleanup(); }
});

test('memory undo finds its line even after newer facts were added', async () => {
  const t = setup();
  try {
    await T(t, 'remember', { fact: 'I like tea' });
    t.engine.memory.add('I like jazz', 'owner'); // not through the toolbox: no undo row
    const r = await t.engine.undo(1);
    assert.equal(r[0].result, 'ok');
    assert.deepEqual(t.engine.memory.list().map((m) => m.fact), ['I like jazz']);
  } finally { t.cleanup(); }
});

test('undo list: last 20 with descriptions, by-id undo, actions panel data', async () => {
  const t = setup();
  try {
    for (let i = 0; i < 25; i++) await T(t, 'remember', { fact: `fact number ${i} here` });
    const f = path.join(t.home, 'old.txt'); fs.writeFileSync(f, 'x');
    await T(t, 'move_to_trash', { path: f });
    const list = t.engine.undoList();
    assert.equal(list.length, 20);
    assert.equal(list[0].description, 'Moved "old.txt" to the Recycle Bin');
    assert.equal(list[1].description, 'Remembered a fact');
    assert.ok(list.every((u) => u.id && !u.undone));
    const acts = t.engine.actions(20);
    assert.equal(acts.length, 20);
    assert.equal(acts[0].undoable, true);
    assert.equal(acts[0].id, list[0].id);
    t.engine.setDryRun(true);
    await T(t, 'move_to_trash', { path: path.join(t.home, 'nothing') });
    assert.equal(t.engine.actions(1)[0].undoable, false);
    t.engine.setDryRun(false);
    const r = await t.engine.undo(1, [list[0].id]);
    assert.equal(r[0].description, 'Moved "old.txt" to the Recycle Bin');
    assert.ok(fs.existsSync(f));
    assert.equal(t.engine.undoList().find((u) => u.id === list[0].id).undone, true);
    assert.deepEqual(await t.engine.undo(1, [list[0].id]), []); // cannot undo twice
  } finally { t.cleanup(); }
});

test('trash undo: refuses to overwrite, reports failure, keeps the row', async () => {
  const t = setup();
  try {
    const f = path.join(t.home, 'doc.txt'); fs.writeFileSync(f, 'original');
    await T(t, 'move_to_trash', { path: f });
    fs.writeFileSync(f, 'new file with same name');
    const r = await t.engine.undo(1);
    assert.equal(r[0].result, 'error'); assert.match(r[0].message, /already exists/);
    assert.equal(fs.readFileSync(f, 'utf8'), 'new file with same name');
    fs.unlinkSync(f);
    assert.equal((await t.engine.undo(1))[0].result, 'ok');
    assert.equal(fs.readFileSync(f, 'utf8'), 'original');
  } finally { t.cleanup(); }
});

test('damaged log and journal lines do not break undo or the panel', async () => {
  const t = setup();
  try {
    await T(t, 'remember', { fact: 'I like tea' });
    fs.appendFileSync(path.join(t.data, 'actions.log'), 'not json\n');
    fs.appendFileSync(path.join(t.data, 'actions.undo.jsonl'), '{broken\n');
    assert.equal(t.engine.undoList().length, 1);
    assert.ok(Array.isArray(t.engine.actions()));
    assert.equal((await t.engine.undo(1))[0].result, 'ok');
  } finally { t.cleanup(); }
});

test('no shell tool exists and tool names match CONVENTIONS plus the new ones', () => {
  const t = setup();
  try {
    const names = t.engine.toolbox.names();
    for (const n of ['system_stats', 'add_note', 'read_notes', 'remember', 'open_app', 'open_file', 'find_files', 'move_to_trash', 'frontmost_app', 'game_mode', 'send_file', 'list_devices']) assert.ok(names.includes(n), n);
    assert.ok(!names.some((n) => /shell|exec|run|cmd|powershell|delete|rm/.test(n)));
  } finally { t.cleanup(); }
});

// Real Recycle Bin: only on Windows, only on a temp file this test creates.
test('real Recycle Bin restore by original path (temp file)', { skip: process.platform !== 'win32' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-real-'));
  const data = path.join(root, 'data');
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  const engine = createEngine({ dataDir: data, roots: [home], model: 'x:1b', gameMode: { isOn: () => false, set() {} }, platform: createWinPlatform() });
  const f = path.join(home, `hari-undo-test-${process.pid}.txt`);
  fs.writeFileSync(f, 'recycle me');
  try {
    const r = await engine.toolbox.call('move_to_trash', { path: f });
    assert.equal(r.ok, true, r.error);
    assert.ok(!fs.existsSync(f));
    const u = await engine.undo(1);
    assert.equal(u[0].result, 'ok', u[0].message);
    assert.equal(fs.readFileSync(f, 'utf8'), 'recycle me');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- agent-safety additions: annotations, real-path checks (junctions), undo recorded before acting ----
const junction = (target, link) => { try { fs.symlinkSync(target, link, 'junction'); return true; } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') return false; throw e; } };

test('every tool carries annotations (read-only / changes files / opens app / network) and they agree with "mutating"', () => {
  const t = setup();
  try {
    const ann = t.engine.toolbox.annotations();
    assert.deepEqual(Object.keys(ann).sort(), t.engine.toolbox.names().sort());
    for (const [n, a] of Object.entries(ann)) {
      assert.ok(a.readOnly || a.changesFiles || a.opensApp || a.network || a.changesSettings, `${n} has no annotation`);
      if (a.readOnly) assert.ok(!a.changesFiles && !a.opensApp && !a.network && !a.changesSettings, `${n}: read-only must not also change things`);
    }
    for (const n of ['system_stats', 'read_notes', 'find_files', 'frontmost_app', 'list_devices']) assert.equal(ann[n].readOnly, true, n);
    assert.equal(ann.move_to_trash.changesFiles, true); assert.equal(ann.open_app.opensApp, true); assert.equal(ann.send_file.network, true);
  } finally { t.cleanup(); }
});

test('a junction inside an allowed folder that points OUTSIDE it is refused (existing file, new file, folder itself)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-jn-'));
  try {
    const home = path.join(root, 'home'); const outside = path.join(root, 'outside');
    fs.mkdirSync(home); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.txt'), 's');
    if (!junction(outside, path.join(home, 'jn'))) return; // junctions not creatable here
    assert.throws(() => checkPath(path.join(home, 'jn'), [home]), /links/);
    assert.throws(() => checkPath(path.join(home, 'jn', 'secret.txt'), [home], { mustExist: true }), /links/);
    assert.throws(() => checkPath(path.join(home, 'jn', 'new.txt'), [home]), /links/, 'a file that does not exist yet, below a junction');
    assert.throws(() => checkPath(path.join(home, 'jn', 'sub', 'new.txt'), [home]), /links/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an allowed root that is itself reached through a junction (C:\Developer -> G:\) still works, and the real path is what is checked', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-jr-'));
  try {
    const realDir = path.join(base, 'real'); fs.mkdirSync(path.join(realDir, 'docs'), { recursive: true }); fs.writeFileSync(path.join(realDir, 'docs', 'a.txt'), 'x');
    const alias = path.join(base, 'alias');
    if (!junction(realDir, alias)) return;
    const root = path.join(alias, 'docs');
    assert.equal(checkPath(path.join(root, 'a.txt'), [root], { mustExist: true }), path.join(root, 'a.txt'));
    assert.equal(checkPath(path.join(root, 'new.txt'), [root]), path.join(root, 'new.txt'));
    assert.throws(() => checkPath(path.join(root, '..', 'x.txt'), [root]), /outside/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('a junction to a system or credential folder is refused, and the tools say no (trash, open, find, send)', async () => {
  const t = setup();
  try {
    const sys = process.env.SystemRoot || os.tmpdir();
    const ssh = path.join(t.root, 'cred', '.ssh'); fs.mkdirSync(ssh, { recursive: true }); fs.writeFileSync(path.join(ssh, 'id'), 'k');
    if (!junction(sys, path.join(t.home, 'sys'))) return;
    junction(path.join(t.root, 'cred'), path.join(t.home, 'cred'));
    assert.throws(() => checkPath(path.join(t.home, 'sys', 'notepad.exe'), [t.home]), /links|system|outside/);
    for (const p of [path.join(t.home, 'sys'), path.join(t.home, 'sys', 'notepad.exe'), path.join(t.home, 'cred', '.ssh', 'id')]) {
      assert.equal((await T(t, 'move_to_trash', { path: p })).ok, false, p);
      assert.equal((await T(t, 'open_file', { path: p })).ok, false, p);
      assert.equal((await T(t, 'find_files', { query: 'a', root: p })).ok, false, p);
    }
    assert.equal(t.platform.calls.filter((c) => c[0] === 'openFile').length, 0);
    assert.ok(fs.existsSync(path.join(ssh, 'id')), 'nothing was touched through the junction');
  } finally { t.cleanup(); }
});

test('undo info is written BEFORE the action runs; a failed action leaves no row; a finished one has the real handle', async () => {
  const t = setup();
  try {
    const f = path.join(t.home, 'doomed.txt'); fs.writeFileSync(f, 'x');
    const seen = [];
    const real = t.platform.trash.moveToTrash;
    t.platform.trash.moveToTrash = async (p) => { seen.push(t.engine.log.journal().map((r) => ({ kind: r.undo.kind, pending: !!r.undo.pending, path: r.undo.path }))); return real(p); };
    assert.equal((await T(t, 'move_to_trash', { path: f })).ok, true);
    assert.deepEqual(seen[0], [{ kind: 'trash_restore', pending: true, path: f }], 'journal row existed while the file was still being moved');
    const row = t.engine.log.journal().at(-1);
    assert.ok(row.undo.handle && !row.undo.pending, 'settled with the real Recycle Bin handle');
    assert.equal(t.engine.log.recent(5)[0].id, row.id, 'the Actions panel still pairs the log line with its undo row');
    // failure: no row left behind
    const g = path.join(t.home, 'stays.txt'); fs.writeFileSync(g, 'y');
    t.platform.trash.moveToTrash = async () => { throw new Error('disk busy'); };
    assert.equal((await T(t, 'move_to_trash', { path: g })).ok, false);
    assert.equal(t.engine.log.journal().length, 1);
    // crash simulation: a pending row whose file never moved is a harmless no-op on undo
    const id = t.engine.log.begin({ action: 'move_to_trash', target: g }, { kind: 'trash_restore', path: g, handle: null });
    const r = await t.engine.toolbox.undo(1, [id]);
    assert.equal(r[0].result, 'ok'); assert.ok(fs.existsSync(g));
  } finally { t.cleanup(); }
});

test('send_file shows a confirm card (file name, size, device) and only sends on an explicit yes; every answer is logged', async () => {
  const nearby = mockNearby(); const cards = []; let answer = true;
  const t = setup({ nearby, confirmSend: async (info) => { cards.push(info); return answer; } });
  try {
    const f = path.join(t.home, 'photo.jpg'); fs.writeFileSync(f, 'imgdata');
    const yes = await T(t, 'send_file', { paths: [f], device: 'hari phone' });
    assert.equal(yes.ok, true); assert.equal(nearby.sent.length, 1);
    assert.deepEqual(cards[0], { files: [{ name: 'photo.jpg', size: 7 }], device: 'Hari Phone' });
    answer = false;
    const no = await T(t, 'send_file', { paths: [f], device: 'p1' });
    assert.equal(no.ok, false); assert.equal(no.result.status, 'declined'); assert.equal(nearby.sent.length, 1, 'declined: nothing sent');
    for (const bad of [undefined, 'yes', 1, {}, null]) { answer = bad; assert.equal((await T(t, 'send_file', { paths: [f], device: 'p1' })).ok, false); }
    assert.equal(nearby.sent.length, 1, 'only a real true sends');
    const log = t.engine.log.read().filter((l) => l.action === 'send_file');
    assert.deepEqual(log.map((l) => l.result), ['ok', 'denied', 'denied', 'denied', 'denied', 'denied', 'denied']);
    assert.ok(log.every((l) => /1 file\(s\) to /.test(l.target)));
    assert.equal(cards.length, 7, 'asked every time, no remembered approval');
  } finally { t.cleanup(); }
});

test('send_file with no way to ask, or a confirm that throws or never answers in time, sends nothing', async () => {
  const nearby = mockNearby();
  const none = setup({ nearby });
  const boom = setup({ nearby, confirmSend: async () => { throw new Error('window closed'); } });
  const slow = setup({ nearby, limits: { confirmMs: 30 }, confirmSend: () => new Promise(() => {}) });
  try {
    for (const t of [none, boom, slow]) {
      const f = path.join(t.home, 'a.txt'); fs.writeFileSync(f, 'x');
      assert.equal((await T(t, 'send_file', { paths: [f], device: 'p1' })).ok, false);
    }
    assert.equal(nearby.sent.length, 0);
    assert.ok(none.engine.log.read().some((l) => l.action === 'send_file' && l.result === 'error'));
  } finally { none.cleanup(); boom.cleanup(); slow.cleanup(); }
});