// Built by Hari - MIT License
// Settings: Appearance, Updates, [AI: only with an `ai` plugin], Privacy, Advanced, About.
import { t } from './t.js';
import * as core from './core.js';
import { mountReport } from './report.js';
import { getConfig } from './appconfig.js';
import { tabsFor, showBuiltBy, normalize } from './state.js';

const { h, friendlyError, applyTheme, themePicker, toggle, choice, liveRegion, say } = core;

/**
 * mount(el, {api}) -> {destroy, select(tabId)}
 * Tabs: see state.tabsFor(). The AI tab is drawn by config.ai.mountSection(pane, ctx).
 */
export function mount(el, { api }) {
  const cfg = getConfig();
  const TABS = tabsFor(cfg);
  const root = h('div', { class: 'hu-root' });
  el.append(root);
  const live = liveRegion();
  const cleanups = [];
  let S = normalize(), tabIdx = 0, version = '';

  const save = async (patch) => { Object.assign(S, patch); await api.settings.set(patch); say(live, t('settings.saved')); };

  const sections = {
    appearance(p) {
      const name = h('input', { type: 'text', id: 'st-name', value: S.name || '', maxlength: '40', autocomplete: 'off' });
      name.addEventListener('change', () => save({ name: name.value.trim() }));
      p.append(h('label', { class: 'hu-field' }, h('span', {}, t('appearance.name')), name),
        themePicker(S.theme, (v) => { save({ theme: v }); applyTheme(v); }),
        toggle(t('appearance.builtBy'), S.showBuiltByHari, (v) => { save({ showBuiltByHari: v }); render(); }, t('appearance.builtBy.hint')));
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
          downloading: t('updates.downloading', { version: u.version || '' }), paused: t('updates.paused')
        }[u.state] || '';
        if (u.state === 'ready') badge.append(h('span', { class: 'hu-badge' }, t('updates.ready')), h('p', { class: 'hu-hint' }, t('updates.ready.body', { version: u.version })));
        if (u.paused && u.state !== 'paused') badge.append(h('p', { class: 'hu-hint' }, t('updates.paused')));
      };
      cleanups.push(api.updates.onChange(draw));
      p.append(
        h('p', { class: 'hu-muted' }, t('updates.current', { version })),
        choice('channel', t('updates.channel'), [
          { value: 'stable', label: t('updates.channel.stable'), hint: t('updates.channel.stable.hint') },
          { value: 'beta', label: t('updates.channel.beta'), hint: t('updates.channel.beta.hint') }
        ], S.channel, (v) => save({ channel: v })),
        h('div', { class: 'hu-actions' }, btn), status, badge, h('p', { class: 'hu-hint' }, t('updates.note')));
      api.updates.getState().then(draw);
    },

    ai(p) {
      const off = cfg.ai.mountSection(p, { api, settings: S, save, t, ...core });
      if (typeof off === 'function') cleanups.push(off);
    },

    privacy(p) {
      const f = cfg.features;
      p.append(h('div', { class: 'hu-callout hu-info' }, h('strong', {}, t('privacy.local.title')), h('p', { style: 'margin:4px 0 0' }, t('privacy.local.body'))));
      if (f.phoneCompanion) p.append(toggle(t('privacy.phone'), !!S.phoneCompanion, (v) => save({ phoneCompanion: v }), t('privacy.phone.hint')));
      if (f.deviceSync) {
        const pairOut = h('div', { role: 'status', 'aria-live': 'polite' });
        const pairBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => {
          pairOut.textContent = '';
          try {
            const r = await api.sync.pair();
            pairOut.append(h('p', { class: 'hu-label' }, t('privacy.sync.pairing')), h('p', { style: 'font:700 22px var(--mono);letter-spacing:.15em' }, r.code), h('p', { class: 'hu-hint' }, t('privacy.sync.pairHint')));
          } catch (e) { pairOut.append(friendlyError(e, t)); }
        } }, t('privacy.sync.pair'));
        pairBtn.hidden = !S.deviceSync;
        p.append(toggle(t('privacy.sync'), !!S.deviceSync, (v) => { save({ deviceSync: v }); pairBtn.hidden = !v; if (!v) pairOut.textContent = ''; }, t('privacy.sync.hint')),
          h('div', { class: 'hu-actions' }, pairBtn), pairOut);
      }
    },

    advanced(p) {
      mountReport(p, api);
      if (cfg.features.setByHari && S.setByHariUnlocked) {
        p.append(h('hr', { style: 'border:0;border-top:1px solid var(--bd);margin:16px 0' }),
          toggle(t('advanced.setByHari'), !!S.setByHari, (v) => save({ setByHari: v }), t('advanced.setByHari.hint')));
      }
    },

    about(p) {
      let taps = 0, timer;
      const note = h('div', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
      const ver = h('button', { class: 'hu-ver', type: 'button', onclick: async () => {
        if (!cfg.features.setByHari) return;
        clearTimeout(timer); timer = setTimeout(() => { taps = 0; note.textContent = ''; }, 2500);
        taps++;
        if (S.setByHariUnlocked) return;
        if (taps >= 5) { taps = 0; await save({ setByHariUnlocked: true }); note.textContent = t('advanced.unlocked'); }
        else if (taps >= 2) note.textContent = t('about.taps', { n: 5 - taps });
      } }, t('about.version', { version }));
      // About always shows "Built by Hari", whatever the setting says.
      p.append(h('p', { class: 'hu-label' }, t('app.name')), h('p', {}, ver), note,
        h('p', {}, t('about.body')), h('p', { class: 'hu-pill' }, t('about.builtBy')));
    }
  };

  async function render() {
    root.textContent = '';
    const id = TABS[tabIdx];
    const tabs = h('div', { class: 'hu-tabs', role: 'tablist', 'aria-label': t('settings.nav'), 'aria-orientation': 'vertical' });
    const pane = h('div', { class: 'hu-card hu-pane', role: 'tabpanel', tabindex: '0' });
    TABS.forEach((tid, i) => {
      const b = h('button', { class: 'hu-tab', role: 'tab', id: 'tab-' + tid, type: 'button', 'aria-selected': String(i === tabIdx), tabindex: i === tabIdx ? '0' : '-1', 'aria-controls': 'pane' }, t('settings.tab.' + tid));
      b.addEventListener('click', () => { tabIdx = i; render().then(() => root.querySelector('#tab-' + tid).focus()); });
      tabs.append(b);
    });
    const tabWrap = h('div', { class: 'hu-tabwrap' }, tabs);
    const fade = () => tabWrap.classList.toggle('hu-end', tabs.scrollLeft + tabs.clientWidth >= tabs.scrollWidth - 4);
    tabs.addEventListener('scroll', fade, { passive: true });
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fade);
    tabs.addEventListener('keydown', (e) => {
      const keys = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
      if (e.key === 'Home' || e.key === 'End' || keys[e.key]) {
        e.preventDefault();
        tabIdx = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (tabIdx + keys[e.key] + TABS.length) % TABS.length;
        render().then(() => root.querySelector('#tab-' + TABS[tabIdx]).focus());
      }
    });
    pane.id = 'pane'; pane.setAttribute('aria-labelledby', 'tab-' + id);
    cleanups.splice(0).forEach((f) => f());
    pane.append(h('h1', {}, t('settings.tab.' + id)));
    sections[id](pane);
    const footer = showBuiltBy(S, id) ? h('div', { class: 'hu-footer' }, t('app.builtBy')) : null;
    root.append(h('div', { class: 'hu-settings' }, tabWrap, h('div', {}, pane, footer)), live);
  }

  Promise.all([api.settings.get(), api.app.info()]).then(([s, info]) => {
    S = normalize(s); version = info.version; applyTheme(S.theme); render();
  });
  return { destroy() { cleanups.splice(0).forEach((f) => f()); root.remove(); }, select(id) { tabIdx = Math.max(0, TABS.indexOf(id)); render(); } };
}
