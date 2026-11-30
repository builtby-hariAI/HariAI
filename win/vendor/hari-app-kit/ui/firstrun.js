// Built by Hari - MIT License
// First run: name, theme, a short tour, then a finish card. An app with an `ai` plugin gets one extra card.
import { t } from './t.js';
import { h, applyTheme, themePicker } from './core.js';
import { getConfig } from './appconfig.js';

const GENERIC_TOUR = 3;

/**
 * mount(el, {api, onDone}) -> {destroy}
 * onDone({openAi: boolean}) is called when the user finishes. openAi is true only if an AI plugin asked for setup.
 */
export function mount(el, { api, onDone }) {
  const cfg = getConfig();
  const tour = (cfg.tour && cfg.tour.length)
    ? cfg.tour
    : Array.from({ length: GENERIC_TOUR }, (_, i) => ({ title: t(`firstrun.tour.${i + 1}.title`), body: t(`firstrun.tour.${i + 1}.body`) }));
  const fr = cfg.ai && cfg.ai.firstRun; // {title, body, points:[], yes, no} (already translated strings)
  const last = 2 + tour.length;          // index of the final card
  const root = h('div', { class: 'hu-root' });
  el.append(root);
  const state = { step: 0, name: '', theme: 'system' };
  api.settings.get().then((s) => {
    state.theme = s.theme || 'system'; state.name = s.name || '';
    applyTheme(state.theme); render();
  });

  const finish = async (openAi) => {
    await api.settings.set({ name: state.name.trim(), theme: state.theme, firstRunDone: true });
    onDone && onDone({ openAi });
  };

  function render() {
    root.textContent = '';
    const s = state.step;
    const card = h('section', { class: 'hu-card hu-wrap', 'aria-labelledby': 'fr-h' });
    const dots = h('div', { class: 'hu-dots', 'aria-hidden': 'true' });
    for (let i = 0; i <= last; i++) dots.append(h('i', { class: i <= s ? 'on' : '' }));
    card.append(dots, h('div', { class: 'hu-muted' }, t('common.stepOf', { n: s + 1, total: last + 1 })));
    const actions = h('div', { class: 'hu-actions hu-end' });
    const back = () => h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => { state.step--; render(); } }, t('common.back'));
    const next = (label = t('common.next')) => h('button', { class: 'hu-btn', type: 'button', onclick: () => { state.step++; render(); } }, label);
    let focus;

    if (s === 0) {
      const input = h('input', { type: 'text', id: 'fr-name', value: state.name, placeholder: t('firstrun.name.placeholder'), autocomplete: 'off', maxlength: '40' });
      input.addEventListener('input', () => { state.name = input.value; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { state.step++; render(); } });
      card.append(h('h1', { id: 'fr-h' }, t('firstrun.title')), h('h2', {}, t('firstrun.name.title')),
        h('p', { class: 'hu-hint' }, t('firstrun.name.hint')),
        h('label', { class: 'hu-field' }, h('span', {}, t('firstrun.name.label')), input));
      actions.append(next());
      focus = input;
    } else if (s === 1) {
      card.append(h('h2', { id: 'fr-h', tabindex: '-1' }, t('firstrun.theme.title')), h('p', { class: 'hu-hint' }, t('firstrun.theme.hint')),
        themePicker(state.theme, (v) => { state.theme = v; applyTheme(v); }));
      actions.append(back(), next());
    } else if (s < last) {
      const step = tour[s - 2];
      const head = h('h2', { id: 'fr-h', tabindex: '-1' }, step.title);
      card.append(head, h('p', {}, step.body));
      actions.append(back(), next());
      focus = head;
    } else if (fr) {
      const head = h('h2', { id: 'fr-h', tabindex: '-1' }, fr.title);
      card.append(head, h('p', {}, state.name.trim() ? t('firstrun.hello', { name: state.name.trim() }) : ''), h('p', {}, fr.body),
        h('ul', { class: 'hu-list' }, (fr.points || []).map((p) => h('li', {}, p))));
      actions.append(back(),
        h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => finish(false) }, fr.no),
        h('button', { class: 'hu-btn', type: 'button', onclick: () => finish(true) }, fr.yes));
      focus = head;
    } else {
      const head = h('h2', { id: 'fr-h', tabindex: '-1' }, t('firstrun.done.title'));
      card.append(head, h('p', {}, state.name.trim() ? t('firstrun.hello', { name: state.name.trim() }) : ''), h('p', {}, t('firstrun.done.body')));
      actions.append(back(), h('button', { class: 'hu-btn', type: 'button', onclick: () => finish(false) }, t('common.done')));
      focus = head;
    }
    card.append(actions);
    root.append(card, h('div', { class: 'hu-footer' }, t('app.builtBy')));
    (focus || card.querySelector('h2')).focus();
  }

  render();
  return { destroy() { root.remove(); } };
}
