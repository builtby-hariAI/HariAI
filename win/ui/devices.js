// Built by Hari - MIT License
// Settings > Devices: ONE page. Paired devices (hub, PC, phone, iPad) with last seen and stats feed, "Add a device" with the one
// commit-then-reveal pairing flow (the same 6 digits on both screens; each person types the digits from the OTHER screen),
// Unpair (asks first), a link to Nearby share, and "Run setup again". Every rule lives in the main process; this file only draws.
import { t } from './t.js';
import { h, toggle, liveRegion, say } from './core.js';
import { describe, needsDigits, groupDigits, lastSeen, kindKey, statsKey } from './devicestate.js';

const ERR = { tailscale_not_running: 'devices.err.tailscale', tailscale_unavailable: 'devices.err.tailscale', app_closed: 'devices.err.closed' };
const errText = (e) => (ERR[e] ? t(ERR[e]) : e);

/** mount(pane, {api, openNearby, openSetup}) -> cleanup. api.handoff (enabled, setEnabled; optional), api.devices (status, setHomeBrain, setLan, unpair) and api.pairing (state, host, join, confirm, cancel, onState). */
export function mountDevices(pane, { api, openNearby, openSetup }) {
  const live = liveRegion();
  const list = h('div', { class: 'dv-box' });
  const add = h('div', { class: 'dv-add hu-card' });
  let dead = false; let status = null; let pairSt = { stage: 'idle' }; let asked = ''; let lastSpoken = '';

  // ---------- the list ----------
  async function draw() {
    let st;
    try { st = await api.devices.status(); } catch (e) { list.replaceChildren(h('p', { class: 'hu-hint' }, e.message)); return; }
    if (dead) return;
    status = st;
    list.textContent = '';
    list.append(toggle(t('devices.home'), !!st.homeBrain, async (v) => {
      try { const r = await api.devices.setHomeBrain(v); say(live, r.running ? t('devices.home.on') : t('devices.home.off')); } catch (e) { say(live, e.message); }
      draw();
    }, t('devices.home.hint')));
    if (st.homeBrain) {
      list.append(h('p', { class: 'hu-hint', role: 'status' }, st.running ? t('devices.running') : (st.error ? errText(st.error) : t('devices.notrunning'))));
      list.append(toggle(t('devices.lan'), !!st.lanMode, async (v) => { await api.devices.setLan(v); draw(); }, t('devices.lan.hint')));
    }
    if (api.handoff) await drawHandoff();
    if (dead) return;
    list.append(h('h3', { class: 'dv-h' }, t('devices.paired')));
    if (!st.devices.length) list.append(h('p', { class: 'hu-hint' }, t('devices.none')));
    else {
      const ul = h('ul', { class: 'dv-list' });
      for (const d of st.devices) ul.append(row(d));
      list.append(ul);
    }
    drawAdd();
  }

  // "Continue on another device": off by default. Turning it off clears the shared conversation kept on this PC, so it asks first (keep has the focus).
  async function drawHandoff() {
    let on = false;
    try { on = !!(await api.handoff.enabled()); } catch { on = false; }
    if (dead) return;
    const sw = toggle(t('devices.handoff'), on, async (v) => {
      if (v) {
        try { await api.handoff.setEnabled(true); say(live, t('devices.handoff.on')); } catch (e) { say(live, e.message); }
        draw();
        return;
      }
      sw.querySelector('.dv-confirm')?.remove();
      const keep = h('button', { class: 'hu-btn', type: 'button', onclick: () => draw() }, t('devices.handoff.keep'));
      const yes = h('button', { class: 'hu-btn hu-ghost dv-danger', type: 'button', onclick: async () => {
        try { await api.handoff.setEnabled(false); say(live, t('devices.handoff.off')); } catch (e) { say(live, e.message); }
        draw();
      } }, t('devices.handoff.yes'));
      sw.append(h('div', { class: 'dv-confirm hu-hint', role: 'alert' }, t('devices.handoff.ask')), h('span', { class: 'dv-act' }, keep, yes));
      keep.focus();
    }, t('devices.handoff.hint'));
    list.append(sw);
  }

  function row(d) {
    const seen = lastSeen(d.lastSeen);
    const sk = statsKey(d.statsFeed);
    const li = h('li', { class: 'dv-row dv-card', 'data-id': d.id });
    const info = h('span', { class: 'dv-info' },
      h('b', {}, d.name), ' ', h('span', { class: 'dv-pill' }, t(kindKey(d.kind))),
      h('span', { class: 'hu-hint dv-meta' }, t('devices.seen', { when: t(seen.key, seen.vars) }) + (sk ? ' · ' + t('devices.stats', { state: t(sk) }) : '')));
    const acts = h('span', { class: 'dv-act' });
    const showUnpair = () => {
      li.querySelector('.dv-confirm')?.remove();
      acts.textContent = '';
      acts.append(h('button', { class: 'hu-btn hu-ghost', type: 'button', 'aria-label': t('devices.unpair.for', { name: d.name }), onclick: showAsk }, t('devices.unpair')));
    };
    // Unpairing always asks first. The safe choice (keep) has the focus.
    const showAsk = () => {
      acts.textContent = '';
      const keep = h('button', { class: 'hu-btn', type: 'button', onclick: showUnpair }, t('devices.unpair.keep'));
      const yes = h('button', { class: 'hu-btn hu-ghost dv-danger', type: 'button', onclick: async () => {
        try { await api.devices.unpair(d.id, d.source); say(live, t('devices.unpaired', { name: d.name })); } catch (e) { say(live, e.message); }
        draw();
      } }, t('devices.unpair.yes', { name: d.name }));
      li.append(h('p', { class: 'dv-confirm hu-hint', role: 'alert' }, t('devices.unpair.ask', { name: d.name })));
      acts.append(keep, yes);
      keep.focus();
    };
    showUnpair();
    li.append(info, acts);
    return li;
  }

  // ---------- Add a device ----------
  const addr = h('input', { type: 'text', id: 'dv-addr', class: 'dv-addr', autocomplete: 'off', spellcheck: 'false', placeholder: '100.64.0.2:47821', 'aria-label': t('pair.address') });
  const hubAddr = h('input', { type: 'text', id: 'dv-hubaddr', class: 'dv-addr', autocomplete: 'off', spellcheck: 'false', placeholder: '100.64.0.2', 'aria-label': t('pair.hub.address') });
  const run = (fn) => async () => { try { await fn(); } catch (e) { say(live, e.message); } };

  function drawAdd() {
    if (dead) return;
    const st = pairSt; const stage = (st && st.stage) || 'idle';
    add.textContent = '';
    add.append(h('h3', { class: 'dv-h', style: 'margin-top:0' }, t('pair.title')), h('p', { class: 'hu-hint' }, t('pair.intro')));
    const d = describe(st);
    if (d) add.append(h('p', { class: 'pr-status', role: 'status', 'aria-live': 'polite' }, t(d.key, d.vars)));
    if (st.code && ['show', 'confirm', 'checking'].includes(stage)) {
      add.append(h('div', { class: 'pr-code', role: 'group', 'aria-label': t('pair.code.label', { code: st.code.split('').join(' ') }) }, groupDigits(st.code)));
    }
    if (needsDigits(st)) {
      const input = h('input', { type: 'text', id: 'pr-digits', class: 'pr-digits', inputmode: 'numeric', maxlength: '7', autocomplete: 'off', 'aria-label': t('pair.type') });
      const err = h('p', { class: 'pr-err hu-hint', role: 'alert' });
      const go = async () => {
        try { await api.pairing.confirm(input.value); err.textContent = st.kind === 'phone' && stage === 'show' ? t('pair.type.saved') : ''; } catch { err.textContent = t('pair.type.bad'); }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      add.append(h('label', { class: 'hu-field' }, h('span', {}, t('pair.type')), input), err, h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: go }, t('pair.confirm.btn'))));
      const key = stage + (st.kind || '');
      queueMicrotask(() => { if (asked !== key) { asked = key; input.focus(); } });
    }
    if (stage === 'idle' || stage === 'failed' || stage === 'done') {
      const phoneOff = !(status && status.homeBrain);
      add.append(h('div', { class: 'dv-kinds' },
        h('div', { class: 'dv-kind' }, h('b', {}, t('pair.kind.phone')), h('p', { class: 'hu-hint' }, t(phoneOff ? 'pair.kind.phone.off' : 'pair.kind.phone.hint')),
          h('button', { class: 'hu-btn', type: 'button', disabled: phoneOff ? 'disabled' : null, onclick: run(() => api.pairing.host('phone')) }, t('pair.host.phone'))),
        h('div', { class: 'dv-kind' }, h('b', {}, t('pair.kind.pc')), h('p', { class: 'hu-hint' }, t('pair.kind.pc.hint')),
          h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: run(() => api.pairing.host('pc')) }, t('pair.host'))),
          h('label', { class: 'hu-field' }, h('span', {}, t('pair.address')), addr),
          h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: run(() => api.pairing.join(addr.value, 'pc')) }, t('pair.join'))),
        h('div', { class: 'dv-kind' }, h('b', {}, t('pair.kind.hub')), h('p', { class: 'hu-hint' }, t('pair.kind.hub.hint')),
          h('label', { class: 'hu-field' }, h('span', {}, t('pair.hub.address')), hubAddr),
          h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: run(() => api.pairing.join(hubAddr.value, 'hub')) }, t('pair.join.hub')))));
    } else add.append(h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: run(() => api.pairing.cancel()) }, t('common.cancel'))));
    const extra = h('div', { class: 'hu-actions dv-links' });
    if (openNearby) extra.append(h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: openNearby }, t('devices.nearby')));
    if (openSetup) extra.append(h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: openSetup }, t('devices.setup.again')));
    add.append(extra);
    if (openSetup) add.append(h('p', { class: 'hu-hint' }, t('devices.setup.hint')));
    const spoken = (d ? t(d.key, d.vars) : '') + (st.code ? ' ' + t('pair.code.label', { code: st.code.split('').join(' ') }) : '');
    if (spoken && spoken !== lastSpoken) { lastSpoken = spoken; say(live, spoken); }
  }

  const onState = (st) => {
    const was = pairSt.stage;
    pairSt = st || { stage: 'idle' };
    drawAdd();
    if (pairSt.stage === 'done' || (was !== 'idle' && pairSt.stage === 'idle')) draw();   // a new device: refresh the list
  };
  const off = api.pairing.onState(onState);
  pane.append(h('h2', { style: 'margin-top:22px' }, t('devices.title')), h('p', { class: 'hu-hint' }, t('devices.intro')), list, add, live);
  draw();
  api.pairing.state().then((s) => { if (s && s.stage && s.stage !== 'idle') onState(s); }, () => {});
  return () => { dead = true; if (off) off(); };
}
