// Built by Hari - MIT License
// Settings > Devices: Home brain switch, "Pair a phone" code, paired list with Unpair, LAN switch.
import { t } from './t.js';
import { h, toggle, liveRegion, say } from './core.js';

const ERR = { tailscale_not_running: 'devices.err.tailscale', tailscale_unavailable: 'devices.err.tailscale', app_closed: 'devices.err.closed' };
const errText = (e) => (ERR[e] ? t(ERR[e]) : e);

/** mount(pane, {api}) -> cleanup. */
export function mountDevices(pane, { api }) {
  const live = liveRegion();
  const box = h('div', { class: 'dv-box' });
  let timer = null;
  let code = null; // {code, expiresAt}
  const stopTimer = () => { if (timer) { clearInterval(timer); timer = null; } };

  async function draw() {
    stopTimer();
    let st;
    try { st = await api.devices.status(); } catch (e) { box.replaceChildren(h('p', { class: 'hu-hint' }, e.message)); return; }
    box.textContent = '';
    box.append(
      toggle(t('devices.home'), !!st.homeBrain, async (v) => {
        try { const r = await api.devices.setHomeBrain(v); say(live, r.running ? t('devices.home.on') : t('devices.home.off')); } catch (e) { say(live, e.message); }
        code = null; draw();
      }, t('devices.home.hint')),
    );
    if (st.homeBrain) {
      box.append(h('p', { class: 'hu-hint', role: 'status' }, st.running ? t('devices.running') : (st.error ? errText(st.error) : t('devices.notrunning'))));
      box.append(toggle(t('devices.lan'), !!st.lanMode, async (v) => { await api.devices.setLan(v); draw(); }, t('devices.lan.hint')));
      const out = h('div', { class: 'dv-pair', role: 'group', 'aria-label': t('devices.pair') });
      const btn = h('button', { class: 'hu-btn', type: 'button', onclick: async () => {
        try { code = await api.devices.pair(); say(live, t('devices.pair.shown')); } catch (e) { code = null; say(live, e.message); out.textContent = e.message; return; }
        draw();
      } }, t('devices.pair'));
      box.append(h('div', { class: 'hu-actions' }, btn), out);
      if (code) {
        const secs = h('span', { class: 'hu-hint' });
        const tick = () => {
          const left = Math.max(0, Math.round((code.expiresAt - Date.now()) / 1000));
          secs.textContent = left ? t('devices.pair.expires', { s: left }) : t('devices.pair.expired');
          if (!left) { stopTimer(); code = null; }
        };
        out.append(h('div', { class: 'dv-code', 'aria-label': t('devices.pair.code', { code: code.code.split('').join(' ') }) }, code.code), secs,
          h('p', { class: 'hu-hint' }, t('devices.pair.how')),
          h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: async () => { await api.devices.cancelPair(); code = null; draw(); } }, t('common.cancel')));
        tick(); timer = setInterval(tick, 1000);
      }
    }
    box.append(h('h3', { class: 'dv-h' }, t('devices.paired')));
    if (!st.devices.length) box.append(h('p', { class: 'hu-hint' }, t('devices.none')));
    else {
      const ul = h('ul', { class: 'dv-list' });
      for (const d of st.devices) {
        ul.append(h('li', { class: 'dv-row' }, h('span', {}, h('b', {}, d.name), ' ', h('span', { class: 'hu-hint' }, d.pairedAt ? new Date(d.pairedAt).toLocaleDateString() : '')),
          h('button', { class: 'hu-btn hu-ghost', type: 'button', 'aria-label': t('devices.unpair.for', { name: d.name }), onclick: async () => { await api.devices.unpair(d.id); say(live, t('devices.unpaired', { name: d.name })); draw(); } }, t('devices.unpair'))));
      }
      box.append(ul);
    }
  }
  pane.append(h('h2', { style: 'margin-top:22px' }, t('devices.title')), h('p', { class: 'hu-hint' }, t('devices.intro')), box, live);
  draw();
  return stopTimer;
}
