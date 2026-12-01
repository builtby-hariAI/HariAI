// Built by Hari - MIT License
// Settings > AI > Memory: what HariAI remembers. Search, Edit, Forget, "Clear all" (with a confirmation), plus the "Learned today" queue
// (facts waiting for a Keep). Nothing is saved without the person's OK.
import { t } from './t.js';
import { h, liveRegion, say } from './core.js';
import * as learnedUI from './learned.js';

/** mount(pane, {api}) -> cleanup */
export function mountMemory(pane, { api }) {
  const root = h('section', { class: 'mb-root', 'aria-labelledby': 'mb-title' });
  const live = liveRegion();
  const list = h('ul', { class: 'mb-list' });
  const search = h('input', { type: 'search', class: 'mb-search', id: 'mb-search', 'aria-label': t('memory.search'), placeholder: t('memory.search'), autocomplete: 'off', spellcheck: 'false' });
  const clearBox = h('div', { class: 'hu-callout hu-info', role: 'group', 'aria-labelledby': 'mb-clear-t', hidden: true });
  const clearBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => askClear() }, t('memory.clear'));
  const count = h('span', { class: 'hu-pill' });
  root.append(h('h2', { id: 'mb-title', style: 'margin-top:22px' }, t('memory.title')), h('p', { class: 'hu-hint' }, t('memory.intro')));
  pane.append(root);
  const learned = learnedUI.mount(root, { api, append: true });
  root.append(h('div', { class: 'mb-head' }, h('h3', { class: 'dv-h' }, t('memory.saved')), count), search, list, h('div', { class: 'hu-actions' }, clearBtn), clearBox, live);

  let all = []; let editing = null; let dead = false;
  const same = (a, b) => a === b;

  async function refresh() {
    try { all = await api.memory.list(); } catch { all = []; }
    if (!dead) draw();
  }
  function draw() {
    const q = search.value.trim().toLowerCase();
    const shown = all.filter((m) => !q || m.fact.toLowerCase().includes(q));
    count.textContent = t('memory.count', { n: all.length }); count.hidden = !all.length;
    clearBtn.disabled = !all.length;
    list.textContent = '';
    if (!all.length) { list.append(h('li', { class: 'mb-empty' }, t('memory.empty'))); return; }
    if (!shown.length) { list.append(h('li', { class: 'mb-empty' }, t('memory.nomatch'))); return; }
    for (const m of shown) list.append(row(m));
  }
  const meta = (m) => [m.date && m.date !== '1970-01-01' ? m.date : '', m.imported ? t('memory.imported') : ''].filter(Boolean).join(' - ');

  function row(m) {
    const name = (a) => t('memory.item.for', { action: a, fact: m.fact });
    if (editing === m.fact) {
      const input = h('input', { type: 'text', class: 'mb-input', value: m.fact, maxlength: '300', 'aria-label': t('memory.edit.label'), autocomplete: 'off' });
      const save = async () => {
        const r = await api.memory.edit(m.fact, input.value);
        if (r.status === 'replaced') { editing = null; say(live, t('memory.saved.msg')); await refresh(); }
        else say(live, t('memory.edit.' + (r.status === 'rejected' ? 'rejected' : r.status === 'duplicate' ? 'duplicate' : 'missing'), { why: r.reason || '' }));
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { editing = null; draw(); } });
      queueMicrotask(() => input.focus());
      return h('li', { class: 'mb-row' }, input, h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: save }, t('memory.edit.save')), h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => { editing = null; draw(); } }, t('common.cancel'))));
    }
    const dis = !!m.imported;
    return h('li', { class: 'mb-row' }, h('p', { class: 'mb-fact' }, m.fact), h('p', { class: 'hu-hint' }, meta(m)),
      dis ? h('p', { class: 'hu-hint' }, t('memory.imported.hint')) : h('div', { class: 'hu-actions' },
        h('button', { class: 'hu-btn hu-ghost', type: 'button', 'aria-label': name(t('memory.edit')), onclick: () => { editing = m.fact; draw(); } }, t('memory.edit')),
        h('button', { class: 'hu-btn hu-ghost', type: 'button', 'aria-label': name(t('memory.forget')), onclick: async () => { await api.memory.forget(m.fact); say(live, t('memory.forgot', { fact: m.fact })); await refresh(); } }, t('memory.forget'))));
  }

  function askClear() {
    clearBox.textContent = '';
    const no = h('button', { class: 'hu-btn', type: 'button', onclick: () => { clearBox.hidden = true; clearBtn.focus(); } }, t('common.cancel'));
    const yes = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => {
      const r = await api.memory.clear(); clearBox.hidden = true; say(live, t('memory.cleared', { n: r.removed || 0 })); await refresh(); clearBtn.focus();
    } }, t('memory.clear.yes'));
    clearBox.append(h('strong', { id: 'mb-clear-t' }, t('memory.clear.title')), h('p', {}, t('memory.clear.body', { n: all.length })), h('div', { class: 'hu-actions' }, no, yes));
    clearBox.addEventListener('keydown', (e) => { if (e.key === 'Escape') { clearBox.hidden = true; clearBtn.focus(); } });
    clearBox.hidden = false; no.focus();     // the safe choice has the focus
  }

  search.addEventListener('input', draw);
  const off = api.memory.onChange(() => { if (editing === null) refresh(); });
  refresh();
  return () => { dead = true; if (off) off(); learned.destroy(); root.remove(); };
}
