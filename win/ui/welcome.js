// Built by Hari - MIT License
// The welcome: the first thing a new person sees, once. One calm screen: the face, two short lines, one button.
// Continue, Enter or Esc move on to the first-run cards; nothing is asked and nothing is switched on here.
import { t } from './t.js';
import { h } from './core.js';

/** The two lines. With a name already known (a re-install that kept settings) the first line greets by name; never a built-in name. */
export function welcomeLines(name) {
  const clean = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 40);
  return { title: clean ? { key: 'welcome.title.named', name: clean } : { key: 'welcome.title' }, lead: 'welcome.lead' };
}

/** mount(el, {api, onDone}) -> {destroy}. Marks the welcome as seen (settings.welcomed) and calls onDone() once. */
export function mount(el, { api, onDone }) {
  const title = h('h1', { class: 'wl-title', id: 'wl-h', tabindex: '-1' });
  const lead = h('p', { class: 'wl-lead' }, t('welcome.lead'));
  let done = false;
  const go = async () => {
    if (done) return; done = true;
    document.removeEventListener('keydown', onKey);
    try { await api.settings.set({ welcomed: true }); } catch { /* shown again next time: harmless */ }
    if (onDone) onDone();
  };
  const onKey = (e) => { if (e.key === 'Escape' || (e.key === 'Enter' && e.target === document.body)) { e.preventDefault(); go(); } };
  const btn = h('button', { class: 'btn lg wl-go', type: 'button', onclick: go }, t('welcome.go'));
  const root = h('section', { class: 'wl-root', 'aria-labelledby': 'wl-h' },
    h('div', { class: 'wl-face', 'aria-hidden': 'true' }, h('span', { class: 'orb' }, h('span', { class: 'eyes' }, h('i'), h('i')))),
    h('div', { class: 'wl-text' }, title, lead),
    h('div', { class: 'wl-actions' }, btn, h('p', { class: 'wl-hint' }, t('welcome.hint'))),
    h('p', { class: 'wl-foot' }, t('app.builtBy')));
  const setTitle = (name) => { const l = welcomeLines(name).title; title.textContent = t(l.key, l.name ? { name: l.name } : undefined); };
  setTitle('');
  Promise.resolve(api.settings.get()).then((s) => setTitle(s && s.name)).catch(() => {});
  el.append(root);
  document.addEventListener('keydown', onKey);
  btn.focus({ preventScroll: true });
  return { destroy() { done = true; document.removeEventListener('keydown', onKey); root.remove(); } };
}
