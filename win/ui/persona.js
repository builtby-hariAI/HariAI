// Built by Hari - MIT License
// Settings > Personality: pick sources, preview (counts only), review each section, save. The profile stays on this PC and is encrypted.
import { t } from './t.js';
import { h, liveRegion, say } from './core.js';

const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';

/** mount(pane, {api}) -> cleanup. */
export function mountPersona(pane, { api }) {
  const live = liveRegion();
  const box = h('div', { class: 'pe-box' });
  let busy = '';
  let offProgress = null;
  const fail = (e) => { busy = ''; say(live, e.message || t('persona.error')); draw(null, e.message); };

  async function draw(st, error) {
    try { st = st || await api.persona.status(); } catch (e) { box.replaceChildren(h('p', { class: 'hu-hint' }, e.message)); return; }
    box.textContent = '';
    if (error) box.append(h('div', { class: 'hu-callout', role: 'alert' }, h('p', { style: 'margin:0' }, error)));
    box.append(h('p', { class: 'hu-hint' }, st.sealed ? t('persona.private.sealed') : t('persona.private.plain')));
    if (st.hasProfile && !st.sections.length) {
      box.append(h('p', { class: 'hu-label' }, t('persona.have', { date: st.updated ? new Date(st.updated).toLocaleDateString() : '' })),
        h('div', { class: 'hu-actions' },
          h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { const text = await api.persona.preview(); box.append(h('pre', { class: 'pe-pre', tabindex: '0', 'aria-label': t('persona.preview') }, text)); } }, t('persona.view')),
          h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { await api.persona.remove(); say(live, t('persona.removed')); draw(); } }, t('persona.remove'))));
    }
    const reviewing = st.sections.length > 0;
    if (!reviewing) drawSources(st); else drawReview(st);
  }

  function drawSources(st) {
    box.append(h('h3', { class: 'dv-h' }, t('persona.sources')), h('p', { class: 'hu-hint' }, t('persona.sources.hint')));
    const add = (type, key) => h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { try { draw(await api.persona.addSource(type)); } catch (e) { fail(e); } } }, t(key));
    box.append(h('div', { class: 'hu-actions' }, add('vault', 'persona.add.vault'), add('chat', 'persona.add.chat'), add('text', 'persona.add.text'),
      h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: startInterview }, t('persona.add.interview'))));
    if (st.sources.length) {
      const ul = h('ul', { class: 'dv-list' });
      for (const s of st.sources) {
        const li = h('li', { class: 'pe-src' }, h('b', {}, t('persona.type.' + s.type)), ' ', h('span', { class: 'hu-hint' }, s.type === 'vault'
          ? t('persona.count.files', { n: s.files, name: base(s.path) }) : s.type === 'interview' ? t('persona.count.answers', { n: s.answers })
            : t('persona.count.messages', { n: s.messages, name: base(s.path) })));
        if (s.needsMe) {
          const sel = h('select', { 'aria-label': t('persona.me') }, h('option', { value: '' }, t('persona.me.pick')), ...Object.entries(s.authors).map(([a, n]) => h('option', { value: a }, `${a} (${n})`)));
          sel.addEventListener('change', async () => { if (sel.value) draw(await api.persona.setMe(s.id, [sel.value])); });
          li.append(h('div', {}, h('span', { class: 'hu-hint' }, t('persona.me') + ' '), sel));
        }
        if (s.type === 'vault') {
          const inp = h('input', { type: 'text', 'aria-label': t('persona.exclude'), placeholder: t('persona.exclude.placeholder'), maxlength: '200' });
          li.append(h('div', { class: 'pe-ex' }, inp, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { if (inp.value.trim()) draw(await api.persona.exclude(s.id, inp.value.trim())); } }, t('persona.exclude.add')),
            s.excludes && s.excludes.length ? h('span', { class: 'hu-hint' }, t('persona.excluded', { list: s.excludes.join(', ') })) : null));
        }
        ul.append(li);
      }
      const ready = st.sources.every((s) => !s.needsMe);
      const go = h('button', { class: 'hu-btn', type: 'button', disabled: !ready || !!busy, onclick: run }, t('persona.build'));
      const prog = h('span', { class: 'hu-hint', role: 'status' }, busy);
      box.append(ul, h('p', { class: 'hu-hint' }, t('persona.preview.note')), h('div', { class: 'hu-actions' }, go, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => draw(await api.persona.discard()) }, t('persona.discard'))), prog);
      if (!offProgress) offProgress = api.persona.onProgress((p) => { prog.textContent = t('persona.progress', { step: p.step, total: p.total }); });
    }
  }

  async function run() {
    busy = t('persona.building'); say(live, busy);
    try { const st = await api.persona.run(); busy = ''; say(live, t('persona.ready')); draw(st); } catch (e) { fail(e); }
  }

  async function startInterview() {
    try { drawInterview((await api.persona.startInterview()).questions); } catch (e) { fail(e); }
  }
  function drawInterview(questions) {
    box.textContent = '';
    if (!questions.length) { draw(); return; }
    const fields = questions.map((q) => ({ q, el: h('textarea', { rows: '2', maxlength: '600', 'aria-label': q.q }) }));
    box.append(h('h3', { class: 'dv-h' }, t('persona.interview')), h('p', { class: 'hu-hint' }, t('persona.interview.hint')),
      ...fields.map((f) => h('label', { class: 'hu-field' }, h('span', {}, f.q.q), f.el)),
      h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: async () => {
        const a = {}; for (const f of fields) a[f.q.id] = f.el.value;
        try { const r = await api.persona.answerInterview(a); if (r.questions.length) drawInterview(r.questions); else draw(r.view); } catch (e) { fail(e); }
      } }, t('common.next')), h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { await api.persona.discard(); draw(); } }, t('common.cancel'))));
    fields[0].el.focus();
  }

  function drawReview(st) {
    box.append(h('h3', { class: 'dv-h' }, t('persona.review')), h('p', { class: 'hu-hint' }, t('persona.review.hint')));
    for (const s of st.sections) {
      const card = h('section', { class: 'hu-card pe-sec', 'aria-labelledby': 'pe-' + s.id });
      card.append(h('h4', { id: 'pe-' + s.id, style: 'margin:0 0 6px' }, s.title, ' ', h('span', { class: 'hu-pill' }, t('persona.status.' + s.status))));
      const body = h('pre', { class: 'pe-pre', tabindex: '0' }, s.final || s.draft);
      card.append(body);
      const act = (key, fn, ghost = true) => h('button', { class: 'hu-btn' + (ghost ? ' hu-ghost' : ''), type: 'button', 'aria-label': t(key) + ': ' + s.title, onclick: fn }, t(key));
      const decide = async (action, text) => { try { draw(await api.persona.decide(s.id, action, text)); } catch (e) { fail(e); } };
      card.append(h('div', { class: 'hu-actions' }, act('persona.approve', () => decide('approve'), false), act('persona.edit', () => {
        const ta = h('textarea', { rows: '6', 'aria-label': t('persona.edit') + ': ' + s.title }, s.final || s.draft);
        card.replaceChildren(h('h4', { style: 'margin:0 0 6px' }, s.title), ta, h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: () => decide('edit', ta.value) }, t('persona.edit.save')), h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => draw() }, t('common.cancel'))));
        ta.focus();
      }), act('persona.reject', () => decide('reject'))));
      box.append(card);
    }
    const sync = h('input', { type: 'checkbox', id: 'pe-sync' });
    const saveBtn = h('button', { class: 'hu-btn', type: 'button', disabled: st.pending.length > 0, onclick: async () => {
      try { const r = await api.persona.save({ sync: sync.checked }); say(live, t('persona.saved')); draw(r); } catch (e) { fail(e); }
    } }, t('persona.save'));
    box.append(h('label', { class: 'pe-check', for: 'pe-sync' }, sync, ' ', t('persona.sync')), h('p', { class: 'hu-hint' }, t('persona.sync.hint')),
      h('div', { class: 'hu-actions' }, saveBtn, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => draw(await api.persona.discard()) }, t('persona.discard'))),
      st.pending.length ? h('p', { class: 'hu-hint' }, t('persona.pending', { n: st.pending.length })) : null);
  }

  pane.append(h('h2', { style: 'margin-top:22px' }, t('persona.title')), h('p', { class: 'hu-hint' }, t('persona.intro')), box, live);
  draw();
  return () => { if (offProgress) offProgress(); };
}
