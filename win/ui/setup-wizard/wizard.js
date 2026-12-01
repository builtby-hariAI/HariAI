// Built by Hari - MIT License
// Setup wizard screens: role, find and pair the main device, what syncs, the AI brain, privacy, updates, review.
// This file only draws. Every rule (what is allowed, what conflicts, what is saved) lives in services/setup-host/host.js and is
// reached through api.setup. Strings live in wizard.locale.json (merge into locales/en.json); a missing key falls back to that file.
import { t } from '../t.js';
import { h, toggle, choice, liveRegion, say } from '../core.js';
import { icon } from '../icons.js';

let defaults = null;
async function loadDefaults() {
  if (defaults) return defaults;
  try { defaults = await (await fetch(new URL('./wizard.locale.json', import.meta.url))).json(); } catch { defaults = {}; }
  return defaults;
}
/** t() first (the host's locale), then the bundled English, then the key. */
function tr(key, vars) {
  const s = t(key, vars);
  if (s !== key || !defaults || !(key in defaults)) return s;
  return defaults[key].replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
}

const BRAIN_CHOICES = ['home', 'claude-cli', 'own-key', 'local', 'none'];

/**
 * mount(el, {api, onDone}) -> {refresh, destroy}
 * api.setup = the setup host: view(), next(), back(), scan(), chooseRole(r), chooseSimple(), chooseHari(), setTransports(t), setSync(k, on),
 *   setPersonality(on), setBrain(patch), setKey(k), setPrivacy(p), setUpdates(p), selectHub(id), addHubAddress(text), startPairing(), submitCode(c),
 *   cancelPairing(), pairLater(), applyFix(a), exportBundle(), importBundle(text, opts)
 * onDone({ok:true, result}) after the setup is saved. onSkip() = "Skip for now" on the first page (nothing is saved; the wizard comes back next start).
 */
export function mount(el, { api, onDone, onSkip } = {}) {
  const S = api.setup;
  const root = h('section', { class: 'sw-root', 'aria-labelledby': 'sw-title' });
  const live = liveRegion();
  const body = h('div', { class: 'sw-body' });
  const titleEl = h('h1', { class: 'ttl', id: 'sw-title' });
  const subEl = h('p', { class: 'sub' });
  const stepsEl = h('div', { class: 'hu-dots', 'aria-hidden': 'true' });
  const stepEl = h('p', { class: 'lab sw-step' });
  root.append(h('header', { class: 'sw-head' }, h('span', { class: 'orb sm', 'aria-hidden': 'true' }, h('span', { class: 'eyes' }, h('i'), h('i'))),
    h('div', { class: 'grow' }, titleEl, subEl), h('div', { class: 'sw-stepbox' }, stepsEl, stepEl)), body, live);
  el.append(root);
  let dead = false;
  // Which installer this is. The public (friend) build never offers Hari's own ready-made setup; his private build does.
  let flavor = 'friend';
  // Never wait for it: the wizard draws at once with the friend default and draws again if the answer says 'hari'.
  Promise.resolve(api.app && api.app.info ? api.app.info() : null).then((i) => { if (i && i.flavor === 'hari' && flavor !== 'hari') { flavor = 'hari'; if (!dead && lastRendered) render(false); } }).catch(() => {});
  let lastRendered = false;
  let commit = async () => {};
  let roleNext = null;       // first page: what Next does when one of the two big cards is picked
  let choicePick = null;     // first page: 'simple' | 'hari' | a role id, until Next
  let pairTimer = null;
  let seenPairing = 'idle';

  const call = async (fn, ...a) => { try { return await fn.apply(S, a); } catch (e) { say(live, (e && e.message) || tr('setup.err.save_failed')); return null; } };

  async function render(focusHeading = true) {
    if (dead) return;
    const v = await call(S.view);
    if (!v || dead) return;
    lastRendered = true;
    // The refresh timer only runs while a pairing is waiting for digits.
    seenPairing = v.pairing.status;
    const waiting = v.screen === 'pair' && !v.done && (v.pairing.status === 'waiting-code' || v.pairing.status === 'pairing');
    if (!waiting && pairTimer) { clearInterval(pairTimer); pairTimer = null; }
    commit = async () => {}; roleNext = null;
    body.textContent = '';
    drawProgress(v);
    body.append(conflicts(v));
    const draw = SCREENS[v.done ? 'done' : v.screen];
    body.append(draw(v));
    if (v.error) body.append(h('p', { class: 'hu-bad sw-error', role: 'alert' }, v.error.message));
    body.append(nav(v));
    const hd = body.querySelector('.sw-h');
    if (hd && focusHeading) hd.focus();
  }

  // ---- shared bits ----
  function drawProgress(v) {
    stepsEl.textContent = '';
    for (let i = 0; i < v.total; i++) stepsEl.append(h('i', { class: v.done || i <= v.index ? 'on' : '' }));
    stepEl.textContent = v.done ? tr('setup.ui.done.step') : tr('setup.ui.step', { n: v.index + 1, total: v.total });
  }
  const heading = (key) => h('h2', { class: 'sw-h', tabindex: '-1' }, tr(key));
  const card = (...kids) => h('div', { class: 'hu-card sw-card' }, ...kids);
  const hint = (text) => h('p', { class: 'hu-hint sw-hint' }, text);
  const btn = (label, onclick, ghost, size = '') => h('button', { class: (ghost ? 'hu-btn hu-ghost' : 'hu-btn') + size, type: 'button', onclick }, label);
  const field = (label, input, hintText) => h('label', { class: 'hu-field sw-field' }, h('span', { class: 'sw-label' }, label), input, hintText ? h('span', { class: 'hu-hint sw-hint' }, hintText) : null);

  function conflicts(v) {
    const box = h('div', { class: 'sw-conflicts', role: 'region', 'aria-label': tr('setup.ui.conflicts') });
    for (const c of v.conflicts) {
      if (c.severity === 'info') continue;
      const row = h('div', { class: 'callout sw-conflict sw-' + c.severity + (c.severity === 'error' ? '' : ' warn'), role: c.severity === 'error' ? 'alert' : 'status' },
        h('strong', {}, tr(c.severity === 'error' ? 'setup.ui.conflict.error' : 'setup.ui.conflict.warn')), ' ', c.message);
      const fixes = h('div', { class: 'hu-actions sw-actions' });
      for (const f of c.fix) fixes.append(btn(tr('setup.fix.' + f), async () => { await call(S.applyFix, f); await render(); }, true));
      if (fixes.children && fixes.children.length) row.append(fixes);
      box.append(row);
    }
    return box;
  }

  function nav(v) {
    const row = h('div', { class: 'sw-nav' });
    if (v.done) return row;
    if (v.index === 0 && onSkip) row.append(h('button', { class: 'btn-quiet', type: 'button', onclick: () => onSkip() }, tr('setup.ui.skip')));
    else row.append(btn(tr('setup.ui.back'), async () => { await call(S.back); await render(); }, true));
    const last = v.screen === 'review';
    const next = btn(tr(last ? 'setup.ui.finish' : 'setup.ui.next'), async () => {
      if (roleNext) { await roleNext(); await render(); return; }
      await commit();
      const r = await call(S.next);
      if (r && r.ok && last) { say(live, tr('setup.ui.saved')); if (onDone) onDone({ ok: true, result: r.result }); }
      await render();
    }, false, ' lg');
    row.append(next);
    return row;
  }

  // ---- screens ----
  const SCREENS = {
    role(v) {
      // Page 1: two big cards (the quick setups) and the three roles as rows. Picking only selects; Next does the rest.
      const showHari = flavor === 'hari' || v.mode === 'hari';
      const cur = choicePick || (v.mode === 'hari' ? 'hari' : 'simple');
      const quick = cur === 'simple' || cur === 'hari';
      roleNext = quick ? async () => { choicePick = null; await call(cur === 'simple' ? S.chooseSimple : S.chooseHari); } : null;
      const pickQuick = async (id) => { choicePick = id; await render(false); };
      const big = (id, ic, pill, plain, title, body) => {
        const input = h('input', { type: 'radio', name: 'sw-quick', value: id, checked: cur === id });
        input.addEventListener('change', () => pickQuick(id));
        return h('label', { class: 'hu-opt sw-big' }, input,
          h('span', { class: 'top' }, h('span', { class: 'tile-ic' }, icon(ic, 'lg')), h('span', { class: 'pill' + (plain ? ' plain' : '') }, pill)),
          h('span', {}, h('b', {}, title), h('span', { class: 'hu-hint' }, body)));
      };
      const wrap = h('div', { class: 'hu-card hero sw-hero' });
      wrap.append(h('div', {}, heading('setup.ui.role.title'), hint(tr('setup.ui.role.hint'))),
        h('div', { class: 'sw-quick' + (showHari ? '' : ' sw-one'), role: 'radiogroup', 'aria-label': tr('setup.ui.quick.legend') },
          big('simple', 'laptop', tr('setup.ui.pill.simple'), false, tr('setup.ui.simple.title'), tr('setup.ui.simple.body')),
          showHari ? big('hari', 'hub', tr('setup.ui.pill.preset'), true, tr('setup.ui.hari.title'), tr('setup.ui.hari.body')) : null));
      wrap.append(choice('sw-role', tr('setup.ui.role.legend'), [
        { value: 'hub', label: tr('setup.ui.role.hub'), hint: tr('setup.ui.role.hub.body') },
        { value: 'connected', label: tr('setup.ui.role.connected'), hint: tr('setup.ui.role.connected.body') },
        { value: 'standalone', label: tr('setup.ui.role.standalone'), hint: tr('setup.ui.role.standalone.body') },
      ], quick ? null : cur, async (r) => { choicePick = r; await call(S.chooseRole, r); await render(false); }));
      if (!quick && v.mode === 'custom' && v.drafts.role.role && v.drafts.role.role !== 'standalone') {
        const tp = v.drafts.role.transports;
        const set = async (patch) => { await call(S.setTransports, { ...tp, ...patch }); await render(false); };
        wrap.append(h('div', {}, h('p', { class: 'sw-label' }, tr('setup.ui.transports')),
          toggle(tr('setup.ui.ts'), tp.tailscale, (on) => set({ tailscale: on }), tr('setup.ui.ts.hint')),
          toggle(tr('setup.ui.lan'), tp.lan, (on) => set({ lan: on }), tr('setup.ui.lan.hint'))));
      }
      wrap.append(h('div', { class: 'callout' }, icon('lock'), h('span', { class: 'sw-private' }, tr('setup.ui.private'))));
      const imp = h('textarea', { class: 'textarea sw-text', rows: '3', 'aria-label': tr('setup.ui.import.label') });
      return h('div', { class: 'sw-page' }, wrap, h('details', { class: 'hu-card sw-card' }, h('summary', {}, tr('setup.ui.import.summary')), hint(tr('setup.ui.import.body')), imp,
        btn(tr('setup.ui.import.go'), async () => {
          let bundle;
          try { bundle = JSON.parse(imp.value); } catch { say(live, tr('setup.err.import_format')); return; }
          try { await S.importBundle(bundle); /* the confirmation dialog is shown by the main process, not here */ } catch (e) { say(live, e.message); return; }
          await render();
        }, true)));
    },

    pair(v) {
      const wrap = h('div');
      wrap.append(heading('setup.ui.pair.title'), hint(tr('setup.ui.pair.body')));
      const list = h('div', { class: 'sw-card' });
      wrap.append(list);
      list.append(h('div', { class: 'hu-actions sw-actions' }, btn(tr(v.peers.length ? 'setup.ui.pair.rescan' : 'setup.ui.pair.scan'), async () => { await call(S.scan); await render(false); }, true)));
      if (v.scanError) list.append(h('p', { class: 'hu-bad sw-error', role: 'alert' }, v.scanError.message));
      if (!v.hubCandidates.length) list.append(hint(tr('setup.ui.pair.none')));
      else {
        list.append(choice('sw-hub', tr('setup.ui.pair.pick'), v.hubCandidates.map((c) => ({ value: c.id, label: c.name, hint: tr(c.online ? 'setup.ui.pair.online' : 'setup.ui.pair.offline') })),
          v.drafts.pair.hubId, async (id) => { await call(S.selectHub, id); await render(false); }));
      }
      const addr = h('input', { class: 'input sw-input', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '100.64.0.2', 'aria-label': tr('setup.ui.pair.addr') });
      list.append(field(tr('setup.ui.pair.addr'), addr, tr('setup.ui.pair.addr.hint')),
        h('div', { class: 'hu-actions sw-actions' }, btn(tr('setup.ui.pair.addr.go'), async () => { await call(S.addHubAddress, addr.value); await render(false); }, true)));
      const hubId = v.drafts.pair.hubId;
      const p = v.pairing;
      if (hubId) {
        const box = card();
        if (p.status === 'paired') box.append(h('p', { class: 'hu-ok sw-ok', role: 'status' }, tr('setup.ui.pair.done')));
        else if (v.drafts.pair.later) box.append(h('p', { class: 'sw-hint', role: 'status' }, tr('setup.ui.pair.later.set')));
        else if (p.status === 'waiting-code' || p.status === 'pairing') {
          box.append(h('p', {}, tr('setup.ui.pair.show'), ' ', h('strong', { class: 'sw-code' }, p.shownCode || '......')));
          const code = h('input', { class: 'input sw-input', type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '7', 'aria-label': tr('setup.ui.pair.type') });
          box.append(field(tr('setup.ui.pair.type'), code, tr('setup.ui.pair.type.hint')),
            h('div', { class: 'hu-actions sw-actions' }, btn(tr('setup.ui.pair.confirm'), async () => { await call(S.submitCode, code.value); await render(false); }),
              btn(tr('setup.ui.pair.cancel'), async () => { await call(S.cancelPairing); await render(false); }, true)));
          // Redraw only when the pairing state changes, so digits being typed are never wiped.
          if (!pairTimer) pairTimer = setInterval(async () => { const now = await call(S.view); if (!dead && now && now.pairing.status !== seenPairing) render(false); }, 1500);
        } else {
          if (p.error) box.append(h('p', { class: 'hu-bad sw-error', role: 'alert' }, p.error.message));
          box.append(h('div', { class: 'hu-actions sw-actions' },
            btn(tr('setup.ui.pair.start'), async () => { const run = call(S.startPairing); await render(false); run.then(() => render(false)); }),
            btn(tr('setup.ui.pair.later'), async () => { await call(S.pairLater); await render(false); }, true)));
        }
        list.append(box);
      }
      return wrap;
    },

    sync(v) {
      const wrap = h('div');
      wrap.append(heading('setup.ui.sync.title'), hint(tr('setup.ui.sync.body')));
      const c = card();
      for (const k of v.sync.items) c.append(toggle(tr('setup.sync.' + k), v.drafts.sync[k], async (on) => { await call(S.setSync, k, on); }, tr('setup.ui.sync.' + k + '.hint')));
      wrap.append(c);
      wrap.append(card(h('strong', {}, tr('setup.ui.personality.title')), hint(tr('setup.ui.personality.body')),
        toggle(tr('setup.ui.personality.switch'), v.sync.personality, async (on) => { await call(S.setPersonality, on); })));
      return wrap;
    },

    brain(v) {
      const wrap = h('div');
      wrap.append(heading('setup.ui.brain.title'), hint(tr('setup.ui.brain.body')));
      const b = v.drafts.brain;
      const connected = v.drafts.role.role === 'connected';
      const opts = BRAIN_CHOICES.filter((k) => k !== 'home' || connected);
      const hintFor = (k) => (k === 'claude-cli' ? tr(v.caps.claudeCliLoggedIn ? 'setup.ui.brain.cli.in' : 'setup.ui.brain.cli.out') : tr('setup.ui.brain.' + k + '.hint'));
      wrap.append(card(choice('sw-primary', tr('setup.ui.brain.primary'), opts.map((k) => ({ value: k, label: tr('setup.brain.' + k, { model: '' }), hint: hintFor(k) })), b.primary,
        async (k) => { await call(S.setBrain, { primary: k }); await render(false); })));
      if (b.primary !== 'none') {
        wrap.append(card(choice('sw-fallback', tr('setup.ui.brain.fallback'), [{ value: '', label: tr('setup.ui.brain.nofallback') }].concat(opts.filter((k) => k !== 'none' && k !== b.primary).map((k) => ({ value: k, label: tr('setup.brain.' + k, { model: '' }) }))), b.fallback || '',
          async (k) => { await call(S.setBrain, { fallback: k }); await render(false); })));
      }
      const uses = (k) => b.primary === k || b.fallback === k;
      if (uses('own-key')) {
        const key = h('input', { class: 'input sw-input', type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': tr('setup.ui.brain.key') });
        if (v.hasKey) key.setAttribute('placeholder', tr('setup.ui.brain.key.kept'));
        commit = async () => { if (key.value) await call(S.setKey, key.value); };
        wrap.append(card(field(tr('setup.ui.brain.key'), key, tr('setup.ui.brain.key.hint'))));
      }
      if (uses('local')) {
        const rows = v.models[b.flavor] || [];
        const lc = card(choice('sw-flavor', tr('setup.ui.brain.flavor'), [
          { value: 'standard', label: tr('setup.ui.brain.standard'), hint: tr('setup.ui.brain.standard.hint') },
          { value: 'uncensored', label: tr('setup.ui.brain.uncensored'), hint: tr('setup.ui.brain.uncensored.hint') }], b.flavor, async (f) => { await call(S.setBrain, { flavor: f }); await render(false); }));
        lc.append(choice('sw-model', tr('setup.ui.brain.model'), rows.map((m) => ({ value: m.id, label: m.name, hint: m.blurb })), b.localModel, async (id) => { await call(S.setBrain, { localModel: id }); }));
        if (!v.caps.localModelCapable) lc.append(h('p', { class: 'hu-warn sw-warn' }, tr('setup.ui.brain.lowhw')));
        wrap.append(lc);
      }
      wrap.append(card(choice('sw-game', tr('setup.ui.game.legend'), ['pause', 'light', 'ignore'].map((g) => ({ value: g, label: tr('setup.game.' + g), hint: tr('setup.ui.game.' + g + '.hint') })), b.gameMode,
        async (g) => { await call(S.setBrain, { gameMode: g }); })));
      return wrap;
    },

    privacy(v) {
      const wrap = h('div');
      wrap.append(heading('setup.ui.privacy.title'), hint(tr('setup.ui.privacy.body')));
      const days = h('input', { class: 'input sw-input', type: 'number', min: '0', max: '365', step: '1', inputmode: 'numeric', value: String(v.drafts.privacy.logDays) });
      commit = async () => { await call(S.setPrivacy, { logDays: days.value === '' ? null : Number(days.value) }); };
      wrap.append(card(field(tr('setup.ui.privacy.days'), days, tr('setup.ui.privacy.days.hint')),
        toggle(tr('setup.ui.privacy.enc'), v.drafts.privacy.encryption, async (on) => { await call(S.setPrivacy, { encryption: on }); }, tr('setup.ui.privacy.enc.hint'))));
      return wrap;
    },

    updates(v) {
      const wrap = h('div');
      wrap.append(heading('setup.ui.updates.title'), hint(tr('setup.ui.updates.body')));
      wrap.append(card(choice('sw-channel', tr('setup.ui.updates.channel'), [
        { value: 'stable', label: tr('setup.channel.stable'), hint: tr('setup.ui.updates.stable.hint') },
        { value: 'beta', label: tr('setup.channel.beta'), hint: tr('setup.ui.updates.beta.hint') }], v.drafts.updates.channel, async (c) => { await call(S.setUpdates, { channel: c }); }),
        toggle(tr('setup.ui.updates.daily'), v.drafts.updates.daily, async (on) => { await call(S.setUpdates, { daily: on }); })));
      return wrap;
    },

    review(v) {
      const wrap = h('div');
      wrap.append(heading('setup.ui.review.title'), hint(tr('setup.ui.review.body')));
      const dl = h('dl', { class: 'sw-summary' });
      for (const r of v.summary || []) dl.append(h('dt', {}, r.label), h('dd', {}, r.value));
      wrap.append(card(dl));
      if (v.pendingPairing) wrap.append(h('p', { class: 'hu-warn sw-warn', role: 'status' }, tr('setup.ui.review.pending')));
      for (const w of v.warnings) wrap.append(h('p', { class: 'sw-hint' }, w));
      if (v.drafts.role.role !== 'standalone' && v.mode !== 'friend') {
        wrap.append(card(h('strong', {}, tr('setup.ui.personality.title')), hint(tr('setup.ui.personality.body')),
          toggle(tr('setup.ui.personality.switch'), v.sync.personality, async (on) => { await call(S.setPersonality, on); await render(false); })));
      }
      return wrap;
    },

    done(v) {
      const wrap = h('div');
      wrap.append(heading('setup.ui.done.title'), hint(tr(v.pendingPairing ? 'setup.ui.done.pending' : 'setup.ui.done.body')));
      const dl = h('dl', { class: 'sw-summary' });
      for (const r of v.summary || []) dl.append(h('dt', {}, r.label), h('dd', {}, r.value));
      wrap.append(card(dl));
      const out = h('textarea', { class: 'textarea sw-text', rows: '4', readonly: true, hidden: true, 'aria-label': tr('setup.ui.export.label') });
      wrap.append(card(h('strong', {}, tr('setup.ui.export.title')), hint(tr('setup.ui.export.body')),
        btn(tr('setup.ui.export.go'), async () => { const b = await call(S.exportBundle); if (b) { out.value = JSON.stringify(b); out.hidden = false; } }, true), out));
      wrap.append(h('div', { class: 'sw-nav' }, btn(tr('setup.ui.back'), async () => { await call(S.back); await render(); }, true)));
      return wrap;
    },
  };

  loadDefaults().then(async () => {
    titleEl.textContent = tr('setup.ui.title'); subEl.textContent = tr('setup.ui.sub');
    await call(S.scan); await render();
  });
  return {
    refresh: () => render(false),
    destroy() { dead = true; if (pairTimer) clearInterval(pairTimer); root.remove(); },
  };
}
