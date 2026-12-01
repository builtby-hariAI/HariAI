// Built by Hari - MIT License
// The welcome: the first thing a new person sees, once. One calm screen: the face, two short lines, "What should I call you?" and one button.
// Continue or Enter saves the name (empty is fine) and moves on to the first-run cards; Esc moves on without saving a name.
// Nothing is switched on here.
import { t } from './t.js';
import { h } from './core.js';

const clean = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);

/** The two lines. With a name already known (a re-install that kept settings) the first line greets by name; never a built-in name. */
export function welcomeLines(name) {
  const c = clean(name);
  return { title: c ? { key: 'welcome.title.named', name: c } : { key: 'welcome.title' }, lead: 'welcome.lead' };
}

/** What Continue saves: the field, tidied (max 40 characters, no control characters); an empty field is allowed and saves ''. */
export function welcomeSave(fieldValue) { return { welcomed: true, name: clean(fieldValue) }; }

/** The field's starting value: a name already saved wins, then the main process's suggestion (installer file or Windows account), else ''. */
export function welcomePrefill(savedName, suggested) { return clean(savedName) || clean(suggested); }

/** mount(el, {api, onDone}) -> {destroy}. Marks the welcome as seen (settings.welcomed), saves the name and calls onDone() once. */
export function mount(el, { api, onDone }) {
  const title = h('h1', { class: 'wl-title', id: 'wl-h', tabindex: '-1' });
  const lead = h('p', { class: 'wl-lead' }, t('welcome.lead'));
  const field = h('input', { class: 'wl-name', type: 'text', id: 'wl-name', maxlength: '40', autocomplete: 'off', spellcheck: 'false', placeholder: t('welcome.name.placeholder'), 'aria-label': t('welcome.name.label') });
  let done = false; let touched = false;
  field.addEventListener('input', () => { touched = true; });
  const finish = async (patch) => {
    if (done) return; done = true;
    document.removeEventListener('keydown', onKey);
    try { await api.settings.set(patch); } catch { /* shown again next time: harmless */ }
    if (onDone) onDone();
  };
  const go = () => finish(welcomeSave(field.value));
  const skip = () => finish({ welcomed: true });
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); skip(); }
    else if (e.key === 'Enter' && (e.target === document.body || e.target === field)) { e.preventDefault(); go(); }
  };
  const btn = h('button', { class: 'btn lg wl-go', type: 'button', onclick: go }, t('welcome.go'));
  const root = h('section', { class: 'wl-root', 'aria-labelledby': 'wl-h' },
    h('div', { class: 'wl-face', 'aria-hidden': 'true' }, h('span', { class: 'orb' }, h('span', { class: 'eyes' }, h('i'), h('i')))),
    h('div', { class: 'wl-text' }, title, lead),
    h('div', { class: 'wl-ask' }, h('label', { class: 'wl-ask-label', for: 'wl-name' }, t('welcome.name.label')), field),
    h('div', { class: 'wl-actions' }, btn, h('p', { class: 'wl-hint' }, t('welcome.hint'))),
    h('p', { class: 'wl-foot' }, t('app.builtBy')));
  const setTitle = (name) => { const l = welcomeLines(name).title; title.textContent = t(l.key, l.name ? { name: l.name } : undefined); };
  setTitle('');
  const ask = (f) => { try { return Promise.resolve(f()).catch(() => ''); } catch { return Promise.resolve(''); } };
  Promise.all([ask(() => api.settings.get().then((s) => s && s.name)), ask(() => (api.app && api.app.suggestName ? api.app.suggestName() : ''))]).then(([saved, suggested]) => {
    setTitle(saved);
    if (!touched && !field.value) field.value = welcomePrefill(saved, suggested);   // never over something already typed
  });
  el.append(root);
  document.addEventListener('keydown', onKey);
  field.focus({ preventScroll: true });
  return { destroy() { done = true; document.removeEventListener('keydown', onKey); root.remove(); } };
}
