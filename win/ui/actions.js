// Built by Hari - MIT License
// Actions panel: what the AI did (newest first), an Undo button on each undoable row, and a dry-run switch.
// Strings live in actions.locale.json (merge into locales/en.json); this file also falls back to that file if a key is missing.
import { t } from './t.js';
import { h, toggle, liveRegion, say } from './core.js';

let defaults = null;
async function loadDefaults() {
  if (defaults) return defaults;
  try { defaults = await (await fetch(new URL('./actions.locale.json', import.meta.url))).json(); } catch { defaults = {}; }
  return defaults;
}
/** t() first (the host's locale), then the bundled English, then the key. */
function tr(key, vars) {
  const s = t(key, vars);
  if (s !== key || !defaults || !(key in defaults)) return s;
  return defaults[key].replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
}

/** "3 min ago" from an ISO time; falls back to the clock time. */
export function ago(iso, now = Date.now()) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const s = Math.round((ms - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const a = Math.abs(s);
  if (a < 60) return rtf.format(Math.round(s / 1), 'second');
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

/**
 * mount(el, {api, onClose}) -> {refresh, destroy}
 * api.actions.list(limit) -> [{time, action, target, result, dry_run, description, id, undoable, undone}]
 * api.actions.undo(id) -> [{id, result:'ok'|'error', description, message?}]
 * api.actions.getDryRun() -> boolean ; api.actions.setDryRun(bool)
 */
export function mount(el, { api, onClose } = {}) {
  const A = api.actions;
  const root = h('section', { class: 'ac-root', 'aria-labelledby': 'ac-title' });
  const live = liveRegion();
  const list = h('ul', { class: 'ac-list' });
  const body = h('div', { class: 'ac-body' });
  let dead = false;

  const dryRow = toggle('', false, async (on) => {
    try { await A.setDryRun(on); say(live, tr(on ? 'actions.dry.on' : 'actions.dry.off')); } catch { say(live, tr('actions.error.generic')); }
    renderBanner(on);
  });
  const banner = h('div', { class: 'ac-banner', role: 'note' });
  function renderBanner(on) { banner.hidden = !on; banner.textContent = on ? tr('actions.dry.banner') : ''; }
  // fill the switch label after strings load
  function setDryLabel() {
    dryRow.querySelector('.hu-label').textContent = tr('actions.dry.label');
    const hint = dryRow.querySelector('.hu-hint') || dryRow.querySelector('.hu-row-text').appendChild(h('div', { class: 'hu-hint' }));
    hint.textContent = tr('actions.dry.hint');
  }

  const refreshBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => refresh() }, '');
  const head = h('header', { class: 'ac-head' },
    h('div', {}, h('h2', { id: 'ac-title', class: 'ac-title' }, ''), h('p', { class: 'ac-sub' }, '')),
    h('div', { class: 'ac-head-btns' }, refreshBtn, onClose ? h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => onClose() }, '') : null));
  root.append(head, h('div', { class: 'hu-card ac-card' }, dryRow, banner), body, live);
  el.append(root);

  function labels() {
    head.querySelector('.ac-title').textContent = tr('actions.title');
    head.querySelector('.ac-sub').textContent = tr('actions.sub');
    refreshBtn.textContent = tr('actions.refresh');
    const close = head.querySelectorAll('.hu-ghost')[1];
    if (close) close.textContent = tr('actions.close');
    setDryLabel();
  }

  function row(a) {
    const bad = a.result !== 'ok';
    const status = a.dry_run ? tr('actions.status.dry') : a.result === 'denied' ? tr('actions.status.denied') : bad ? tr('actions.status.failed') : a.undone ? tr('actions.status.undone') : '';
    const btn = a.undoable
      ? h('button', { class: 'hu-btn', type: 'button', 'aria-label': tr('actions.undo.for', { what: a.description }), onclick: (ev) => doUndo(a, ev.currentTarget) }, tr('actions.undo'))
      : null;
    return h('li', { class: 'ac-row' + (bad ? ' ac-bad' : '') + (a.undone || a.dry_run ? ' ac-dim' : ''), 'data-id': a.id || false },
      h('div', { class: 'ac-main' },
        h('div', { class: 'ac-desc' }, a.description),
        h('div', { class: 'ac-meta' }, h('time', { datetime: a.time }, ago(a.time)), status ? h('span', { class: 'pill' }, status) : null)),
      btn);
  }

  async function doUndo(a, btn) {
    btn.disabled = true;
    const rows = [...list.querySelectorAll('.ac-row')];
    const at = rows.findIndex((r) => r.contains(btn));
    try {
      const r = (await A.undo(a.id))[0];
      if (r && r.result === 'ok') say(live, tr('actions.undo.ok', { what: a.description }));
      else say(live, tr('actions.undo.fail', { what: a.description, why: (r && r.message) || tr('actions.error.generic') }));
    } catch { say(live, tr('actions.error.generic')); }
    await refresh(true);
    // Keep keyboard focus in the panel: next row's Undo, else the status line.
    const fresh = [...list.querySelectorAll('.ac-row')];
    const target = (fresh[at] && fresh[at].querySelector('.hu-btn')) || list.querySelector('.hu-btn') || live;
    if (target === live) live.setAttribute('tabindex', '-1');
    target.focus();
  }

  async function refresh(keepAnnouncement) {
    let rows;
    try { rows = await A.list(20); } catch { body.replaceChildren(h('p', { class: 'ac-empty' }, tr('actions.error.load'))); return; }
    if (dead) return;
    list.replaceChildren(...rows.map(row));
    body.replaceChildren(rows.length ? list : h('p', { class: 'ac-empty' }, tr('actions.empty')));
    if (!keepAnnouncement) say(live, tr('actions.count', { n: rows.length }));
  }

  (async () => {
    await loadDefaults();
    labels();
    try { const on = !!(await A.getDryRun()); dryRow.setChecked(on); renderBanner(on); } catch { renderBanner(false); }
    await refresh(true);
  })();

  // "3 min ago" stays true while the panel is open.
  const timer = setInterval(() => { for (const tm of root.querySelectorAll('time[datetime]')) tm.textContent = ago(tm.getAttribute('datetime')); }, 60000);
  return { refresh, destroy() { dead = true; clearInterval(timer); root.remove(); } };
}
