// Built by Hari - MIT License
// "Learned today" card: facts HariAI wants to remember, waiting for Keep / Edit / Forget (Hari: ask before saving).
// Nothing on this card is memory yet. Every button has a name that says which fact it is for.
import { t } from './t.js';
import { h, liveRegion, say } from './core.js';

/** Keep the Actions tab count up to date. Returns a stop function. */
export function watchCount(api, cb) {
  const pull = async () => { try { cb((await api.learned.list()).length); } catch { /* none */ } };
  const off = api.learned.onChange((p) => { if (p && typeof p.count === 'number') cb(p.count); else pull(); });
  pull();
  return () => { if (off) off(); };
}

/** mount(el, {api}) -> {destroy, refresh}. Puts the card at the top of `el`. */
export function mount(el, { api, append = false }) {
  const root = h('section', { class: 'ln-card hu-card', 'aria-labelledby': 'ln-title' });
  const count = h('span', { class: 'hu-pill' });
  const list = h('ul', { class: 'ln-list' });
  const live = liveRegion();
  root.append(h('div', { class: 'ln-head' }, h('h2', { id: 'ln-title', class: 'ln-title' }, t('learned.title')), count), h('p', { class: 'hu-hint' }, t('learned.sub')), list, live);
  if (append) el.append(root); else el.prepend(root);
  let dead = false; let editing = null;

  async function refresh() {
    let items = []; try { items = await api.learned.list(); } catch { /* none */ }
    if (dead) return;
    count.textContent = t('learned.count', { n: items.length }); count.hidden = !items.length;
    list.textContent = '';
    if (!items.length) { list.append(h('li', { class: 'ln-empty' }, t('learned.empty'))); return; }
    for (const it of items) list.append(row(it));
  }

  function row(it) {
    const name = (action) => t('learned.item.for', { action, fact: it.fact });
    if (editing === it.id) {
      const input = h('input', { type: 'text', class: 'ln-input', value: it.fact, maxlength: '300', 'aria-label': t('learned.fact.label'), autocomplete: 'off', spellcheck: 'true' });
      const save = async () => { const ok = await keep(it, input.value); if (ok) editing = null; };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { editing = null; refresh(); } });
      queueMicrotask(() => input.focus());
      return h('li', { class: 'ln-row' }, input, h('div', { class: 'hu-actions' },
        h('button', { class: 'hu-btn', type: 'button', onclick: save }, t('learned.save')),
        h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => { editing = null; refresh(); } }, t('learned.cancel'))));
    }
    return h('li', { class: 'ln-row' }, h('p', { class: 'ln-fact' }, it.fact), h('div', { class: 'hu-actions' },
      h('button', { class: 'hu-btn', type: 'button', 'aria-label': name(t('learned.keep')), onclick: () => keep(it) }, t('learned.keep')),
      h('button', { class: 'hu-btn hu-ghost', type: 'button', 'aria-label': name(t('learned.edit')), onclick: () => { editing = it.id; refresh(); } }, t('learned.edit')),
      h('button', { class: 'hu-btn hu-ghost', type: 'button', 'aria-label': name(t('learned.forget')), onclick: () => forget(it) }, t('learned.forget'))));
  }

  async function keep(it, text) {
    let r; try { r = await api.learned.keep(it.id, text); } catch (e) { r = { ok: false, reason: e.message }; }
    if (r.ok) say(live, (r.conflictsWith && r.conflictsWith.length) ? t('learned.kept.conflict') : t('learned.kept', { fact: text || it.fact }));
    else say(live, t('learned.error', { why: r.reason || '' }));
    await refresh();
    return !!r.ok;
  }
  async function forget(it) { try { await api.learned.forget(it.id); } catch { /* gone */ } say(live, t('learned.forgot', { fact: it.fact })); await refresh(); }

  const off = api.learned.onChange(() => { if (editing === null) refresh(); });
  refresh();
  return { refresh, destroy() { dead = true; if (off) off(); root.remove(); } };
}
