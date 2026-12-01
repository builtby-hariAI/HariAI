// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isoNow } = require('./util');

const MAX_JOURNAL = 200; // undo rows kept
const LIST_LIMIT = 20;   // undo list shown

const base = (p) => path.basename(String(p || ''));
/** Short plain-English description of what an action did (paths shortened to the file name). */
function describe(action, target) {
  const t = base(target) || String(target || '');
  switch (action) {
    case 'move_to_trash': return `Moved "${t}" to the Recycle Bin`;
    case 'add_note': return `Added to note "${t}"`;
    case 'remember': return 'Remembered a fact';
    case 'open_app': return `Opened ${target}`;
    case 'open_file': return `Opened "${t}"`;
    case 'game_mode': return `Game Mode ${target}`;
    case 'send_file': return `Sent ${target}`;
    case 'find_files': return `Searched for files in ${t}`;
    case 'read_notes': return `Read notes (${target})`;
    case 'system_stats': return 'Checked system stats';
    case 'frontmost_app': return 'Checked the front app';
    case 'set_timer': return `Started timer "${t}"`; // S13
    case 'cancel_timer': return `Cancelled timer "${t}"`;
    case 'add_reminder': return `Added reminder "${t}"`;
    case 'complete_reminder': return `Completed reminder "${t}"`;
    case 'list_timers': case 'list_reminders': return `Checked ${target}`;
    case 'list_devices': return 'Listed nearby devices';
    default:
      if (action.startsWith('undo_')) return `Undid: ${describe(action.slice(5), target)}`;
      return `${action} ${target}`.trim();
  }
}

/** Optional `undo_info` on an actions.log line (written by the Swift side): a short string or a small object. Anything else is dropped. */
function cleanUndoInfo(v) {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v.slice(0, 500);
  if (typeof v === 'object' && !Array.isArray(v)) { try { const j = JSON.stringify(v); return j.length <= 1000 ? JSON.parse(j) : undefined; } catch { return undefined; } }
  return undefined;
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const o = JSON.parse(l); if (o && typeof o === 'object') out.push(o); } catch { /* skip a damaged line */ }
  }
  return out;
}

/**
 * actions.log: JSONL exactly as in CONVENTIONS.md (no contents, no prompts).
 * Undo data lives in a separate journal (actions.undo.jsonl) holding paths, sizes and hashes only.
 */
const { appendLine } = require('./atomic');

class ActionLog {
  constructor(logPath) {
    this.logPath = logPath;
    this.journalPath = path.join(path.dirname(logPath), 'actions.undo.jsonl');
    this._busy = Promise.resolve();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
  }
  /** @param {{action:string,target:string,brain:string,dry_run:boolean,result:'ok'|'error'|'denied'}} e @param {object|null} undo */
  append(e, undo = null) {
    const entry = { time: isoNow(), action: e.action, target: e.target, brain: e.brain, dry_run: !!e.dry_run, result: e.result };
    const ui = cleanUndoInfo(e.undo_info);
    if (ui !== undefined) entry.undo_info = ui; // optional; the Apple side writes it too
    appendLine(this.logPath, JSON.stringify(entry));
    if (undo && e.result === 'ok' && !e.dry_run) {
      const rows = this.journal();
      rows.push({ id: crypto.randomBytes(6).toString('hex'), time: entry.time, action: e.action, target: e.target, undo, undone: false });
      this._saveJournal(rows.slice(-MAX_JOURNAL));
    }
    return entry;
  }
  /**
   * Write the undo row BEFORE the action runs (so a crash or a power cut in the middle still leaves a way back).
   * The row is marked {pending:true} until commit(). Returns the row id.
   */
  begin({ action, target }, plan) {
    const rows = this.journal();
    const id = crypto.randomBytes(6).toString('hex');
    rows.push({ id, time: isoNow(), action, target, undo: { ...plan, pending: true }, undone: false });
    this._saveJournal(rows.slice(-MAX_JOURNAL));
    return id;
  }
  /** The action finished: write its log line, then settle the pre-written row with the final undo data (or drop the row when nothing needs undoing). */
  commit(id, e, undo = null) {
    const entry = this.append({ ...e, result: 'ok' }, null);
    const rows = this.journal();
    const i = rows.findIndex((r) => r.id === id);
    if (i >= 0) {
      if (undo) rows[i] = { ...rows[i], time: entry.time, target: e.target, undo };
      else rows.splice(i, 1);
      this._saveJournal(rows);
    }
    return entry;
  }
  /** The action failed before changing anything: forget the pre-written row. */
  abort(id) {
    const rows = this.journal();
    const kept = rows.filter((r) => r.id !== id);
    if (kept.length !== rows.length) this._saveJournal(kept);
  }
  read(n = 50) { return readJsonl(this.logPath).slice(-n).map((e) => { if ('undo_info' in e) { const u = cleanUndoInfo(e.undo_info); if (u === undefined) delete e.undo_info; else e.undo_info = u; } return e; }); }
  /** Logs are kept 30 days (Hari's privacy answer): drop older lines from actions.log and the undo journal. Returns how many log lines went. */
  prune(days = 30, now = Date.now()) {
    const cut = now - days * 86400000;
    const keep = (o) => { const t = Date.parse(o.time); return !Number.isFinite(t) || t >= cut; };
    const all = readJsonl(this.logPath);
    const kept = all.filter(keep);
    if (kept.length !== all.length) {
      const tmp = `${this.logPath}.tmp`;
      fs.writeFileSync(tmp, kept.map((r) => JSON.stringify(r)).join('\n') + (kept.length ? '\n' : ''));
      fs.renameSync(tmp, this.logPath);
    }
    const rows = this.journal();
    const jk = rows.filter(keep);
    if (jk.length !== rows.length) this._saveJournal(jk);
    return all.length - kept.length;
  }
  journal() {
    return readJsonl(this.journalPath).map((r, i) => (r.id ? r : { ...r, id: `legacy-${i}` })).filter((r) => r.undo && r.undo.kind);
  }
  _saveJournal(rows) {
    const tmp = `${this.journalPath}.tmp`;
    fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
    fs.renameSync(tmp, this.journalPath);
  }

  /** The last `limit` undoable actions, newest first: {id, time, action, target, description, undone}. */
  undoList(limit = LIST_LIMIT) {
    return this.journal().slice(-limit).reverse()
      .map((r) => ({ id: r.id, time: r.time, action: r.action, target: r.target, description: describe(r.action, r.target), undone: !!r.undone }));
  }

  /**
   * Recent actions for the actions panel (newest first). Each log entry is paired with its undo row when it has one:
   * {time, action, target, result, dry_run, description, id|null, undoable, undone}.
   */
  recent(limit = LIST_LIMIT) {
    const rows = this.journal();
    const used = new Set();
    return this.read(500).slice(-limit).reverse().map((e) => {
      const r = !e.dry_run && e.result === 'ok'
        ? rows.find((x) => !used.has(x.id) && x.time === e.time && x.action === e.action && x.target === e.target) : null;
      if (r) used.add(r.id);
      return { ...e, description: describe(e.action, e.target), id: r ? r.id : null, undoable: !!r && !r.undone, undone: !!(r && r.undone) };
    });
  }

  _serial(fn) {
    const run = this._busy.then(fn, fn);
    this._busy = run.catch(() => {});
    return run;
  }

  /**
   * Undo the last n not-yet-undone actions, newest first (or only `ids` when given).
   * One at a time, so two clicks cannot restore the same thing twice. A failed undo stays in the list with its reason.
   * @param {number} n
   * @param {Record<string, (undo:object)=>Promise<void>|void>} handlers keyed by undo.kind
   * @param {string} [brain]
   * @param {string[]} [ids]
   */
  undo(n, handlers, brain = 'local', ids = null) {
    return this._serial(async () => {
      const rows = this.journal();
      const out = [];
      for (let i = rows.length - 1; i >= 0 && out.length < (ids ? ids.length : n); i--) {
        const r = rows[i];
        if (r.undone || (ids && !ids.includes(r.id))) continue;
        let result = 'ok'; let message;
        try {
          const h = handlers[r.undo.kind];
          if (!h) throw new Error('this kind of action cannot be undone right now');
          await h(r.undo);
          r.undone = true;
        } catch (e) { result = 'error'; message = String((e && e.message) || e).slice(0, 200); }
        this.append({ action: `undo_${r.action}`, target: r.target, brain, dry_run: false, result });
        out.push({ id: r.id, action: r.action, target: r.target, description: describe(r.action, r.target), result, ...(message ? { message } : {}) });
      }
      this._saveJournal(rows);
      return out;
    });
  }
}
module.exports = { ActionLog, describe, cleanUndoInfo };
