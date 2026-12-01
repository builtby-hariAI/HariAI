// Built by Hari - MIT License
// Settings, paged: a left list in two groups ("Your assistant", "This app") and one page at a time.
// The pages of "Your assistant" come from the AI plugin (app.ai.js); the pages of "This app" are drawn here.
// Uses the kit's pure state, report and appconfig modules; the kit's own one-column Settings view is not used.
import { t } from './t.js';
import * as core from './core.js';
import { icon } from './icons.js';
import { mountReport } from '../vendor/hari-app-kit/ui/report.js';
import { getConfig } from '../vendor/hari-app-kit/ui/appconfig.js';
import { normalize, showBuiltBy } from '../vendor/hari-app-kit/ui/state.js';
import { mountLicenses } from './licenses.js';
import { watchCount } from './learned.js';
import { GROUPS, pickPage, stepPage } from './settingspages.js';

const { h, applyTheme, themePicker, toggle, choice, liveRegion, say } = core;

/** mount(el, {api, page?}) -> {destroy, select(pageId)} */
export function mount(el, { api, page }) {
  const cfg = getConfig();
  const root = h('div', { class: 'hu-root' });
  el.append(root);
  const live = liveRegion();
  const cleanups = [];
  let S = normalize(), current = pickPage(page), version = '', learnedN = 0, countPill = null;

  const save = async (patch) => { Object.assign(S, patch); await api.settings.set(patch); say(live, t('settings.saved')); };

  const pages = {
    appearance(p) {
      const name = h('input', { type: 'text', id: 'st-name', value: S.name || '', maxlength: '40', autocomplete: 'off' });
      name.addEventListener('change', () => save({ name: name.value.trim() }));
      const theme = themePicker(S.theme, (v) => { save({ theme: v }); applyTheme(v); });
      theme.classList.add('tones');
      p.append(
        h('section', { class: 'hu-card' }, h('label', { class: 'hu-field' }, h('span', {}, t('appearance.name')), name), h('p', { class: 'hu-hint' }, t('appearance.name.hint'))),
        h('section', { class: 'hu-card' }, theme, toggle(t('appearance.builtBy'), S.showBuiltByHari, (v) => { save({ showBuiltByHari: v }); drawFooter(); }, t('appearance.builtBy.hint'))));
    },

    updates(p) {
      const status = h('div', { class: 'hu-muted', role: 'status', 'aria-live': 'polite' });
      const badge = h('div');
      const btn = h('button', { class: 'hu-btn', type: 'button', onclick: () => api.updates.check() }, t('updates.check'));
      const draw = (u) => {
        badge.textContent = '';
        btn.disabled = u.state === 'checking' || u.state === 'paused';
        status.textContent = {
          none: t('updates.upToDate'), checking: t('updates.checking'), error: t('updates.error'),
          downloading: t('updates.downloading', { version: u.version || '' }), paused: t('updates.paused'),
        }[u.state] || '';
        if (u.state === 'ready') badge.append(h('span', { class: 'hu-badge' }, t('updates.ready')), h('p', { class: 'hu-hint' }, t('updates.ready.body', { version: u.version })));
        if (u.paused && u.state !== 'paused') badge.append(h('p', { class: 'hu-hint' }, t('updates.paused')));
      };
      cleanups.push(api.updates.onChange(draw));
      p.append(h('section', { class: 'hu-card' },
        h('p', { class: 'hu-label' }, t('updates.current', { version })),
        choice('channel', t('updates.channel'), [
          { value: 'stable', label: t('updates.channel.stable'), hint: t('updates.channel.stable.hint') },
          { value: 'beta', label: t('updates.channel.beta'), hint: t('updates.channel.beta.hint') },
        ], S.channel, (v) => save({ channel: v })),
        h('div', { class: 'hu-actions' }, btn), status, badge, h('p', { class: 'hu-hint' }, t('updates.note'))));
      api.updates.getState().then(draw);
    },

    privacy(p) {
      p.append(h('div', { class: 'hu-callout hu-info' }, icon('lock'), h('div', {}, h('strong', {}, t('privacy.local.title')), h('p', {}, t('privacy.local.body')))));
    },

    advanced(p) {
      const c = h('section', { class: 'hu-card' });
      mountReport(c, api);
      p.append(c);
    },

    about(p) {
      p.append(h('section', { class: 'hu-card' },
        h('p', { class: 'hu-label' }, t('app.name')), h('p', {}, h('span', { class: 'hu-ver' }, t('about.version', { version }))),
        h('p', {}, t('about.body')), h('p', { class: 'hu-pill' }, t('about.builtBy'))));
      mountLicenses(p, { api });
    },
  };

  const footer = h('div', { class: 'hu-footer' });
  const drawFooter = () => { footer.hidden = !showBuiltBy(S, current); footer.textContent = footer.hidden ? '' : t('app.builtBy'); };
  const pane = h('div', { class: 'stack', id: 'settings-pane', tabindex: '-1' });
  const nav = h('nav', { class: 'nav', 'aria-label': t('settings.nav') });

  function drawNav() {
    nav.textContent = '';
    countPill = null;
    for (const g of GROUPS) {
      nav.append(h('span', { class: 'grp' }, t('settings.group.' + g.id)));
      for (const pg of g.pages) {
        const b = h('button', { type: 'button', 'data-page': pg.id, 'aria-current': pg.id === current ? 'page' : 'false', onclick: () => go(pg.id, true) }, icon(pg.icon), t('settings.tab.' + pg.id));
        if (pg.id === 'memory') { countPill = h('span', { class: 'pill count', hidden: learnedN < 1 }, t('learned.count', { n: learnedN })); b.append(countPill); }
        nav.append(b);
      }
    }
  }

  async function drawPage() {
    cleanups.splice(0).forEach((f) => f());
    pane.textContent = '';
    pane.append(h('header', {}, h('h1', { class: 'ttl' }, t('settings.tab.' + current)), h('p', { class: 'sub' }, t('settings.sub.' + current))));
    const ctx = { api, settings: S, save, ...core };
    if (pages[current]) pages[current](pane);
    else if (cfg.ai && cfg.ai.mountPage) { const off = cfg.ai.mountPage(current, pane, ctx); if (typeof off === 'function') cleanups.push(off); }
    drawFooter();
    pane.append(footer);
  }

  function go(id, focus) {
    current = pickPage(id);
    for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-current', b.dataset.page === current ? 'page' : 'false');
    drawPage();
    if (focus) { const b = nav.querySelector(`[data-page="${current}"]`); if (b) b.focus(); }
  }

  nav.addEventListener('keydown', (e) => {
    const next = stepPage(current, e.key);
    if (next !== current) { e.preventDefault(); go(next, true); }
  });

  root.append(h('div', { class: 'set' }, nav, pane), live);
  const stopCount = watchCount(api, (n) => { learnedN = n; if (countPill) { countPill.hidden = n < 1; countPill.textContent = t('learned.count', { n }); } });

  Promise.all([api.settings.get(), api.app.info()]).then(([s, info]) => {
    S = normalize(s); version = info.version; applyTheme(S.theme); drawNav(); drawPage();
  });
  return { destroy() { stopCount(); cleanups.splice(0).forEach((f) => f()); root.remove(); }, select(id) { go(id, false); } };
}
