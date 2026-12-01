// Built by Hari - MIT License
// Window shell: loads strings, applies the theme, then shows first run, the wizard, chat or settings.
import { loadLocale, t } from './t.js';
import { configure } from '../vendor/hari-app-kit/ui/appconfig.js';
import * as updateBadge from '../vendor/hari-app-kit/ui/updatebadge.js';
import { h, applyTheme } from './core.js';
import { icon } from './icons.js';
import * as chat from './chat.js';
import { startView, afterFirstRun, afterSetup } from './startup.js';
import { mountWindowBar } from './windowbar.js';

// Chat is the only view built before the first paint; every other screen is loaded the first time it is opened.
// (Dynamic import() of same-origin modules is allowed by the CSP, as chat.js already does for face.js.)
// The kit's appconfig (tour, AI plugin) must be set before first run or Settings mounts, so those two wait for it.
let configured = null;
const ensureConfigured = (settings) => configured || (configured = import('./app.ai.js').then(({ createAiPlugin }) => configure({
  appName: 'HariAI', repo: 'builtby-hariAI/HariAI', features: {},
  tour: [1, 2, 3].map((n) => ({ title: t(`app.tour.${n}.title`), body: t(`app.tour.${n}.body`) })),
  ai: createAiPlugin({ api, openWizard, openNearby, openSetup: () => openSetup({ again: true }) }),
})));
const views = {
  welcome: () => import('./welcome.js'),
  firstrun: async () => { await ensureConfigured(); return import('../vendor/hari-app-kit/ui/firstrun.js'); },
  settings: async () => { await ensureConfigured(); return import('./settings.js'); },
  wizard: () => import('./wizard.js'),
  setup: () => import('./setup-wizard/wizard.js'),
  actions: () => import('./actions.js'),
  nearby: () => import('./nearby.js'),
};

const api = window.hari;
let view = null;
let current = '';
const main = h('main', { class: 'ap-main', id: 'main' });
const nav = h('nav', { class: 'tabs', 'aria-label': t('app.nav') });
const gm = h('span', { class: 'pill warn', hidden: true, role: 'status' });
const badgeBox = h('span', { class: 'ap-upd' });
const chipSlot = h('span', { class: 'ap-slot' });   // chat puts the brain chip here while it is open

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
  document.body.classList.toggle('ap-calm', name === 'welcome');   // the welcome: only the brand and the window buttons stay in the bar
  main.scrollTop = 0;
  main.classList.remove('ap-in'); void main.offsetWidth; main.classList.add('ap-in');   // each screen eases in (off under reduced motion)
  if (name !== 'chat') focusHeading(name);
}
// A new screen: focus moves to its main heading so a screen reader says where it is (no ring is drawn on a heading, see app.css).
// Screens that draw after a moment get one more try on the next frame. Never takes focus from something the screen focused itself.
function focusHeading(name) {
  const go = () => {
    if (current !== name || main.contains(document.activeElement)) return true;
    const hd = main.querySelector('h1, h2');
    if (!hd) return false;
    if (!hd.hasAttribute('tabindex')) hd.setAttribute('tabindex', '-1');
    hd.focus({ preventScroll: true });
    return true;
  };
  if (!go()) requestAnimationFrame(go);
}
let pendingAsk = '';
let wantAi = false;   // the person said yes to the AI wizard on the first-run cards; it opens after the setup wizard
const openChat = () => { const q = pendingAsk; pendingAsk = ''; return show('chat', () => chat.mount(main, { api, onSetup: openWizard, prefill: q, chipSlot })); };
const openActions = () => showLazy('actions', views.actions, (m) => m.mount(main, { api, onClose: openChat }));
const openNearby = () => showLazy('nearby', views.nearby, (m) => m.mount(main, { api, onClose: openChat }));
const openSettings = () => showLazy('settings', views.settings, (m) => m.mount(main, { api }));
// The setup wizard (role, main device, what syncs, brain, privacy, updates). First run: no setup profile saved yet. Later: Settings > Run setup again.
// The screens only draw; the setup host in the main process holds every rule and saves the real profile.
function openSetup({ again = false } = {}) {
  Promise.resolve(api.setup.reset ? api.setup.reset() : null).catch(() => {}).then(() => showLazy('setup', views.setup, (setupWizard) => {
    const w = setupWizard.mount(main, { api, onDone: ({ ok }) => { if (!ok) return; const next = afterSetup({ openAi: wantAi }); wantAi = false; if (next === 'wizard') openWizard(); else openChat(); },
      onSkip: () => { wantAi = false; if (again) openSettings(); else openChat(); } });
    if (again) main.prepend(h('div', { class: 'hu-actions sw-leave' }, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: openSettings }, t('setup.leave'))));
    return w;
  }));
}
function openWizard() {
  showLazy('wizard', views.wizard, (m) => m.mount(main, { api, onDone: ({ ok }) => { if (ok) openChat(); else openSettings(); } }));
}

async function pollGameMode() {
  if (document.hidden) return;
  try { const s = await api.gamemode.status(); gm.hidden = !s.active; gm.replaceChildren(...(s.active ? [h('i', { class: 'dot' }), t('app.gamemode')] : [])); } catch { /* PC Manager not here: nothing to show */ }
}


async function boot() {
  // The locale file and the settings do not depend on each other: load them together.
  const [, settings] = await Promise.all([loadLocale('hari://app/locales/en.json'), api.settings.get()]);
  applyTheme(settings.theme);
  document.title = settings.assistantName || 'HariAI';
  const tab = (v, ic, label, onclick) => h('button', { class: 'tab', type: 'button', 'data-v': v, onclick }, icon(ic), label);
  nav.append(tab('chat', 'chat', t('app.chat'), openChat), tab('actions', 'list', t('app.actions'), openActions), tab('nearby', 'share', t('nearby.title'), openNearby), tab('settings', 'gear', t('app.settings'), openSettings));
  // A Nearby question (incoming file, PIN, send confirm) is answered only in the Nearby panel: open it if it arrives while it is closed.
  if (api.nearby && api.nearby.onEvent) api.nearby.onEvent((e) => { if (e && e.type === 'ask' && current !== 'nearby') openNearby(); });
  const brandName = h('span', { class: 'ap-brand' }, settings.assistantName || 'HariAI');
  const mark = h('span', { class: 'mark', 'aria-hidden': 'true' }, h('i'), h('i'));   // the app icon, small: the face on the rounded square
  const themeBtn = h('button', { class: 'icon-btn ap-theme', type: 'button', 'aria-label': t('app.theme'), onclick: async () => {
    const s = await api.settings.get();
    const dark = s.theme === 'dark' || (s.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    await api.settings.set({ theme: dark ? 'light' : 'dark' });
  } }, icon('moon'));
  // The top bar IS the window's title bar (the window has no Windows frame): it is the drag region, and the window buttons sit at its end.
  const head = h('header', { class: 'topbar ap-head' }, h('div', { class: 'brand' }, mark, brandName), nav, h('span', { class: 'ap-space', 'aria-hidden': 'true' }), gm, chipSlot, badgeBox, themeBtn);
  document.getElementById('app').append(h('a', { class: 'hu-sr', href: '#main' }, t('app.skip')), head, main);
  mountWindowBar(head, { api, h, icon, t, scroller: main });
  updateBadge.mount(badgeBox, { api, onClick: openSettings });
  let setupNeeded = false;
  try { setupNeeded = !!(await api.setup.needed()).needed; } catch { /* older main process: no first-run setup */ }
  const openFirstRun = () => {
    showLazy('firstrun', views.firstrun, (m) => m.mount(main, { api, onDone: ({ openAi }) => {
      const go = afterFirstRun({ setupNeeded, openAi });
      if (go === 'setup') { wantAi = !!openAi; openSetup(); } else if (go === 'wizard') openWizard(); else openChat();
    } }));
  };
  const first = startView({ welcomed: settings.welcomed, firstRunDone: !!settings.firstRunDone, setupNeeded });
  if (first === 'chat') openChat();
  else if (first === 'setup') openSetup();
  // The welcome: one calm screen, shown once, before the first-run cards. Continue, Enter or Esc all move on.
  else if (first === 'welcome') showLazy('welcome', views.welcome, (m) => m.mount(main, { api, onDone: openFirstRun }));
  else openFirstRun();
  api.settings.onChange((s) => { applyTheme(s.theme); brandName.textContent = s.assistantName || 'HariAI'; document.title = s.assistantName || 'HariAI'; });
  // Watchers that must be listening from the start but are not needed for the first paint: loaded right after it.
  import('./memoryask.js').then((m) => m.mountMemoryAsk(api)).catch(() => {});
  import('./sendask.js').then((m) => m.mountSendAsk(api)).catch(() => {});
  import('./toolask.js').then((m) => m.mountToolAsk(api)).catch(() => {});
  // PC Manager's "Ask HariAI": open the window on the chat with the question in the box (never answered silently).
  api.events.onAsk(({ question }) => { if (!settings.firstRunDone) return; pendingAsk = String(question || ''); openChat(); });
  api.events.onAutoUnloaded(() => { gm.hidden = false; gm.replaceChildren(h('i', { class: 'dot' }), t('app.autounload')); setTimeout(pollGameMode, 4000); });
  pollGameMode();
  setInterval(pollGameMode, 15000);
  document.addEventListener('visibilitychange', pollGameMode);
}
boot().catch((e) => { document.getElementById('app').textContent = 'HariAI could not start: ' + e.message; });
