// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validate } = require('./schema');
const { ActionLog } = require('./actions');
const { insideRoots } = require('./platform/common');

/** Fallback stats when the dashboard sensors are not injected. */
function basicStats() {
  const total = os.totalmem();
  return { cpu_cores: os.cpus().length, ram_total_gb: +(total / 2 ** 30).toFixed(1), ram_free_gb: +(os.freemem() / 2 ** 30).toFixed(1), uptime_h: +(os.uptime() / 3600).toFixed(1), os: process.platform };
}

const S = (extra = {}) => ({ type: 'string', maxLength: 300, ...extra });

/**
 * Toolbox: registry + executor ("full auto + undo").
 * @param {object} o
 * @param {object} o.platform adapter (see platform/index.js)
 * @param {import('./notes').Notes} o.notes
 * @param {import('./memory').Memory} o.memory
 * @param {ActionLog} o.log
 * @param {string[]} o.roots folders the agent may search/trash in (default: home)
 * @param {{get:()=>object|Promise<object>}} [o.stats] dashboard sensor provider
 * @param {{isOn:()=>boolean,set:(on:boolean)=>void|Promise<void>}} [o.gameMode] isOn must be synchronous
 * @param {'local'|'cloud'} [o.brain]
 * @param {boolean} [o.dryRun]
 */
function createToolbox(o) {
  const { platform, notes, memory, log, stats, gameMode } = o;
  const roots = (o.roots && o.roots.length ? o.roots : [os.homedir()]).map((r) => path.resolve(r));
  const brain = o.brain || 'local';
  const memSource = brain === 'cloud' ? 'claude' : 'local';
  const state = { dryRun: !!o.dryRun };

  const tools = [
    {
      name: 'system_stats', description: 'Get CPU, GPU, RAM, temperatures, disk and battery readings.', mutating: false,
      parameters: { type: 'object', properties: {} },
      target: () => '-',
      run: async () => ({ result: await (stats ? stats.get() : basicStats()) }),
    },
    {
      name: 'add_note', description: 'Save a note (plain Markdown). Appends if the title already exists.', mutating: true,
      parameters: { type: 'object', required: ['title', 'text'], properties: { title: S({ minLength: 1, maxLength: 80 }), text: S({ minLength: 1, maxLength: 4000 }) } },
      target: (a) => `${a.title}`,
      run: async (a) => { const r = notes.add(a.title, a.text); return { result: { saved: r.name }, undo: r.undo, target: r.name }; },
    },
    {
      name: 'read_notes', description: 'List notes, search them, or read one by name.', mutating: false,
      parameters: { type: 'object', properties: { name: S(), query: S() } },
      target: (a) => a.name || a.query || '-',
      run: async (a) => {
        if (a.name) { const t = notes.read(a.name); return { result: t == null ? { error: 'not found' } : { name: a.name, text: t } }; }
        if (a.query) return { result: { matches: notes.search(a.query) } };
        return { result: { notes: notes.list().slice(0, 50) } };
      },
    },
    {
      name: 'remember', description: 'Remember a short fact about the user for later. Never passwords, keys or card numbers.', mutating: true,
      parameters: { type: 'object', required: ['fact'], properties: { fact: S({ minLength: 3, maxLength: 300 }) } },
      target: () => 'memory.md',
      run: async (a) => {
        const r = memory.add(a.fact, memSource);
        if (r.status === 'rejected') throw new Error(r.reason);
        return { result: { status: r.status, conflictsWith: r.conflictsWith || [] }, undo: r.undo };
      },
    },
    {
      name: 'open_app', description: 'Open an application by name (for example "Spotify" or "notepad").', mutating: true,
      parameters: { type: 'object', required: ['name'], properties: { name: S({ minLength: 1, maxLength: 80 }) } },
      target: (a) => a.name,
      run: async (a) => { const r = await platform.openApp(a.name); return { result: { opened: a.name }, undo: r && r.undo }; },
    },
    {
      name: 'open_file', description: 'Open a file or folder with its default app. Will not launch programs or scripts.', mutating: true,
      parameters: { type: 'object', required: ['path'], properties: { path: S({ minLength: 1 }) } },
      target: (a) => a.path,
      run: async (a) => {
        if (!fs.existsSync(a.path)) throw new Error('file not found');
        await platform.openFile(path.resolve(a.path));
        return { result: { opened: a.path } };
      },
    },
    {
      name: 'find_files', description: 'Search file and folder names (read-only). Returns paths.', mutating: false,
      parameters: { type: 'object', required: ['query'], properties: { query: S({ minLength: 1, maxLength: 80 }), root: S(), limit: { type: 'integer', minimum: 1, maximum: 50 } } },
      target: (a) => a.root || roots[0],
      run: async (a) => {
        const root = a.root ? path.resolve(a.root) : null;
        if (root && !roots.some((r) => root === r) && !insideRoots(root, roots)) throw new Error('folder is outside allowed locations');
        const r = await platform.findFiles({ roots: root ? [root] : roots, query: a.query, maxResults: a.limit || 30 });
        return { result: r };
      },
    },
    {
      name: 'move_to_trash', description: 'Move a file or folder to the Recycle Bin / Trash (never a permanent delete). Can be undone.', mutating: true,
      parameters: { type: 'object', required: ['path'], properties: { path: S({ minLength: 1 }) } },
      target: (a) => a.path,
      run: async (a) => {
        const p = path.resolve(a.path);
        if (!insideRoots(p, roots)) throw new Error('path is outside allowed locations');
        if (!fs.existsSync(p)) throw new Error('path not found');
        const r = await platform.trash.moveToTrash(p);
        return { result: { trashed: p }, undo: { kind: 'trash_restore', path: p, handle: r && r.handle } };
      },
    },
    {
      name: 'frontmost_app', description: 'Which app window is in front right now.', mutating: false,
      parameters: { type: 'object', properties: {} },
      target: () => '-',
      run: async () => ({ result: { app: await platform.frontmostApp() } }),
    },
    {
      name: 'game_mode', description: 'Check Game Mode status, or turn it on. (The AI cannot turn it off; the user does.)', mutating: true,
      parameters: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['status', 'on'] } } },
      target: (a) => a.action,
      run: async (a) => {
        if (!gameMode) throw new Error('Game Mode is not available here');
        if (a.action === 'status') return { result: { on: gameMode.isOn() }, readOnly: true };
        await gameMode.set(true);
        return { result: { on: true }, undo: { kind: 'game_mode', prev: false } };
      },
    },
  ];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const isPaused = () => !!(gameMode && gameMode.isOn());

  async function call(name, args) {
    const t = byName.get(name);
    if (!t) return { ok: false, error: `unknown tool: ${name}` };
    args = args && typeof args === 'object' ? args : {};
    const target = String(t.target(args) ?? '-').slice(0, 300);
    const rec = (result, undo, dry, tgt) => log.append({ action: name, target: tgt ?? target, brain, dry_run: !!dry, result }, undo);
    if (isPaused()) { rec('denied'); return { ok: false, error: 'Game Mode is on; actions are paused.' }; }
    const v = validate(t.parameters, args);
    if (!v.ok) { rec('error'); return { ok: false, error: `invalid input: ${v.errors.join('; ')}` }; }
    if (t.mutating && state.dryRun) { rec('ok', null, true); return { ok: true, result: { dry_run: true, would: `${name} ${target}` } }; }
    try {
      const r = await t.run(args);
      rec('ok', r.undo || null, false, r.target);
      return { ok: true, result: r.result };
    } catch (e) {
      rec('error');
      return { ok: false, error: String(e.message || e) };
    }
  }

  const undoHandlers = {
    trash_restore: (u) => platform.trash.restore(u.path, u.handle),
    note_append: (u) => notes.undoAdd(u),
    memory_line: (u) => memory.undoAdd(u),
    quit_app: (u) => platform.quitApp(u.name),
    game_mode: (u) => gameMode.set(u.prev),
  };

  return {
    definitions: () => tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    names: () => tools.map((t) => t.name),
    call,
    isPaused,
    setDryRun: (v) => { state.dryRun = !!v; },
    /** Undo the last n actions. Everything except re-enabling from Game Mode is refused while it is on. */
    async undo(n = 1) {
      if (isPaused()) {
        const handlers = { game_mode: undoHandlers.game_mode };
        return log.undo(n, handlers, brain);
      }
      return log.undo(n, undoHandlers, brain);
    },
  };
}
module.exports = { createToolbox, basicStats };
