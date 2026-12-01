// Built by Hari - MIT License
// Nearby share panel: on/off, this computer's PIN, devices around you, send, and the questions (accept files, confirm a send, PIN).
// Strings live in nearby.locale.json (merge into locales/en.json); this file also falls back to that file if a key is missing.
import { t } from './t.js';
import { h, toggle, liveRegion, say } from './core.js';

let defaults = null;
async function loadDefaults() {
  if (defaults) return defaults;
  try { defaults = await (await fetch(new URL('./nearby.locale.json', import.meta.url))).json(); } catch { defaults = {}; }
  return defaults;
}
/** t() first (the host's locale), then the bundled English, then the key. */
function tr(key, vars) {
  const s = t(key, vars);
  if (s !== key || !defaults || !(key in defaults)) return s;
  return defaults[key].replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
}

const KIND = { phone: 'nearby.device.kind.phone', desktop: 'nearby.device.kind.desktop', tailscale: 'nearby.device.kind.tailscale', web: 'nearby.device.kind.web', server: 'nearby.device.kind.server', headless: 'nearby.device.kind.headless' };
const FAIL = { rejected: 'nearby.send.failed.rejected', busy: 'nearby.send.failed.busy', too_many_requests: 'nearby.send.failed.too_many_requests', pin_cancelled: 'nearby.send.failed.pin_cancelled', unknown_peer: 'nearby.send.failed.unknown_peer' };
export const kindLabel = (k) => tr(KIND[k] || KIND.desktop);
export const failText = (code, peer) => tr(FAIL[code] || 'nearby.send.failed.generic', { peer });

/** "12.3 MB" style size for the files list (KB below a megabyte). */
export function sizeText(n) {
  if (!(n >= 0)) return '';
  if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1e3)) + ' KB';
}

/**
 * mount(el, {api, onClose}) -> {refresh, destroy}
 * api.nearby.state() -> {enabled, running, port, pin, addresses:[{name,address,kind}], skipped:[{name,address,reason}], saveTo, error,
 *                        peers:[{id,name,kind}], received:[{from,files,time}], asks:[{id,kind,...}]}
 * api.nearby.setEnabled(bool) -> state ; refresh() -> peers ; addAddress(text) -> peer ; pickFiles() -> [{path,name,size}]
 * api.nearby.send(paths, peerId) -> {sent:[names]} ; cancel(transferId) ; answer(askId, value)
 * api.nearby.onEvent(fn) -> unsubscribe   (events: ask, ask-done, peers, progress, received, state, send-start, send-done, send-failed)
 */
export function mount(el, { api, onClose } = {}) {
  const N = api.nearby;
  const root = h('section', { class: 'nb-root', 'aria-labelledby': 'nb-title' });
  const live = liveRegion();
  const askBox = h('div', { class: 'nb-asks' });
  const body = h('div', { class: 'nb-body' });
  const msg = h('p', { class: 'nb-msg', role: 'status' });
  let bar = null; let st = null; let staged = []; let dead = false; let sending = null; const progress = new Map();

  const sw = toggle('', false, async (on) => {
    try { st = await N.setEnabled(on); say(live, tr(on ? 'nearby.on.announce' : 'nearby.off.announce')); } catch { say(live, tr('nearby.error.generic')); }
    sw.setChecked(!!(st && st.enabled)); render();
  });
  const refreshBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => refresh() }, '');
  const closeBtn = onClose ? h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => onClose() }, '') : null;
  const head = h('header', { class: 'nb-head' },
    h('div', {}, h('h2', { id: 'nb-title', class: 'nb-title' }, ''), h('p', { class: 'nb-sub' }, '')),
    h('div', { class: 'nb-head-btns' }, refreshBtn, closeBtn));
  root.append(head, h('div', { class: 'hu-card nb-card' }, sw), askBox, msg, body, live);
  el.append(root);

  function labels() {
    head.querySelector('.nb-title').textContent = tr('nearby.title');
    head.querySelector('.nb-sub').textContent = tr('nearby.sub');
    refreshBtn.textContent = tr('nearby.refresh');
    if (closeBtn) closeBtn.textContent = tr('nearby.close');
    sw.querySelector('.hu-label').textContent = tr('nearby.switch.label');
    const hint = sw.querySelector('.hu-hint') || sw.querySelector('.hu-row-text').appendChild(h('div', { class: 'hu-hint' }));
    hint.textContent = tr('nearby.switch.hint');
  }

  // ---- questions: an incoming offer, an agent send confirm, a PIN ----
  function askCard(a) {
    const answer = (v, said) => { N.answer(a.id, v); if (said) say(live, tr(said)); };
    if (a.kind === 'incoming') {
      const unknown = !a.from.trusted;
      return h('div', { class: 'hu-card nb-card nb-ask' + (unknown ? ' nb-ask-warn' : ''), role: 'alertdialog', 'aria-labelledby': `${a.id}-t`, 'data-ask': a.id },
        unknown ? h('div', { class: 'pill warn' }, tr('nearby.incoming.unknown')) : null,
        h('h3', { class: 'nb-h', id: `${a.id}-t` }, tr('nearby.incoming.title', { name: a.from.name })),
        unknown ? h('p', { class: 'nb-muted' }, tr('nearby.incoming.unknown.hint')) : null,
        h('p', { class: 'nb-muted' }, tr('nearby.incoming.from', { name: a.from.name, kind: kindLabel(a.from.kind === 'mobile' ? 'phone' : a.from.kind), address: a.from.address || '-', id: a.from.idShort || '-' })),
        h('ul', { class: 'nb-files' }, a.files.slice(0, 20).map((f) => h('li', {}, h('span', {}, f.name), h('span', {}, sizeText(f.size))))),
        h('p', { class: 'nb-muted' }, tr('nearby.incoming.count', { n: a.files.length, size: sizeText(a.total) }) + '. ' + tr('nearby.incoming.saveto', { folder: a.saveTo })),
        h('div', { class: 'nb-row' },
          h('button', { class: 'hu-btn', type: 'button', onclick: () => answer(true, 'nearby.answer.accepted') }, tr('nearby.incoming.accept')),
          h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => answer(false, 'nearby.answer.declined') }, tr('nearby.incoming.decline'))));
    }
    if (a.kind === 'send') {
      return h('div', { class: 'hu-card nb-card nb-ask', role: 'alertdialog', 'aria-labelledby': `${a.id}-t`, 'data-ask': a.id },
        h('h3', { class: 'nb-h', id: `${a.id}-t` }, tr('nearby.confirm.title', { name: a.peer.name })),
        h('p', { class: 'nb-muted' }, tr('nearby.confirm.hint')),
        h('ul', { class: 'nb-files' }, a.files.slice(0, 20).map((f) => h('li', {}, h('span', {}, f.name), h('span', {}, sizeText(f.size))))),
        h('div', { class: 'nb-row' },
          h('button', { class: 'hu-btn', type: 'button', onclick: () => answer(true) }, tr('nearby.confirm.yes')),
          h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => answer(false) }, tr('nearby.confirm.no'))));
    }
    // pin
    const input = h('input', { class: 'input nb-in', type: 'password', inputmode: 'numeric', autocomplete: 'off', 'aria-label': tr('nearby.pin.label'), maxlength: '12' });
    const go = () => answer(input.value);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return h('div', { class: 'hu-card nb-card nb-ask', role: 'alertdialog', 'aria-labelledby': `${a.id}-t`, 'data-ask': a.id },
      h('h3', { class: 'nb-h', id: `${a.id}-t` }, tr('nearby.pin.title', { name: a.peer.name })),
      h('p', { class: 'nb-muted' }, a.retry ? tr('nearby.pin.retry') : tr('nearby.pin.hint', { name: a.peer.name })),
      h('div', { class: 'nb-row' }, input,
        h('button', { class: 'hu-btn', type: 'button', onclick: go }, tr('nearby.pin.send')),
        h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => answer(null) }, tr('nearby.pin.cancel'))));
  }
  function renderAsks() {
    const had = askBox.querySelector('[data-ask]');
    askBox.replaceChildren(...((st && st.asks) || []).map(askCard));
    const first = askBox.querySelector('button, input');
    if (first && !had) first.focus(); // a new question takes focus so keyboard and screen reader users meet it first
  }

  // ---- main body ----
  function deviceBtn(p) {
    const busy = !!sending;
    return h('li', {}, h('button', { class: 'nb-dev', type: 'button', disabled: busy || false, 'aria-label': tr('nearby.devices.send', { name: p.name }), onclick: () => sendTo(p) },
      h('span', { class: 'nb-dev-name' }, p.name), h('span', { class: 'nb-dev-kind' }, kindLabel(p.kind))));
  }
  function render() {
    if (dead) return;
    sw.setChecked(!!(st && st.enabled));
    renderAsks();
    if (!st || !st.enabled || !st.running) {
      const err = st && st.error ? tr(st.error === 'no_private_network' ? 'nearby.error.no_private_network' : 'nearby.error.generic') : '';
      body.replaceChildren(...[err ? h('div', { class: 'hu-card nb-card nb-error', role: 'alert' }, err) : null,
        h('div', { class: 'nb-empty' }, h('b', {}, tr('nearby.off.title')), h('div', {}, tr('nearby.off.body')))].filter(Boolean));
      return;
    }
    const names = (list) => [...new Set(list.map((x) => x.name))].join(', ');
    const statusCard = h('div', { class: 'hu-card nb-card' },
      h('h3', { class: 'nb-h' }, tr('nearby.status.title')),
      st.pin ? h('div', {}, h('div', { class: 'nb-muted' }, tr('nearby.status.pin')), h('div', { class: 'nb-pin', 'aria-label': st.pin.split('').join(' ') }, st.pin), h('p', { class: 'nb-muted' }, tr('nearby.status.pin.hint'))) : null,
      h('p', { class: 'nb-muted' }, tr('nearby.status.on', { names: names(st.addresses) })),
      st.skipped && st.skipped.length ? h('p', { class: 'nb-muted' }, tr('nearby.status.skipped', { names: names(st.skipped) })) : null,
      h('p', { class: 'nb-muted' }, tr('nearby.status.saveto', { folder: st.saveTo })));

    const chooseBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: choose }, tr('nearby.send.choose'));
    const stagedCard = h('div', { class: 'hu-card nb-card' },
      h('h3', { class: 'nb-h' }, tr('nearby.send.title')),
      staged.length ? h('ul', { class: 'nb-files' }, staged.map((f) => h('li', {}, h('span', {}, f.name), h('span', {}, sizeText(f.size))))) : h('p', { class: 'nb-muted' }, tr('nearby.send.none')),
      h('div', { class: 'nb-row' }, chooseBtn, staged.length ? h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => { staged = []; render(); } }, tr('nearby.send.clear')) : null));

    const addIn = h('input', { class: 'input nb-in', type: 'text', 'aria-label': tr('nearby.add.label'), placeholder: tr('nearby.add.placeholder'), autocomplete: 'off' });
    const add = async () => {
      if (!addIn.value.trim()) return;
      try { await N.addAddress(addIn.value.trim()); addIn.value = ''; await reload(); } catch { msg.textContent = tr('nearby.add.fail'); }
    };
    addIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });

    const prog = [...progress.values()].filter((p) => p.direction === 'send');
    bar = null;
    const sendingCard = sending ? h('div', { class: 'hu-card nb-card' },
      h('div', {}, tr('nearby.sending', { name: (prog[0] && prog[0].name) || (staged[0] && staged[0].name) || '', peer: sending.peer.name })),
      (bar = h('div', { class: 'nb-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, h('i', {}))),
      h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => sending.id && N.cancel(sending.id) }, tr('nearby.cancel'))) : null;

    const peers = st.peers || [];
    const recv = st.received || [];
    body.replaceChildren(...[statusCard, stagedCard, sendingCard,
      h('h3', { class: 'nb-h' }, tr('nearby.devices.title')),
      peers.length ? h('ul', { class: 'nb-devices' }, peers.map(deviceBtn)) : h('p', { class: 'nb-empty' }, tr('nearby.devices.empty')),
      h('div', { class: 'hu-card nb-card' }, h('div', { class: 'nb-row' }, addIn, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: add }, tr('nearby.add.button')))),
      h('h3', { class: 'nb-h' }, tr('nearby.received.title')),
      recv.length ? h('ul', { class: 'nb-files' }, recv.map((r) => h('li', {}, h('span', {}, r.files.join(', ')), h('span', {}, tr('nearby.received.from', { name: r.from }))))) : h('p', { class: 'nb-muted' }, tr('nearby.received.empty'))].filter(Boolean));
  }

  async function choose() {
    try { const picked = await N.pickFiles(); if (picked && picked.length) staged = picked; } catch { msg.textContent = tr('nearby.error.generic'); }
    render();
  }
  async function sendTo(p) {
    if (!staged.length) { msg.textContent = tr('nearby.devices.pickfirst'); say(live, tr('nearby.devices.pickfirst')); return; }
    msg.textContent = ''; progress.clear(); sending = { peer: p, id: null }; render();
    try {
      await N.send(staged.map((f) => f.path), p.id);
      msg.textContent = tr('nearby.sent', { peer: p.name }); say(live, msg.textContent); staged = [];
    } catch (e) {
      msg.textContent = e && e.code === 'cancelled' ? tr('nearby.send.cancelled') : failText(e && e.code, p.name); say(live, msg.textContent);
    } finally { sending = null; progress.clear(); await reload(); }
  }

  async function reload() {
    try { st = await N.state(); } catch { st = null; body.replaceChildren(h('p', { class: 'nb-empty' }, tr('nearby.error.load'))); return; }
    render();
  }
  async function refresh() { try { if (st && st.running) await N.refresh(); } catch { /* shown by reload */ } await reload(); }

  const off = N.onEvent ? N.onEvent((e) => {
    if (dead || !e) return;
    if (e.type === 'send-start' && sending) { sending.id = e.id; render(); return; }
    if (e.type === 'progress') {
      progress.set(e.progress.sessionId + e.progress.name, e.progress);
      if (bar && e.progress.direction === 'send' && e.progress.total) { const pct = Math.round(100 * e.progress.bytes / e.progress.total); bar.setAttribute('aria-valuenow', String(pct)); bar.firstChild.style.width = pct + '%'; }
      return;
    }
    reload();
  }) : () => {};

  (async () => { await loadDefaults(); labels(); await reload(); })();
  return { refresh, destroy() { dead = true; off(); root.remove(); } };
}
