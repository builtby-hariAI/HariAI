// Built by Hari - MIT License
// AI setup wizard: checks, recommendation, download, quick test, voice test. Failure -> "Get help from Claude Code".
import { t } from './t.js';
import { h, choice, liveRegion, say, downloadControl, fmtBytes } from './core.js';

const STEPS = ['checks', 'pick', 'download', 'test', 'voice'];

/** Build the prompt a user pastes into Claude Code. Text lives in locales/en.json (wizard.helpPrompt). */
export function buildHelpPrompt(ctx, diagPath) {
  const sys = ctx.system || {};
  const u = t('report.unknown');
  return t('wizard.helpPrompt', {
    step: t('wizard.step.' + ctx.step), error: ctx.error || u,
    platform: ctx.info.platform || u, arch: ctx.info.arch || u, ram: sys.ramGb != null ? sys.ramGb : u,
    gpu: sys.gpu ? `${sys.gpu.name} (${sys.gpu.vramGb} GB)` : 'none', disk: sys.diskFreeGb != null ? sys.diskFreeGb : u,
    ollama: sys.ollama && sys.ollama.found ? sys.ollama.path : 'not found', model: ctx.modelId || u, diagPath: diagPath || u
  });
}

/** mount(el, {api, onDone}) -> {destroy}. onDone({ok:true}) when finished or onDone({ok:false}) on close. */
export function mount(el, { api, onDone }) {
  const root = h('div', { class: 'hu-root' });
  el.append(root);
  const live = liveRegion();
  const W = { step: 0, system: null, flavor: 'standard', modelId: null, reason: '', catalog: [], info: {}, dl: null, source: null, haveId: null };
  const OLLAMA_PAGE = 'https://ollama.com/download';
  const have = () => ((W.system && W.system.ollama && W.system.ollama.models) || []);
  // Room for a model on this PC (GB): video memory or three quarters of the RAM, whichever is more. Only used for a gentle warning.
  const room = () => { const s = W.system || {}; return Math.max(s.gpu ? s.gpu.vramGb || 0 : 0, (s.ramGb || 0) * 0.75); };
  const flavorOf = (id) => (/abliterated|uncensored/i.test(String(id)) ? 'uncensored' : 'standard');

  const go = (n) => { W.step = n; render(); };
  const body = h('div');

  function fail(step, err) {
    const msg = (err && err.message) || String(err);
    body.textContent = '';
    const out = h('div', { role: 'status', 'aria-live': 'polite' });
    body.append(h('h2', { tabindex: '-1', id: 'wz-h' }, t('wizard.fail.title', { step: t('wizard.step.' + STEPS[step]) })),
      h('div', { class: 'hu-callout' }, h('p', {}, t('wizard.fail.body')), h('code', { class: 'hu-bad' }, t('wizard.fail.error', { error: msg }))),
      h('div', { class: 'hu-actions' },
        h('button', { class: 'hu-btn', type: 'button', onclick: help }, t('wizard.fail.help')),
        h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => go(step) }, t('wizard.fail.retry'))),
      out);
    body.querySelector('#wz-h').focus();
    async function help() {
      const ctx = { step: STEPS[step], error: msg, system: W.system, info: W.info, modelId: W.modelId };
      let path = null, saveErr = null;
      try { path = (await api.diagnostics.save(ctx)).path; } catch (e) { saveErr = e.message; }
      await api.app.copyText(buildHelpPrompt(ctx, path));
      out.textContent = saveErr ? t('wizard.fail.saveFail', { error: saveErr }) : t('wizard.fail.copied', { path });
    }
  }

  const heading = (key) => h('h2', { tabindex: '-1', id: 'wz-h' }, t(key));
  const focusH = () => { const e = body.querySelector('#wz-h'); if (e) e.focus(); };
  const btn = (label, fn, ghost) => h('button', { class: 'hu-btn' + (ghost ? ' hu-ghost' : ''), type: 'button', onclick: fn }, label);

  const steps = {
    async checks() {
      body.append(heading('wizard.checks.title'), h('p', { class: 'hu-hint' }, t('wizard.checks.running')));
      focusH();
      try {
        W.info = await api.app.info();
        const s = W.system = await api.ai.checkSystem();
        const row = (k, v, cls) => h('div', { class: 'hu-check' }, h('strong', {}, t('wizard.checks.' + k)), h('span', { class: cls || '' }, v));
        body.textContent = '';
        body.append(heading('wizard.checks.title'),
          row('gpu', s.gpu ? t('wizard.checks.gpuOk', { name: s.gpu.name, vram: s.gpu.vramGb }) : t('wizard.checks.gpuNone'), s.gpu ? 'hu-ok' : 'hu-warn'),
          row('ram', t('wizard.checks.ramOk', { ram: s.ramGb })),
          row('disk', s.diskFreeGb < 10 ? t('wizard.checks.diskLow', { disk: s.diskFreeGb }) : t('wizard.checks.diskOk', { disk: s.diskFreeGb }), s.diskFreeGb < 10 ? 'hu-warn' : 'hu-ok'),
          row('ollama', !s.ollama || !s.ollama.found ? t('wizard.checks.ollamaMissing') : s.ollama.running ? t('wizard.checks.ollamaRunning') : t('wizard.checks.ollamaFound'),
            s.ollama && s.ollama.found ? 'hu-ok' : 'hu-warn'),
          ...(s.ollama && s.ollama.found ? [row('models', have().length ? t('wizard.checks.modelsFound', { n: have().length, names: have().slice(0, 4).map((m) => m.id).join(', ') + (have().length > 4 ? ', ...' : '') }) : t('wizard.checks.modelsNone'))] : []));
        if (s.ollama && s.ollama.found) body.append(h('div', { class: 'hu-actions hu-end' }, btn(t('common.next'), () => go(1))));
        else {
          // No Ollama yet: one plain way forward. HariAI does not install programs by itself; the friend installs Ollama, then checks again.
          body.append(h('div', { class: 'hu-callout hu-info' }, h('p', {}, t('wizard.ollama.get.body'))),
            h('div', { class: 'hu-actions hu-end' },
              btn(t('wizard.ollama.get'), () => { Promise.resolve(api.app.openExternal(OLLAMA_PAGE)).catch(() => {}); }),
              btn(t('wizard.ollama.again'), () => go(0), true)));
        }
        focusH();
      } catch (e) { fail(0, e); }
    },

    async pick() {
      try {
        W.catalog = await api.ai.catalog();
        const rec = await api.ai.recommend(W.flavor);
        W.modelId = rec.modelId; W.reason = rec.reason;
      } catch (e) { return fail(1, e); }
      // Models already on this PC (for example from the old app) come first: using one needs no download at all.
      const owned = have();
      const suggested = W.system && W.system.ollama ? W.system.ollama.suggested : null;
      if (W.source === null) W.source = owned.length && suggested ? 'have' : 'new';
      if (!W.haveId || !owned.some((x) => x.id === W.haveId)) W.haveId = suggested || (owned[0] && owned[0].id) || null;
      const ownedIds = new Set(owned.map((x) => x.id));
      const sourceChoice = (value) => choice('wz-source', t('wizard.pick.source'), [
        { value: 'have', label: t('wizard.pick.source.have'), hint: t('wizard.pick.source.have.hint') },
        { value: 'new', label: t('wizard.pick.source.new'), hint: t('wizard.pick.source.new.hint') }
      ], value, (v) => { W.source = v; draw(); });
      const drawHave = () => {
        body.textContent = '';
        const sel = owned.find((x) => x.id === W.haveId) || {};
        body.append(heading('wizard.pick.title'), h('p', { class: 'hu-hint' }, t('wizard.pick.haveBody')), sourceChoice('have'),
          choice('wz-have', t('wizard.pick.haveLabel'), owned.map((x) => ({
            value: x.id, label: x.id + (x.id === suggested ? ' - ' + t('ai.catalog.recommended') : ''),
            hint: (x.sizeBytes ? fmtBytes(x.sizeBytes) + '. ' : '') + (x.fits === false ? t('wizard.pick.tooBig') : x.fits === true ? t('wizard.pick.fits') : t('wizard.pick.fitsUnknown'))
          })), W.haveId, (v) => { W.haveId = v; drawHave(); }),
          ...(sel.fits === false ? [h('p', { class: 'hu-hint hu-warn', role: 'status' }, t('wizard.pick.tooBigWarn'))] : []),
          h('div', { class: 'hu-actions hu-end' }, btn(t('common.back'), () => go(0), true),
            btn(t('wizard.pick.use'), () => { W.modelId = W.haveId; W.flavor = flavorOf(W.haveId); go(3); })));
        focusH();
      };
      const draw = () => {
        if (W.source === 'have' && owned.length) return drawHave();
        body.textContent = '';
        const m = W.catalog.find((x) => x.id === W.modelId) || {};
        const list = W.catalog.filter((x) => x.flavor === W.flavor);
        const big = !!(m.minRamGb && room() && m.minRamGb > room());
        body.append(heading('wizard.pick.title'), h('p', { class: 'hu-hint' }, t('wizard.pick.body')),
          ...(owned.length ? [sourceChoice('new')] : []),
          choice('wz-flavor', t('ai.flavor'), [
            { value: 'standard', label: t('ai.flavor.standard'), hint: t('ai.flavor.standard.hint') },
            { value: 'uncensored', label: t('ai.flavor.uncensored'), hint: t('ai.flavor.uncensored.hint') }
          ], W.flavor, async (v) => { W.flavor = v; const r = await api.ai.recommend(v); W.modelId = r.modelId; W.reason = r.reason; draw(); }),
          choice('wz-model', t('ai.catalog.label'), list.map((x) => ({
            value: x.id, label: x.name + (x.id === W.modelId && x.recommended !== false ? ' - ' + t('ai.catalog.recommended') : '') + (ownedIds.has(x.id) ? ' - ' + t('wizard.pick.onPc') : ''),
            hint: `${x.blurb} ${fmtBytes(x.sizeBytes)}, ${t('ai.catalog.needsRam', { ram: x.minRamGb })}`
          })), W.modelId, (v) => { W.modelId = v; draw(); }),
          ...(big ? [h('p', { class: 'hu-hint hu-warn', role: 'status' }, t('wizard.pick.tooBigWarn'))] : []),
          h('p', { class: 'hu-hint' }, t('wizard.pick.why', { reason: W.reason })),
          // A model that is already on this PC skips the download.
          h('div', { class: 'hu-actions hu-end' }, btn(t('common.back'), () => go(0), true),
            ownedIds.has(W.modelId) ? btn(t('wizard.pick.use'), () => go(3)) : btn(t('wizard.pick.go'), () => go(2))));
        focusH();
      };
      draw();
    },

    download() {
      body.append(heading('wizard.download.title'), h('p', { class: 'hu-hint' }, t('wizard.download.body')));
      // No Ollama (it was removed after the check): back to the check step, which says how to get it.
      const dl = W.dl = downloadControl({ api, modelId: W.modelId, onDone: () => go(3), onError: (e) => (e && e.code === 'no_runtime' ? go(0) : fail(2, e)) });
      body.append(dl.el); focusH(); dl.start();
    },

    test() {
      body.append(heading('wizard.test.title'), h('p', {}, t('wizard.test.body')));
      const out = h('div', { role: 'status', 'aria-live': 'polite' });
      const run = btn(t('wizard.test.run'), async () => {
        run.disabled = true; out.textContent = t('wizard.test.running');
        try {
          const r = await api.ai.quickTest(W.modelId);
          if (!r.ok) throw new Error(r.error || 'test failed');
          out.textContent = '';
          out.append(h('p', { class: 'hu-ok' }, t('wizard.test.ok', { seconds: (r.ms / 1000).toFixed(1) })), h('p', { class: 'hu-hint' }, t('wizard.test.reply', { reply: r.reply })),
            h('div', { class: 'hu-actions hu-end' }, btn(t('common.next'), () => go(4))));
        } catch (e) { fail(3, e); }
      });
      body.append(h('div', { class: 'hu-actions' }, run), out); focusH();
    },

    voice() {
      body.append(heading('wizard.voice.title'), h('p', {}, t('wizard.voice.body')));
      const out = h('div', { role: 'status', 'aria-live': 'polite' });
      const finish = async (voiceOn) => {
        await api.settings.set({ aiModelId: W.modelId, aiFlavor: W.flavor, voice: voiceOn });
        body.textContent = '';
        body.append(heading('wizard.finish.title'), h('p', {}, t('wizard.finish.body')),
          h('div', { class: 'hu-actions hu-end' }, btn(t('wizard.finish.button'), () => onDone && onDone({ ok: true }))));
        focusH();
      };
      const run = btn(t('wizard.voice.run'), async () => {
        run.disabled = true; out.textContent = t('wizard.voice.running');
        let r;
        try { r = await api.ai.voiceTest(); } catch (e) { r = { ok: false, error: e.message }; }
        out.textContent = '';
        // Voice is optional: when it is not ready the wizard still finishes, with voice off, and says where to add it later.
        if (r && r.ok) out.append(h('p', { class: 'hu-ok' }, t('wizard.voice.ok')), h('div', { class: 'hu-actions hu-end' }, btn(t('common.next'), () => finish(true))));
        else out.append(h('p', { class: 'hu-hint' }, t('wizard.voice.notReady')), h('div', { class: 'hu-actions hu-end' }, btn(t('wizard.voice.finishWithout'), () => finish(false))));
      });
      body.append(h('div', { class: 'hu-actions' }, run, btn(t('wizard.voice.skip'), () => finish(false), true)), out); focusH();
    }
  };

  function render() {
    body.textContent = '';
    renderNav();
    steps[STEPS[W.step]]();
    say(live, t('wizard.step.' + STEPS[W.step]));
  }
  const nav = h('ol', { class: 'hu-dots hu-steps', 'aria-label': t('wizard.title') });
  function renderNav() {
    nav.textContent = '';
    STEPS.forEach((s, i) => nav.append(h('li', { class: 'hu-pill' + (i <= W.step ? '' : ' hu-dim'), 'aria-current': i === W.step ? 'step' : false }, `${i + 1}. ${t('wizard.step.' + s)}`)));
  }
  nav.style.flexWrap = 'wrap';
  root.append(h('section', { class: 'hu-card hu-wrap' }, h('h1', {}, t('wizard.title')), nav, body), live);
  render();
  return { destroy() { if (W.dl) W.dl.destroy(); root.remove(); } };
}
