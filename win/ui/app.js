// Built by Hari - MIT License
// Window shell: loads strings, applies the theme, then shows first run, the wizard, chat or settings.
import { loadLocale, t } from './t.js';
import { configure } from '../vendor/hari-app-kit/ui/appconfig.js';
import * as firstrun from '../vendor/hari-app-kit/ui/firstrun.js';
import * as settingsUI from '../vendor/hari-app-kit/ui/settings.js';
import * as updateBadge from '../vendor/hari-app-kit/ui/updatebadge.js';
import { h, applyTheme } from './core.js';
import * as wizard from './wizard.js';
import * as chat from './chat.js';
import { createAiPlugin } from './app.ai.js';
import * as actions from './actions.js';
import * as nearbyUI from './nearby.js';
import { mountMemoryAsk } from './memoryask.js';
import { watchAbout } from './licenses.js';
import { mountSendAsk } from './sendask.js';
import * as learnedUI from './learned.js';
import * as setupWizard from './setup-wizard/wizard.js';
import { startView, afterFirstRun, afterSetup } from './startup.js';

const api = window.hari;
let view = null;
let current = '';
const main = h('main', { class: 'ap-main', id: 'main' });
const nav = h('nav', { class: 'ap-nav', 'aria-label': t('app.nav') });
const gm = h('span', { class: 'ap-gm', hidden: true, role: 'status' });
const badgeBox = h('span', { class: 'ap-upd' });

function show(name, mounter) {
  if (view) view.destroy();
  main.textContent = '';
  current = name;
  view = mounter();
  for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-current', b.dataset.v === name ? 'page' : 'false');
  document.body.classList.toggle('ap-full', name === 'chat');
}
let pendingAsk = '';
let wantAi = false;   // the person said yes to the AI wizard on the first-run cards; it opens after the setup wizard
const openChat = () => { const q = pendingAsk; pendingAsk = ''; return show('chat', () => chat.mount(main, { api, onSetup: openWizard, prefill: q })); };
const openActions = () => show('actions', () => actions.mount(main, { api, onClose: openChat }));
const openNearby = () => show('nearby', () => nearbyUI.mount(main, { api, onClose: openChat }));
const openSettings = () => show('settings', () => {
  const v = settingsUI.mount(main, { api });
  const stop = watchAbout(main, { api });   // adds "Licenses" under Settings > About
  return { ...v, destroy: () => { stop(); if (v && v.destroy) v.destroy(); } };
});
// The setup wizard (role, main device, what syncs, brain, privacy, updates). First run: no setup profile saved yet. Later: Settings > Run setup again.
// The screens only draw; the setup host in the main process holds every rule and saves the real profile.
function openSetup({ again = false } = {}) {
  Promise.resolve(api.setup.reset ? api.setup.reset() : null).catch(() => {}).then(() => show('setup', () => {
    const w = setupWizard.mount(main, { api, onDone: ({ ok }) => { if (!ok) return; const next = afterSetup({ openAi: wantAi }); wantAi = false; if (next === 'wizard') openWizard(); else openChat(); } });
    if (again) main.prepend(h('div', { class: 'hu-actions sw-leave' }, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: openSettings }, t('setup.leave'))));
    return w;
  }));
}
function openWizard() {
  show('wizard', () => wizard.mount(main, { api, onDone: ({ ok }) => { if (ok) openChat(); else openSettings(); } }));
}

async function pollGameMode() {
  if (document.hidden) return;
  try { const s = await api.gamemode.status(); gm.hidden = !s.active; gm.textContent = s.active ? t('app.gamemode') : ''; } catch { /* PC Manager not here: nothing to show */ }
}

async function boot() {
  await loadLocale('hari://app/locales/en.json');
  const settings = await api.settings.get();
  applyTheme(settings.theme);
  configure({
    appName: 'HariAI', repo: 'builtby-hariAI/HariAI', features: {},
    tour: [1, 2, 3].map((n) => ({ title: t(`app.tour.${n}.title`), body: t(`app.tour.${n}.body`) })),
    ai: createAiPlugin({ api, openWizard, openNearby, openSetup: () => openSetup({ again: true }) }),
  });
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
  let setupNeeded = false;
  try { setupNeeded = !!(await api.setup.needed()).needed; } catch { /* older main process: no first-run setup */ }
  const first = startView({ firstRunDone: !!settings.firstRunDone, setupNeeded });
  if (first === 'chat') openChat();
  else if (first === 'setup') openSetup();
  else {
    show('firstrun', () => firstrun.mount(main, { api, onDone: ({ openAi }) => {
      const go = afterFirstRun({ setupNeeded, openAi });
      if (go === 'setup') { wantAi = !!openAi; openSetup(); } else if (go === 'wizard') openWizard(); else openChat();
    } }));
  }
  api.settings.onChange((s) => { applyTheme(s.theme); brand.textContent = s.assistantName || 'HariAI'; document.title = s.assistantName || 'HariAI'; });
  mountMemoryAsk(api);
  mountSendAsk(api);
  learnedUI.watchCount(api, (n) => { settingsTab.textContent = n ? t('learned.tab', { n }) : t('app.settings'); });   // "Settings (2)" while facts wait in Memory
  // PC Manager's "Ask HariAI": open the window on the chat with the question in the box (never answered silently).
  api.events.onAsk(({ question }) => { if (!settings.firstRunDone) return; pendingAsk = String(question || ''); openChat(); });
  api.events.onAutoUnloaded(() => { gm.hidden = false; gm.textContent = t('app.autounload'); setTimeout(pollGameMode, 4000); });
  pollGameMode();
  setInterval(pollGameMode, 15000);
  document.addEventListener('visibilitychange', pollGameMode);
}
boot().catch((e) => { document.getElementById('app').textContent = 'HariAI could not start: ' + e.message; });
