// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isoNow } = require('./util');

/**
 * actions.log: JSONL exactly as in CONVENTIONS.md (no contents, no prompts).
 * Undo data lives in a separate journal (actions.undo.jsonl) holding paths and sizes only.
 */
class ActionLog {
  constructor(logPath) {
    this.logPath = logPath;
    this.journalPath = path.join(path.dirname(logPath), 'actions.undo.jsonl');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
  }
  /** @param {{action:string,target:string,brain:string,dry_run:boolean,result:'ok'|'error'|'denied'}} e @param {object|null} undo */
  append(e, undo = null) {
    const entry = { time: isoNow(), action: e.action, target: e.target, brain: e.brain, dry_run: !!e.dry_run, result: e.result };
    fs.appendFileSync(this.logPath, JSON.stringify(entry) + '\n');
    if (undo && e.result === 'ok' && !e.dry_run) {
      fs.appendFileSync(this.journalPath, JSON.stringify({ time: entry.time, action: e.action, target: e.target, undo, undone: false }) + '\n');
    }
    return entry;
  }
  read(n = 50) {
    if (!fs.existsSync(this.logPath)) return [];
    return fs.readFileSync(this.logPath, 'utf8').split('\n').filter(Boolean).slice(-n).map((l) => JSON.parse(l));
  }
  journal() {
    if (!fs.existsSync(this.journalPath)) return [];
    return fs.readFileSync(this.journalPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
  _saveJournal(rows) {
    fs.writeFileSync(this.journalPath, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  }
  /**
   * Undo the last n not-yet-undone actions, newest first.
   * @param {number} n
   * @param {Record<string, (undo:object)=>Promise<void>|void>} handlers keyed by undo.kind
   */
  async undo(n, handlers, brain = 'local') {
    const rows = this.journal();
    const out = [];
    for (let i = rows.length - 1; i >= 0 && out.length < n; i--) {
      const r = rows[i];
      if (r.undone) continue;
      let result = 'ok';
      try {
        const h = handlers[r.undo.kind];
        if (!h) throw new Error('no handler');
        await h(r.undo);
        r.undone = true;
      } catch { result = 'error'; }
      this.append({ action: `undo_${r.action}`, target: r.target, brain, dry_run: false, result });
      out.push({ action: r.action, target: r.target, result });
    }
    this._saveJournal(rows);
    return out;
  }
}
module.exports = { ActionLog };
