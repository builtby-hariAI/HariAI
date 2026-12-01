// Built by Hari - MIT License
// "Natural voice" card (Settings > AI): installs kokoro-js on request into the app's own voice folder, after a short licence screen.
// Falls back to the Windows voice on any problem, and says so. Nothing here downloads by itself.
import { t } from './t.js';
import { h } from './core.js';
import { view } from './naturalvoice-state.js';

const SOURCE = 'https://github.com/espeak-ng/espeak-ng';

/** mount(pane, {api, onChange}) -> cleanup */
export function mountNaturalVoice(pane, { api, onChange = () => {} }) {
  const box = h('div', { class: 'nv-card hu-card' });
  const title = h('strong', {}, t('voice.natural.title'));
  const msg = h('p', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
  const bar = h('progress', { class: 'nv-bar', max: '3', value: '0', 'aria-label': t('voice.natural.title'), hidden: true });
  const actions = h('div', { class: 'hu-actions' });
  const licence = h('div', { class: 'hu-callout hu-info', role: 'group', 'aria-labelledby': 'nv-lic-t', hidden: true });
  let live = false; let status = {};

  const install = h('button', { class: 'hu-btn', type: 'button', onclick: () => { licence.hidden = false; install.hidden = true; go.focus(); } }, t('voice.natural.install'));
  const go = h('button', { class: 'hu-btn', type: 'button', onclick: () => run() }, t('voice.natural.accept'));
  const cancel = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => { licence.hidden = true; install.hidden = false; install.focus(); } }, t('voice.natural.cancel'));
  const src = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => api.app.openExternal(SOURCE) }, t('voice.natural.source'));
  licence.append(h('strong', { id: 'nv-lic-t' }, t('voice.natural.licence.title')), h('p', {}, t('voice.natural.licence')), h('div', { class: 'hu-actions' }, go, cancel, src));
  actions.append(install);
  box.append(title, h('p', { class: 'hu-hint' }, t('voice.natural.hint')), actions, licence, bar, msg);
  pane.append(box);

  function draw(ev) {
    const v = view(ev, status);
    msg.textContent = t(v.key, v.vars) + (v.phase === 'failed' ? ' ' + t('voice.natural.fallback') : '');
    bar.hidden = v.phase !== 'working'; bar.max = v.max; bar.value = v.value;
    install.hidden = v.phase === 'working' || v.phase === 'done' || !licence.hidden;
    install.disabled = v.busy;
    install.textContent = t(v.phase === 'failed' ? 'voice.natural.retry' : 'voice.natural.install');
    if (v.phase === 'working' || v.phase === 'done') licence.hidden = true;
  }
  async function run() {
    licence.hidden = true; live = true;
    draw({ part: 'natural', state: 'preparing', step: 1, steps: 3, elapsedMs: 0 });
    try { await api.voiceSetup.installNatural({ acceptedLicence: true }); } catch (e) { draw({ part: 'natural', state: 'failed', message: e.message }); }
    live = false; await refresh(); onChange();
  }
  async function refresh() { try { status = await api.voiceSetup.status(); } catch { status = {}; } if (!live && !(status.naturalError)) draw(null); else if (!live) draw({ part: 'natural', state: 'failed', message: status.naturalError }); }
  const off = api.voiceSetup.onProgress((p) => { if (p && p.part === 'natural') { live = p.state !== 'done' && p.state !== 'failed'; draw(p); } });
  refresh();
  return () => { if (off) off(); box.remove(); };
}
