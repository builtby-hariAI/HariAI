// Built by Hari - MIT License
// Settings > AI > Pair a device. Both screens show the SAME 6 digits; each person types the digits they see on the OTHER screen and confirms.
// (The backend commits first and reveals after, so a "yes" button alone can never pair.)
import { t } from './t.js';
import { h, liveRegion, say } from './core.js';

const group = (c) => `${c.slice(0, 3)} ${c.slice(3)}`;

/** The text shown for one pairing state. Pure, so tests can check every stage. */
export function describe(st) {
  switch (st && st.stage) {
    case 'waiting': return st.role === 'host' ? { key: 'pair.waiting.host', vars: { address: st.address || '' } } : { key: 'pair.waiting.join', vars: {} };
    case 'show': return st.role === 'host' ? { key: 'pair.show.host', vars: {} } : { key: 'pair.show.join', vars: {} };
    case 'confirm': return { key: 'pair.confirm', vars: { name: st.peerName || '' } };
    case 'checking': return { key: 'pair.checking', vars: {} };
    case 'done': return { key: 'pair.done', vars: { name: st.name || '' } };
    case 'failed': return { key: 'pair.failed', vars: { why: st.message || '' } };
    default: return { key: 'pair.idle', vars: {} };
  }
}

/** mount(pane, {api}) -> cleanup */
export function mountPairing(pane, { api }) {
  const live = liveRegion();
  const box = h('div', { class: 'pr-box hu-card' });
  const addr = h('input', { type: 'text', id: 'pr-addr', class: 'pr-addr', autocomplete: 'off', spellcheck: 'false', placeholder: '100.64.0.2:47821', 'aria-label': t('pair.address') });
  pane.append(h('h2', { style: 'margin-top:22px' }, t('pair.title')), h('p', { class: 'hu-hint' }, t('pair.intro')), box, live);
  let last = ''; let dead = false;

  async function act(fn) { try { await fn(); } catch (e) { say(live, e.message); box.querySelector('.pr-err')?.replaceChildren(e.message); } }

  function draw(st) {
    if (dead) return;
    const d = describe(st); const stage = (st && st.stage) || 'idle';
    box.textContent = '';
    box.append(h('p', { class: 'pr-status', role: 'status', 'aria-live': 'polite' }, t(d.key, d.vars)));
    if (st && st.code && (stage === 'show' || stage === 'confirm' || stage === 'checking')) {
      box.append(h('div', { class: 'pr-code', role: 'group', 'aria-label': t('pair.code.label', { code: st.code.split('').join(' ') }) }, group(st.code)));
    }
    const needsDigits = stage === 'confirm' || (stage === 'show' && st.role === 'join');
    if (needsDigits) {
      const input = h('input', { type: 'text', id: 'pr-digits', class: 'pr-digits', inputmode: 'numeric', maxlength: '7', autocomplete: 'off', 'aria-label': t('pair.type') });
      const err = h('p', { class: 'pr-err hu-hint', role: 'alert' });
      const go = () => act(async () => { try { await api.pairing.confirm(input.value); } catch (e) { err.textContent = t('pair.type.bad'); } });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      box.append(h('label', { class: 'hu-field' }, h('span', {}, t('pair.type')), input), err, h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: go }, t('pair.confirm.btn'))));
      queueMicrotask(() => { if (!box.contains(document.activeElement) || document.activeElement === document.body) input.focus(); });
    }
    if (stage === 'idle' || stage === 'failed' || stage === 'done') {
      box.append(h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: () => act(() => api.pairing.host()) }, t('pair.host')),
        h('label', { class: 'hu-field' }, h('span', {}, t('pair.address')), addr),
        h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => act(() => api.pairing.join(addr.value)) }, t('pair.join'))));
    } else box.append(h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => act(() => api.pairing.cancel()) }, t('common.cancel'))));
    const spoken = t(d.key, d.vars) + (st && st.code ? ' ' + t('pair.code.label', { code: st.code.split('').join(' ') }) : '');
    if (spoken !== last) { last = spoken; say(live, spoken); }
  }
  const off = api.pairing.onState(draw);
  api.pairing.state().then(draw, () => draw({ stage: 'idle' }));
  return () => { dead = true; if (off) off(); };
}
