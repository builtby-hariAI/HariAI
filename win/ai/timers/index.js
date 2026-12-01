// Built by Hari - MIT License
'use strict';
// S13: timers, reminders and alarms for the Windows app. Same tool names, arguments and results as the Swift side
// (hari-app-kit spec/tools.json): set_timer, list_timers, cancel_timer, add_reminder, list_reminders, complete_reminder.
// State lives in one JSON file written atomically, so it survives a restart. Anything past due when the app starts fires once
// with "missed" wording. Firing = a toast (+ optional sound). In Game Mode the toast is silent and the sound is skipped.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeFileAtomic } = require('../core/src/atomic');

const MAX_SECONDS = 86400;
const MAX_TIMEOUT = 2 ** 31 - 1;
const DAY_MS = 86400000;
const HEX8 = /^[0-9a-f]{8}$/;
const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?)?$/;

/** A due string -> epoch ms (date only = 09:00 local). null when it is not a real date. */
function parseDue(s) {
  const m = DUE_RE.exec(String(s));
  if (!m) return null;
  const [, y, mo, d, h, mi, se, tz] = m;
  let t;
  if (h === undefined) t = new Date(+y, +mo - 1, +d, 9, 0, 0).getTime();
  else if (tz) t = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${se || '00'}${tz}`);
  else t = new Date(+y, +mo - 1, +d, +h, +mi, +(se || 0)).getTime();
  if (!Number.isFinite(t)) return null;
  const chk = new Date(+y, +mo - 1, +d);
  if (chk.getMonth() !== +mo - 1 || chk.getDate() !== +d) return null;
  return t;
}

function spoken(sec) {
  const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60;
  const p = [];
  if (h) p.push(`${h} hour${h === 1 ? '' : 's'}`);
  if (m) p.push(`${m} minute${m === 1 ? '' : 's'}`);
  if (s && !h) p.push(`${s} second${s === 1 ? '' : 's'}`);
  return p.join(' ') || '0 seconds';
}

/**
 * @param {object} o
 * @param {string} o.file JSON state file
 * @param {(n:{kind:'timer'|'reminder',title:string,body:string,silent:boolean,missed:boolean})=>void} [o.notify] show the toast
 * @param {()=>void} [o.playSound] optional sound (skipped in Game Mode)
 * @param {()=>boolean} [o.isGameMode] synchronous
 * @param {()=>boolean} [o.soundOn] default true
 * @param {()=>number} [o.now]
 */
function createTimers(o) {
  const now = o.now || Date.now;
  const notify = o.notify || (() => {});
  const isGame = o.isGameMode || (() => false);
  const soundOn = o.soundOn || (() => true);
  let state = { timers: [], reminders: [] };
  let handle = null;
  let stopped = false;

  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(o.file, 'utf8'));
      state = { timers: Array.isArray(j.timers) ? j.timers.filter((t) => t && HEX8.test(t.id)) : [], reminders: Array.isArray(j.reminders) ? j.reminders.filter((r) => r && HEX8.test(r.id)) : [] };
    } catch { state = { timers: [], reminders: [] }; }
  }
  function save() {
    fs.mkdirSync(path.dirname(o.file), { recursive: true });
    writeFileAtomic(o.file, JSON.stringify(state));
  }
  function newId() {
    for (;;) {
      const id = crypto.randomBytes(4).toString('hex');
      if (!state.timers.some((t) => t.id === id) && !state.reminders.some((r) => r.id === id)) return id;
    }
  }

  function fire(kind, title, body, missed) {
    const game = isGame();
    try { notify({ kind, title, body, silent: game, missed }); } catch { /* a failed toast must not stop the rest */ }
    if (!game && soundOn() && o.playSound) { try { o.playSound(); } catch { /* sound is optional */ } }
  }

  /** Fire everything due, then re-arm the timeout for the next one. */
  function tick(missed = false) {
    if (stopped) return;
    const t = now();
    let changed = false;
    for (const x of state.timers.filter((x) => x.endsAt <= t)) {
      const late = missed || t - x.endsAt > 5000;
      fire('timer', late ? 'Missed timer' : 'Timer done', late ? `${x.label} ended earlier while HariAI was not running.` : x.label, late);
      state.timers = state.timers.filter((y) => y !== x); changed = true;
    }
    for (const r of state.reminders) {
      if (r.fired || r.done || r.dueMs == null || r.dueMs > t) continue;
      const late = missed || t - r.dueMs > 60000;
      fire('reminder', late ? 'Missed reminder' : 'Reminder', late ? `${r.text} (was due earlier)` : r.text, late);
      r.fired = true; changed = true;
    }
    if (changed) save();
    arm();
  }
  function arm() {
    if (handle) { clearTimeout(handle); handle = null; }
    if (stopped) return;
    const next = [...state.timers.map((x) => x.endsAt), ...state.reminders.filter((r) => !r.fired && !r.done && r.dueMs != null).map((r) => r.dueMs)];
    if (!next.length) return;
    const delay = Math.max(0, Math.min(Math.min(...next) - now(), DAY_MS, MAX_TIMEOUT));
    handle = setTimeout(() => tick(false), delay);
    if (handle.unref) handle.unref();
  }

  // ---- operations (shared by the tools and the instant-answers provider) ----
  function setTimer(seconds, label) {
    const id = newId();
    state.timers.push({ id, label: label || 'timer', endsAt: now() + seconds * 1000, createdAt: now() });
    save(); arm();
    return { id };
  }
  function listTimers() {
    const t = now();
    return state.timers.map((x) => ({ id: x.id, label: x.label, seconds_left: Math.max(0, Math.ceil((x.endsAt - t) / 1000)) }));
  }
  /** by id, or by label, or the only one. Returns the removed timer. Throws a plain message when it is unclear. */
  function cancelTimer({ id, label } = {}) {
    let hit;
    if (id) hit = state.timers.find((x) => x.id === String(id).toLowerCase());
    else if (label) {
      const q = String(label).toLowerCase();
      const hits = state.timers.filter((x) => x.label.toLowerCase().includes(q));
      if (hits.length > 1) throw new Error('more than one timer matches; use its id');
      hit = hits[0];
    } else if (state.timers.length === 1) hit = state.timers[0];
    else if (state.timers.length > 1) throw new Error('there is more than one timer; say which one (label or id)');
    if (!hit) throw new Error('no such timer');
    state.timers = state.timers.filter((x) => x !== hit);
    save(); arm();
    return hit;
  }
  function addReminder({ text, list, due }) {
    let dueMs = null;
    if (due !== undefined) { dueMs = parseDue(due); if (dueMs == null) throw new Error('due is not a real date'); }
    const id = newId();
    state.reminders.push({ id, text, list: list || 'Reminders', due: due || null, dueMs, done: false, fired: false });
    save(); arm();
    return { id };
  }
  function listReminders({ includeDone = false, list } = {}) {
    return state.reminders.filter((r) => (includeDone || !r.done) && (!list || r.list.toLowerCase() === String(list).toLowerCase()))
      .slice(0, 25).map((r) => ({ id: r.id, text: r.text, list: r.list, due: r.due, done: r.done }));
  }
  function completeReminder({ id, text }) {
    let r;
    if (id) r = state.reminders.find((x) => x.id === String(id).toLowerCase());
    else if (text) {
      const q = String(text).toLowerCase();
      const hits = state.reminders.filter((x) => !x.done && x.text.toLowerCase().includes(q));
      if (hits.length > 1) throw new Error('more than one reminder matches; use its id');
      r = hits[0];
    }
    if (!r) throw new Error('no such reminder');
    r.done = true; save(); arm();
    return r;
  }
  function removeReminder(id) {
    const n = state.reminders.length;
    state.reminders = state.reminders.filter((r) => r.id !== id);
    if (state.reminders.length === n) return false;
    save(); arm(); return true;
  }

  const S = (extra = {}) => ({ type: 'string', maxLength: 300, ...extra });
  /** Tool definitions in the toolbox's own shape. allowInGameMode: the spec says these do not pause in Game Mode. */
  function tools() {
    const base = { allowInGameMode: true };
    return [
      {
        ...base, name: 'set_timer', description: 'Start a timer that rings until dismissed.', mutating: true, annotations: {},
        parameters: { type: 'object', required: ['seconds'], properties: { seconds: { type: 'integer', minimum: 1, maximum: MAX_SECONDS }, label: S({ maxLength: 100 }) } },
        target: (a) => a.label || spoken(a.seconds || 0),
        run: async (a) => { const r = setTimer(a.seconds, a.label); return { result: { id: r.id }, undo: { kind: 'cancel_timer', id: r.id }, target: a.label || spoken(a.seconds) }; },
      },
      {
        ...base, name: 'list_timers', description: 'List running timers: id, label and seconds_left.', mutating: false, annotations: { readOnly: true },
        parameters: { type: 'object', properties: {} }, target: () => 'timers',
        run: async () => ({ result: { timers: listTimers() } }),
      },
      {
        ...base, name: 'cancel_timer', description: 'Cancel a timer. Say which by label or id; not needed if only one exists.', mutating: true, annotations: {},
        parameters: { type: 'object', properties: { id: S({ maxLength: 8 }), label: S({ maxLength: 100 }) } },
        target: (a) => a.id || a.label || 'timer',
        run: async (a) => { const t = cancelTimer(a); return { result: { cancelled: t.label, id: t.id }, target: t.label }; },
      },
      {
        ...base, name: 'add_reminder', description: 'Add a reminder or list item. Optional due date (2026-12-01 or 2026-12-01T09:30).', mutating: true, annotations: {},
        parameters: { type: 'object', required: ['text'], properties: { text: S({ minLength: 1 }), list: S({ maxLength: 60 }), due: S({ maxLength: 40 }) } },
        target: (a) => a.text,
        precheck: (a) => { if (a.due !== undefined && !DUE_RE.test(a.due)) throw new Error('due must look like 2026-12-01 or 2026-12-01T09:30'); },
        run: async (a) => { const r = addReminder(a); return { result: { id: r.id }, undo: { kind: 'cancel_reminder', id: r.id }, target: a.text }; },
      },
      {
        ...base, name: 'list_reminders', description: 'List open reminders, optionally from one list.', mutating: false, annotations: { readOnly: true },
        parameters: { type: 'object', properties: { list: S({ maxLength: 60 }), include_done: { type: 'boolean' } } }, target: () => 'reminders',
        run: async (a) => ({ result: { reminders: listReminders({ includeDone: !!a.include_done, list: a.list }) } }),
      },
      {
        ...base, name: 'complete_reminder', description: 'Tick off a reminder by its id (from add_reminder or list_reminders). Text is accepted as a fallback.', mutating: true, annotations: {},
        parameters: { type: 'object', properties: { id: S({ maxLength: 8 }), text: S() } },
        target: (a) => a.id || a.text || 'reminder',
        run: async (a) => { const r = completeReminder(a); return { result: { done: r.text, id: r.id }, target: r.text }; },
      },
    ];
  }

  /** Undo handlers for the toolbox journal (undoing set_timer cancels it; undoing add_reminder removes it). */
  const undoHandlers = {
    cancel_timer: (u) => { try { cancelTimer({ id: u.id }); } catch { /* already gone or already rang: nothing to undo */ } },
    cancel_reminder: (u) => { removeReminder(u.id); },
  };

  /** What the instant-answers matcher (win/ai/instant) calls: set({seconds,label})->{id}, list()->[{id,label,endsAt}], cancel(id|null)->count. */
  const timersProvider = {
    set: async ({ seconds, label }) => {
      const s = Math.round(Number(seconds));
      if (!Number.isFinite(s) || s < 1 || s > MAX_SECONDS) throw new Error('a timer can be 1 second to 24 hours');
      return setTimer(s, String(label || '').slice(0, 100));
    },
    list: async () => state.timers.map((x) => ({ id: x.id, label: x.label, endsAt: new Date(x.endsAt).toISOString() })),
    cancel: async (id) => {
      if (id == null) { const n = state.timers.length; state.timers = []; if (n) { save(); arm(); } return n; }
      try { cancelTimer({ id }); return 1; } catch { return 0; }
    },
  };

  function start() { stopped = false; load(); tick(true); }
  function stop() { stopped = true; if (handle) clearTimeout(handle); handle = null; }

  return { start, stop, tools, undoHandlers, timersProvider, tick: () => tick(false), _state: () => state };
}

/** Electron wiring: a Windows toast through Notification, and shell.beep for the optional sound. */
function electronNotifier({ Notification, shell }) {
  return {
    notify: (n) => { if (Notification && (!Notification.isSupported || Notification.isSupported())) new Notification({ title: n.title, body: n.body, silent: n.silent }).show(); },
    playSound: () => { if (shell && shell.beep) shell.beep(); },
  };
}

module.exports = { createTimers, electronNotifier, parseDue, MAX_SECONDS };
