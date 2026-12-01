// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validate } = require('./schema');
const { RUNNABLE } = require('./platform/common');
const { defaultRoots, checkPath, measure, withTimeout } = require('./safepath');

/** Fallback stats when the dashboard sensors are not injected. */
function basicStats() {
  const total = os.totalmem();
  return { cpu_cores: os.cpus().length, ram_total_gb: +(total / 2 ** 30).toFixed(1), ram_free_gb: +(os.freemem() / 2 ** 30).toFixed(1), uptime_h: +(os.uptime() / 3600).toFixed(1), os: process.platform };
}

const S = (extra = {}) => ({ type: 'string', maxLength: 300, ...extra });

const LIMITS = {
  argBytes: 8000,            // whole tool-argument JSON
  toolMs: 45000,             // any one tool run
  trashEntries: 5000,        // a folder bigger than this is for the user to delete
  trashBytes: 20 * 2 ** 30,
  sendFiles: 10,
  sendFileBytes: 2 * 2 ** 30,
  sendTotalBytes: 4 * 2 ** 30,
  mutationsPerMinute: 30,
  confirmMs: 120000,         // a tool that waits for the user's yes (send_file) may take this long
};

const unavailable = (reason) => ({ result: { status: 'unavailable', reason }, readOnly: true });

/**
 * Toolbox: registry + executor ("full auto + undo").
 * @param {object} o
 * @param {object} o.platform adapter (see platform/index.js)
 * @param {import('./notes').Notes} o.notes
 * @param {import('./memory').Memory} o.memory
 * @param {import('./actions').ActionLog} o.log
 * @param {string[]} [o.roots] folders the agent may search/open/trash/send from (default: Documents, Downloads, Desktop, Pictures, Music, Videos)
 * @param {{get:()=>object|Promise<object>}} [o.stats] dashboard sensor provider
 * @param {{isOn:()=>boolean,set:(on:boolean)=>void|Promise<void>,refresh?:()=>Promise<{available:boolean,on:boolean}>}} [o.gameMode] isOn must be synchronous
 * @param {{listPeers:()=>Promise<{id:string,name:string,kind?:string}[]>, send:(files:{path:string,name:string,size:number}[], peer:{id:string,name:string})=>Promise<{sent?:number}|void>}} [o.nearby]
 *   the kit's Nearby share (interface only; the host wires the real one)
 * @param {object} [o.timers] S13: createTimers() from win/ai/timers (adds the timer and reminder tools)
 * @param {'local'|'cloud'} [o.brain]
 * @param {boolean} [o.dryRun]
 * @param {Partial<typeof LIMITS>} [o.limits]
 */
function createToolbox(o) {
  const { platform, notes, memory, log, stats, gameMode, nearby } = o;
  const confirmMemory = typeof o.confirmMemory === 'function' ? o.confirmMemory : null; // Hari's rule: ask before saving each fact
  const confirmSend = typeof o.confirmSend === 'function' ? o.confirmSend : null;       // sending a file to another device always needs the user's yes
  const L = { ...LIMITS, ...(o.limits || {}) };
  const roots = (o.roots ? o.roots : defaultRoots()).map((r) => path.resolve(r));
  const brain = o.brain || 'local';
  const memSource = brain === 'cloud' ? 'claude' : 'local';
  const state = { dryRun: !!o.dryRun, recent: [] };

  const safe = (p, opts) => checkPath(p, roots, opts);

  async function findPeer(name) {
    const peers = await nearby.listPeers();
    const q = String(name).trim().toLowerCase();
    const hits = peers.filter((p) => String(p.id).toLowerCase() === q || String(p.name).toLowerCase() === q);
    if (hits.length === 0) throw new Error('that device is not in your paired devices');
    if (hits.length > 1) throw new Error('more than one device has that name; use its id');
    return hits[0];
  }
  function checkFiles(paths) {
    let total = 0;
    const files = paths.map((p) => {
      const abs = safe(p, { mustExist: true });
      const st = fs.lstatSync(abs);
      if (!st.isFile()) throw new Error(`only files can be sent: ${path.basename(abs)}`);
      if (st.size > L.sendFileBytes) throw new Error(`file too big to send: ${path.basename(abs)}`);
      total += st.size;
      return { path: abs, name: path.basename(abs), size: st.size };
    });
    if (new Set(files.map((f) => f.path)).size !== files.length) throw new Error('the same file is listed twice');
    if (total > L.sendTotalBytes) throw new Error('too much to send at once');
    return files;
  }

  const tools = [
    {
      name: 'system_stats', description: 'Get CPU, GPU, RAM, temperatures, disk and battery readings.', mutating: false, annotations: { readOnly: true },
      parameters: { type: 'object', properties: {} },
      target: () => '-',
      run: async () => ({ result: await (stats ? stats.get() : basicStats()) }),
    },
    {
      name: 'add_note', description: 'Save a note (plain Markdown). Appends if the title already exists.', mutating: true, annotations: { changesFiles: true },
      parameters: { type: 'object', required: ['title', 'text'], properties: { title: S({ minLength: 1, maxLength: 80 }), text: S({ minLength: 1, maxLength: 4000 }) } },
      target: (a) => `${a.title}`,
      run: async (a) => { const r = notes.add(a.title, a.text); return { result: { saved: r.name }, undo: r.undo, target: r.name }; },
    },
    {
      name: 'read_notes', description: 'List notes, search them, or read one by name.', mutating: false, annotations: { readOnly: true },
      parameters: { type: 'object', properties: { name: S(), query: S() } },
      target: (a) => a.name || a.query || '-',
      run: async (a) => {
        if (a.name) { const t = notes.read(a.name); return { result: t == null ? { error: 'not found' } : { name: a.name, text: t } }; }
        if (a.query) return { result: { matches: notes.search(a.query) } };
        return { result: { notes: notes.list().slice(0, 50) } };
      },
    },
    {
      name: 'remember', description: 'Remember a short fact about the user for later. Never passwords, keys or card numbers.', mutating: true, annotations: { changesFiles: true },
      parameters: { type: 'object', required: ['fact'], properties: { fact: S({ minLength: 3, maxLength: 300 }) } },
      target: () => 'memory.md',
      run: async (a) => {
        if (confirmMemory && !(await confirmMemory(String(a.fact).replace(/\s+/g, ' ').trim()))) return { result: { status: 'declined', note: 'The user chose not to save this.' } };
        const r = memory.add(a.fact, memSource);
        if (r.status === 'rejected') throw new Error(r.reason);
        return { result: { status: r.status, conflictsWith: r.conflictsWith || [] }, undo: r.undo };
      },
    },
    {
      name: 'recall', description: 'Answer "what do you know about X": list the saved facts that mention a topic (only groups the user switched on).', mutating: false, annotations: { readOnly: true },
      parameters: { type: 'object', required: ['topic'], properties: { topic: S({ minLength: 1, maxLength: 80 }) } },
      target: (a) => a.topic,
      run: async (a) => ({ result: { facts: memory.about(a.topic, { forPrompt: true }).slice(0, 20).map((e) => e.fact) } }),
    },
    {
      name: 'forget', description: 'Forget a saved fact. Give the topic words ("forget my dog"), or leave topic empty for "forget that" (the fact just saved or talked about). Can be undone.', mutating: true, annotations: { changesFiles: true },
      parameters: { type: 'object', properties: { topic: S({ maxLength: 120 }) } },
      target: (a) => a.topic || 'that',
      run: async (a) => {
        const r = memory.forget(a.topic);
        if (r.status !== 'forgotten') return { result: { status: r.status } };
        return { result: { status: 'forgotten', facts: r.facts }, undo: r.undo };
      },
    },
    {
      name: 'open_app', description: 'Open an application by name (for example "Spotify" or "notepad").', mutating: true, annotations: { opensApp: true },
      parameters: { type: 'object', required: ['name'], properties: { name: S({ minLength: 1, maxLength: 80 }) } },
      target: (a) => a.name,
      run: async (a) => { const r = await platform.openApp(a.name); return { result: { opened: a.name }, undo: r && r.undo }; },
    },
    {
      name: 'open_file', description: 'Open a file or folder in your own folders (Documents, Downloads, ...) with its default app. Will not launch programs or scripts.', mutating: true, annotations: { opensApp: true },
      parameters: { type: 'object', required: ['path'], properties: { path: S({ minLength: 1 }) } },
      target: (a) => a.path,
      precheck: (a) => { const p = safe(a.path, { mustExist: true }); if (RUNNABLE.test(p)) throw new Error('refusing to launch executable/script files'); return p; },
      run: async (a, p) => { await platform.openFile(p); return { result: { opened: p } }; },
    },
    {
      name: 'find_files', description: 'Search file and folder names (read-only) in your own folders. Returns paths.', mutating: false, annotations: { readOnly: true },
      parameters: { type: 'object', required: ['query'], properties: { query: S({ minLength: 1, maxLength: 80 }), root: S(), limit: { type: 'integer', minimum: 1, maximum: 50 } } },
      target: (a) => a.root || roots[0] || '-',
      precheck: (a) => (a.root ? safe(a.root, { allowRoot: true, mustExist: true }) : null),
      run: async (a, root) => {
        if (!roots.length) throw new Error('no folders are allowed for searching');
        const r = await platform.findFiles({ roots: root ? [root] : roots, query: a.query, maxResults: a.limit || 30 });
        return { result: r };
      },
    },
    {
      name: 'move_to_trash', description: 'Move a file or folder to the Recycle Bin / Trash (never a permanent delete). Can be undone.', mutating: true, annotations: { changesFiles: true },
      parameters: { type: 'object', required: ['path'], properties: { path: S({ minLength: 1 }) } },
      target: (a) => a.path,
      precheck: (a) => {
        const p = safe(a.path, { mustExist: true });
        const m = measure(p, { maxEntries: L.trashEntries });
        if (!m.complete || m.bytes > L.trashBytes) throw new Error('that folder is too big for me to trash; please do it yourself');
        return { p, m };
      },
      // Written to the undo journal BEFORE the file moves (the Recycle Bin handle is filled in after).
      undoPlan: (a, pre) => ({ kind: 'trash_restore', path: pre.p, handle: null, isDir: pre.m.isDir, bytes: pre.m.bytes }),
      run: async (a, pre) => {
        const { p, m } = pre;
        const r = await platform.trash.moveToTrash(p);
        return { result: { trashed: p }, undo: { kind: 'trash_restore', path: p, handle: r && r.handle, isDir: m.isDir, bytes: m.bytes } };
      },
    },
    {
      name: 'frontmost_app', description: 'Which app window is in front right now.', mutating: false, annotations: { readOnly: true },
      parameters: { type: 'object', properties: {} },
      target: () => '-',
      run: async () => ({ result: { app: await platform.frontmostApp() } }),
    },
    {
      name: 'game_mode', description: 'Check Game Mode status, or turn it on (through PC Manager). The AI cannot turn it off; the user does.', mutating: true, annotations: { readOnly: false, changesSettings: true },
      parameters: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['status', 'on'] } } },
      target: (a) => a.action,
      undoPlan: (a) => (a.action === 'on' ? { kind: 'game_mode', prev: false } : null),
      run: async (a) => {
        if (!gameMode) return unavailable('PC Manager is not installed or not running');
        // PC Manager's real shape is {active, since, available}; older adapters used {on}. Accept both.
        const st0 = gameMode.refresh ? await gameMode.refresh() : { available: true, on: gameMode.isOn() };
        const st = { available: st0.available !== false, on: !!(st0.active ?? st0.on) };
        if (!st.available) return unavailable('PC Manager is not installed or not running');
        if (a.action === 'status') return { result: { on: st.on }, readOnly: true };
        if (st.on) return { result: { on: true, already: true } };
        await gameMode.set(true);
        return { result: { on: true }, undo: { kind: 'game_mode', prev: false } };
      },
    },
    {
      name: 'list_devices', description: 'List your paired devices that can receive files nearby.', mutating: false, annotations: { readOnly: true },
      parameters: { type: 'object', properties: {} },
      target: () => '-',
      run: async () => {
        if (!nearby) return unavailable('Nearby share is not set up');
        const peers = await nearby.listPeers();
        return { result: { devices: peers.slice(0, 20).map((p) => ({ id: String(p.id).slice(0, 80), name: String(p.name).slice(0, 80), kind: p.kind ? String(p.kind).slice(0, 20) : undefined })) } };
      },
    },
    {
      name: 'send_file', interactive: true, description: 'Send one or more files from your own folders to one of your paired devices over Nearby share. Cannot be undone.', mutating: true, annotations: { network: true },
      parameters: { type: 'object', required: ['paths', 'device'], properties: { paths: { type: 'array', maxItems: L.sendFiles, items: S({ minLength: 1 }) }, device: S({ minLength: 1, maxLength: 80 }) } },
      target: (a) => `${a.paths.length} file(s) to ${a.device}`.slice(0, 120),
      precheck: async (a) => {
        if (!nearby) return null;
        if (!a.paths.length) throw new Error('no files given');
        return { files: checkFiles(a.paths), peer: await findPeer(a.device) };
      },
      run: async (a, pre) => {
        if (!nearby) return unavailable('Nearby share is not set up');
        // Confirm card first: file names, sizes and the target device. No confirmation available = no sending (fails closed).
        if (!confirmSend) throw new Error('sending files needs your OK, and there is no way to ask right now');
        let yes = false;
        try { yes = (await confirmSend({ files: pre.files.map((f) => ({ name: f.name, size: f.size })), device: pre.peer.name })) === true; } catch { yes = false; }
        if (!yes) return { denied: true, result: { status: 'declined', note: 'The user chose not to send this.' } };
        const r = await nearby.send(pre.files, pre.peer);
        return { result: { sent: (r && r.sent) ?? pre.files.length, to: pre.peer.name } };
      },
    },
  ];
  // S13 (timers/reminders): extra tools from win/ai/timers; they do not pause in Game Mode (spec/tools.json) and bring their own undo handlers.
  if (o.timers) tools.push(...o.timers.tools());
  const byName = new Map(tools.map((t) => [t.name, t]));
  const isPaused = () => !!(gameMode && gameMode.isOn());

  function rateLimited() {
    const now = Date.now();
    state.recent = state.recent.filter((t) => now - t < 60000);
    if (state.recent.length >= L.mutationsPerMinute) return true;
    state.recent.push(now);
    return false;
  }

  async function call(name, args, opts = {}) {
    const t = byName.get(name);
    if (!t) return { ok: false, error: `unknown tool: ${name}` };
    args = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    let target = '-';
    try { target = String(t.target(args) ?? '-').slice(0, 300); } catch { /* args invalid: validation below reports it */ }
    const rec = (result, undo, dry, tgt) => log.append({ action: name, target: tgt ?? target, brain, dry_run: !!dry, result }, undo);
    if (isPaused() && !t.allowInGameMode && !(opts.readOnlyInGameMode && t.annotations && t.annotations.readOnly === true)) { rec('denied'); return { ok: false, error: 'Game Mode is on; actions are paused.' }; }
    let size = 0;
    try { size = JSON.stringify(args).length; } catch { size = Infinity; }
    if (size > L.argBytes) { rec('error'); return { ok: false, error: 'invalid input: arguments are too large' }; }
    const v = validate(t.parameters, args);
    if (!v.ok) { rec('error'); return { ok: false, error: `invalid input: ${v.errors.join('; ')}` }; }
    if (t.mutating && rateLimited()) { rec('denied'); return { ok: false, error: 'too many changes in a minute; try again shortly' }; }
    let jid = null;
    try {
      const pre = t.precheck ? await withTimeout(Promise.resolve(t.precheck(args)), L.toolMs, name) : undefined;
      if (t.mutating && state.dryRun) { rec('ok', null, true); return { ok: true, result: { dry_run: true, would: `${name} ${target}` } }; }
      // Undo info first, then the action (a crash in between still leaves the way back).
      const plan = t.mutating && t.undoPlan ? t.undoPlan(args, pre) : null;
      if (plan) jid = log.begin({ action: name, target }, plan);
      const r = await withTimeout(Promise.resolve(t.run(args, pre)), t.interactive ? L.confirmMs : L.toolMs, name);
      if (r.denied) { rec('denied'); return { ok: false, error: 'The user chose not to do that.', result: r.result }; }
      if (jid) { log.commit(jid, { action: name, target: r.target ?? target, brain, dry_run: false }, r.undo || null); jid = null; } else rec('ok', r.undo || null, false, r.target);
      return { ok: true, result: r.result };
    } catch (e) {
      if (jid) { log.abort(jid); jid = null; }
      rec('error');
      return { ok: false, error: String(e.message || e) };
    }
  }

  const undoHandlers = {
    async trash_restore(u) {
      const dest = safe(u.path, {}); // must still be inside the allowed folders
      if (u.pending && fs.existsSync(dest)) return; // the action never ran (or never finished moving): nothing to put back
      if (fs.existsSync(dest)) throw new Error('something already exists at the original location');
      await withTimeout(Promise.resolve(platform.trash.restore(dest, u.handle)), L.toolMs, 'restore');
      if (!fs.existsSync(dest)) throw new Error('the item did not come back; check the Recycle Bin');
    },
    note_append: (u) => notes.undoAdd(u),
    memory_line: (u) => memory.undoAdd(u),
    memory_forget: (u) => memory.undoForget(u),
    quit_app: (u) => platform.quitApp(u.name),
    game_mode: async (u) => { if (!gameMode) throw new Error('Game Mode is not available'); await gameMode.set(u.prev); },
    ...(o.timers ? o.timers.undoHandlers : {}), // S13
  };

  return {
    definitions: () => tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    names: () => tools.map((t) => t.name),
    /** What each tool can do, for the Actions panel and for review: readOnly | changesFiles | opensApp | network | changesSettings. */
    annotations: () => Object.fromEntries(tools.map((t) => [t.name, { readOnly: false, changesFiles: false, opensApp: false, network: false, changesSettings: false, ...t.annotations }])),
    call,
    isPaused,
    setDryRun: (v) => { state.dryRun = !!v; },
    getDryRun: () => state.dryRun,
    roots: () => roots.slice(),
    /** The last 20 undoable actions (newest first) with descriptions. */
    undoList: (limit = 20) => log.undoList(limit),
    /** Recent actions with their undo state, for the actions panel. */
    recent: (limit = 20) => log.recent(limit),
    /** Undo the last n actions, or only the given ids. Everything except re-enabling from Game Mode is refused while it is on. */
    async undo(n = 1, ids = null) {
      const handlers = isPaused() ? { game_mode: undoHandlers.game_mode, ...(o.timers ? o.timers.undoHandlers : {}) } : undoHandlers;
      return log.undo(Math.max(1, Math.min(20, Math.floor(n) || 1)), handlers, brain, ids);
    },
  };
}
module.exports = { createToolbox, basicStats, LIMITS };
