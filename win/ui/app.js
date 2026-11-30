// Built by Hari - MIT License
// Window shell: loads strings, applies the theme, then shows first run, the wizard, chat or settings.
import { loadLocale, t } from './t.js';
import { configure } from '../vendor/hari-app-kit/ui/appconfig.js';
import * as updateBadge from '../vendor/hari-app-kit/ui/updatebadge.js';
import { h, applyTheme } from './core.js';
import * as chat from './chat.js';

// Chat is the only view built before the first paint; every other screen is loaded the first time it is opened.
// (Dynamic import() of same-origin modules is allowed by the CSP, as chat.js already does for face.js.)
// The kit's appconfig (tour, AI plugin) must be set before first run or Settings mounts, so those two wait for it.
let configured = null;
const ensureConfigured = (settings) => configured || (configured = import('./app.ai.js').then(({ createAiPlugin }) => configure({
  appName: 'HariAI', repo: 'builtby-hariAI/HariAI', features: {},
  tour: [1, 2, 3].map((n) => ({ title: t(`app.tour.${n}.title`), body: t(`app.tour.${n}.body`) })),
  ai: createAiPlugin({ api, openWizard }),
})));
const views = {
  firstrun: async () => { await ensureConfigured(); return import('../vendor/hari-app-kit/ui/firstrun.js'); },
  settings: async () => { await ensureConfigured(); return import('../vendor/hari-app-kit/ui/settings.js'); },
  wizard: () => import('./wizard.js'),
  actions: () => import('./actions.js'),
  nearby: () => import('./nearby.js'),
  licenses: () => import('./licenses.js'),
};

const api = window.hari;
let view = null;
let current = '';
const main = h('main', { class: 'ap-main', id: 'main' });
const nav = h('nav', { class: 'ap-nav', 'aria-label': t('app.nav') });
const gm = h('span', { class: 'ap-gm', hidden: true, role: 'status' });
const badgeBox = h('span', { class: 'ap-upd' });

let showSeq = 0;
// Load a view's module (cached by the browser after the first time), then show it. A newer click wins over a slow load.
async function showLazy(name, load, mount) {
  const seq = ++showSeq;
  let mod;
  try { mod = await load(); } catch (e) { main.textContent = 'HariAI could not open this screen: ' + e.message; return; }
  if (seq === showSeq) show(name, () => mount(mod));
}
function show(name, mounter) {
  showSeq++;
  if (view) view.destroy();
  main.textContent = '';
  current = name;
  view = mounter();
  for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-current', b.dataset.v === name ? 'page' : 'false');
  document.body.classList.toggle('ap-full', name === 'chat');
}
let pendingAsk = '';
const openChat = () => { const q = pendingAsk; pendingAsk = ''; return show('chat', () => chat.mount(main, { api, onSetup: openWizard, prefill: q })); };
const openActions = () => showLazy('actions', views.actions, (m) => m.mount(main, { api, onClose: openChat }));
const openNearby = () => showLazy('nearby', views.nearby, (m) => m.mount(main, { api, onClose: openChat }));
const openSettings = () => showLazy('settings', () => Promise.all([views.settings(), views.licenses()]), ([m, lic]) => {
  const v = m.mount(main, { api });
  const stop = lic.watchAbout(main, { api });   // adds "Licenses" under Settings > About
  return { ...v, destroy: () => { stop(); if (v && v.destroy) v.destroy(); } };
});
function openWizard() {
  showLazy('wizard', views.wizard, (m) => m.mount(main, { api, onDone: ({ ok }) => { if (ok) openChat(); else openSettings(); } }));
}

async function pollGameMode() {
  if (document.hidden) return;
  try { const s = await api.gamemode.status(); gm.hidden = !s.active; gm.textContent = s.active ? t('app.gamemode') : ''; } catch { /* PC Manager not here: nothing to show */ }
}

async function boot() {
  // The locale file and the settings do not depend on each other: load them together.
  const [, settings] = await Promise.all([loadLocale('hari://app/locales/en.json'), api.settings.get()]);
  applyTheme(settings.theme);
  document.title = settings.assistantName || 'HariAI';
  const settingsTab = h('button', { class: 'ap-tab', type: 'button', 'data-v': 'settings', onclick: openSettings }, t('app.settings'));
  nav.append(
    h('button', { class: 'ap-tab', type: 'button', 'data-v': 'chat', onclick: openChat }, t('app.chat')),
    h('button', { class: 'ap-tab', type: 'button', 'data-v': 'actions', onclick: openActions }, t('app.actions')),
    h('button', { class: 'ap-tab', type: 'button', 'data-v': 'nearby', onclick: openNearby }, t('nearby.title')),
    settingsTab);
  // A Nearby question (incoming file, PIN, send confirm) is answered only in the Nearby panel: open it if it arrives while it is closed.
  if (api.nearby && api.nearby.onEvent) api.nearby.onEvent((e) => { if (e && e.type === 'ask' && current !== 'nearby') openNearby(); });
  const brand = h('b', { class: 'ap-brand' }, settings.assistantName || 'HariAI');
  const head = h('header', { class: 'ap-head' }, brand, nav, gm, badgeBox);
  document.getElementById('app').append(h('a', { class: 'hu-sr', href: '#main' }, t('app.skip')), head, main);
  updateBadge.mount(badgeBox, { api, onClick: openSettings });
  if (settings.firstRunDone) openChat();
  else showLazy('firstrun', views.firstrun, (m) => m.mount(main, { api, onDone: ({ openAi }) => (openAi ? openWizard() : openChat()) }));
  api.settings.onChange((s) => { applyTheme(s.theme); brand.textContent = s.assistantName || 'HariAI'; document.title = s.assistantName || 'HariAI'; });
  // Watchers that must be listening from the start but are not needed for the first paint: loaded right after it.
  import('./memoryask.js').then((m) => m.mountMemoryAsk(api)).catch(() => {});
  import('./sendask.js').then((m) => m.mountSendAsk(api)).catch(() => {});
  import('./learned.js').then((m) => m.watchCount(api, (n) => { settingsTab.textContent = n ? t('learned.tab', { n }) : t('app.settings'); })).catch(() => {});   // "Settings (2)" while facts wait in Memory
  // PC Manager's "Ask HariAI": open the window on the chat with the question in the box (never answered silently).
  api.events.onAsk(({ question }) => { if (!settings.firstRunDone) return; pendingAsk = String(question || ''); openChat(); });
  api.events.onAutoUnloaded(() => { gm.hidden = false; gm.textContent = t('app.autounload'); setTimeout(pollGameMode, 4000); });
  pollGameMode();
  setInterval(pollGameMode, 15000);
  document.addEventListener('visibilitychange', pollGameMode);
}
boot().catch((e) => { document.getElementById('app').textContent = 'HariAI could not start: ' + e.message; });
