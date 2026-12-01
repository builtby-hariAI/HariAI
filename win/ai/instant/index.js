// Built by Hari - MIT License
'use strict';
// Instant answers: a small rule matcher that runs BEFORE the brain router. A confident match is answered here with no model;
// anything unsure returns null and the caller goes on to the brain unchanged. Actions go through the same toolbox
// (validation, Game Mode pause, actions.log, undo) and anything that opens something asks "yes or no" first.
const fs = require('node:fs');
const path = require('node:path');
const { match } = require('./matcher');

const CONFIRM_MS = 60000;

function loadStrings() {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'locales', 'en.json'), 'utf8'));
    const out = {};
    for (const k of Object.keys(all)) if (k.startsWith('instant.')) out[k] = all[k];
    return out;
  } catch { return {}; }
}
const fmt = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v[k] === undefined ? '' : String(v[k])));

function num(x) {
  if (!Number.isFinite(x)) return String(x);
  const r = Math.abs(x) >= 1e12 || (Math.abs(x) < 1e-6 && x !== 0) ? x.toExponential(4) : String(+x.toPrecision(10));
  return r;
}
function dur(sec) {
  const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60;
  const p = [];
  if (h) p.push(`${h} hour${h === 1 ? '' : 's'}`);
  if (m) p.push(`${m} minute${m === 1 ? '' : 's'}`);
  if (s && !h) p.push(`${s} second${s === 1 ? '' : 's'}`);
  return p.join(' ') || '0 seconds';
}
function statsLines(r) {
  const out = [];
  const walk = (o, prefix, depth) => {
    if (!o || typeof o !== 'object' || depth > 2 || out.length >= 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (out.length >= 6) return;
      const key = prefix ? `${prefix} ${k}` : k;
      if (typeof v === 'number' && Number.isFinite(v) && /cpu|gpu|ram|mem|temp|disk|batt/i.test(key)) {
        const unit = /temp/i.test(key) ? ' C' : /load|usage|util|percent|pct|batt/i.test(key) ? '%' : '';
        out.push({ label: key.replace(/[_-]/g, ' '), value: `${+v.toFixed(1)}${unit}` });
      } else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, key, depth + 1);
    }
  };
  walk(r, '', 0);
  return out;
}

/**
 * @param {{toolbox:{call:Function,undo:Function,undoList?:Function,isPaused?:Function}, log?:{append:Function},
 *   openUrl?:(url:string)=>void, timers?:{set:Function,list:Function,cancel:Function}, now?:()=>Date, strings?:object, confirmMs?:number}} o
 *   timers (optional): set({seconds,label})->{id}; list()->[{id,label,endsAt}]; cancel(id|null)->count. Without it, timer asks fall through.
 */
function createInstant(o) {
  const { toolbox, log, openUrl, timers } = o;
  const now = o.now || (() => new Date());
  const S = o.strings || loadStrings();
  const confirmMs = o.confirmMs || CONFIRM_MS;
  const t = (k, v) => fmt(S[k] || k, v);
  let pending = null;       // {kind, ..., at}
  let lastTimer = null;     // {id} of the last timer this module set, for "undo that"

  /** Cheap check, no side effects: would this sentence be answered here? */
  function wouldHandle(text) {
    const m = match(text, now());
    if (!m) return false;
    if (m.intent === 'yes' || m.intent === 'no') return !!(pending && now().getTime() - pending.at <= confirmMs);
    return supported(m);
  }
  function supported(m) {
    if (m.intent.startsWith('timer_')) return !!timers;
    if (m.intent === 'open_site') return !!openUrl;
    return true;
  }
  const ok = (intent, text) => ({ intent, text });

  async function runOpenApp(name) {
    const r = await toolbox.call('open_app', { name });
    if (!r.ok) return t('instant.open.failed', { name, error: r.error });
    return t('instant.open.done', { name });
  }
  async function runOpenSite(p) {
    try { openUrl(p.url); } catch (e) { return t('instant.open.failed', { name: p.name, error: String(e.message || e) }); }
    try { if (log) log.append({ action: 'open_website', target: p.name, brain: 'instant', dry_run: false, result: 'ok' }, null); } catch { /* logging must not block */ }
    return t('instant.open.site.done', { name: p.name });
  }

  /** @returns {Promise<{intent:string,text:string}|null>} null = not for us, send it to the brain. */
  async function answer(text) {
    const d = now();
    const m = match(text, d);
    if (!m) { if (pending) pending = null; return null; }
    if (m.intent === 'yes' || m.intent === 'no') {
      const p = pending; pending = null;
      if (!p) return null;                                           // a bare "yes" with nothing pending belongs to the conversation
      if (d.getTime() - p.at > confirmMs) return ok('confirm_expired', t('instant.confirm.expired'));
      if (m.intent === 'no') return ok(p.kind, t('instant.open.cancelled'));
      return ok(p.kind, p.kind === 'open_site' ? await runOpenSite(p) : await runOpenApp(p.name));
    }
    if (!supported(m)) return null;
    pending = null;
    if (m.intent === 'open_app' || m.intent === 'open_site' || m.intent === 'game_on') lastTimer = null;
    switch (m.intent) {
      case 'time': return ok('time', t('instant.time', { time: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }));
      case 'date': return ok('date', t('instant.date', { date: d.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) }));
      case 'math':
        if (!Number.isFinite(m.value)) return ok('math', t('instant.math.div0'));
        return ok('math', t('instant.math', { expr: m.expr.replace(/\s+/g, ' '), value: num(m.value) }));
      case 'units': return ok('units', t('instant.units', { value: num(m.value), from: m.from, to: m.to, result: num(+m.result.toFixed(4)) }));
      case 'help': return ok('help', t('instant.help'));
      case 'timer_set': {
        try {
          const r = await timers.set({ seconds: m.seconds, label: m.label || '' });
          lastTimer = r && r.id != null ? { id: r.id } : null;
        } catch (e) { return ok('timer_set', t('instant.open.failed', { name: 'the timer', error: String(e.message || e) })); }
        return ok('timer_set', t(m.reminder ? 'instant.reminder.set' : 'instant.timer.set', { dur: dur(m.seconds), label: m.label }));
      }
      case 'timer_list': {
        const items = (await timers.list()) || [];
        if (!items.length) return ok('timer_list', t('instant.timer.none'));
        const parts = items.slice(0, 8).map((x) => `${x.label || 'timer'} (${dur(Math.max(1, Math.round((new Date(x.endsAt).getTime() - d.getTime()) / 1000)))} left)`);
        return ok('timer_list', t('instant.timer.list', { items: parts.join(', ') }));
      }
      case 'timer_cancel': {
        let n = 0;
        if (m.label && !m.all) {
          const hit = ((await timers.list()) || []).find((x) => String(x.label || '').toLowerCase().includes(m.label));
          if (hit) n = (await timers.cancel(hit.id)) || 0;
        } else n = (await timers.cancel(null)) || 0;
        return ok('timer_cancel', n ? t('instant.timer.cancelled', { n }) : t('instant.timer.cancel.none'));
      }
      case 'open_app': pending = { kind: 'open_app', name: m.name, at: d.getTime() }; return ok('open_app', t('instant.open.confirm', { name: m.name }));
      case 'open_site': pending = { kind: 'open_site', name: m.site, url: m.url, at: d.getTime() }; return ok('open_site', t('instant.open.site.confirm', { name: m.site }));
      case 'stats': {
        const r = await toolbox.call('system_stats', {});
        const lines = r.ok ? statsLines(r.result) : [];
        if (!lines.length) return r.ok && r.result && r.result.note ? ok('stats', String(r.result.note)) : ok('stats', t('instant.stats.none'));
        return ok('stats', t('instant.stats.head', { lines: lines.map((l) => t('instant.stats.line', l)).join('. ') + '.' }));
      }
      case 'game_status': {
        const r = await toolbox.call('game_mode', { action: 'status' });
        if (!r.ok) return ok('game_status', t('instant.game.failed', { error: r.error }));
        if (r.result && r.result.status === 'unavailable') return ok('game_status', t('instant.game.unavailable'));
        return ok('game_status', t(r.result.on ? 'instant.game.on' : 'instant.game.off'));
      }
      case 'game_on': {
        const r = await toolbox.call('game_mode', { action: 'on' });
        if (!r.ok) return ok('game_on', t('instant.game.failed', { error: r.error }));
        if (r.result && r.result.status === 'unavailable') return ok('game_on', t('instant.game.unavailable'));
        return ok('game_on', t(r.result.already ? 'instant.game.already' : 'instant.game.on'));
      }
      case 'game_off': return ok('game_off', t('instant.game.cannotOff'));
      case 'undo': {
        if (lastTimer && timers) { const id = lastTimer.id; lastTimer = null; await timers.cancel(id); return ok('undo', t('instant.undo.done', { what: 'the timer' })); }
        const res = await toolbox.undo(1);
        if (!Array.isArray(res) || !res.length) return ok('undo', t('instant.undo.none'));
        const first = res[0];
        if (first.result !== 'ok') return ok('undo', t('instant.undo.failed', { error: first.message || 'unknown' }));
        return ok('undo', t('instant.undo.done', { what: String(first.description || first.action).replace(/^Undid: /, '') }));
      }
      default: return null;
    }
  }
  return { answer, wouldHandle, hasPending: () => !!pending };
}

module.exports = { createInstant, match };
