// Built by Hari - MIT License
// The chat page: streaming answers, model picker, Wake / Sleep. Nothing here starts the AI by itself:
// the AI process starts only when you send a message or press Wake.
import { t } from './t.js';
import { h, liveRegion, say } from './core.js';
import { mountOrb } from './orb.js';

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

/** mount(el, {api, onSetup, prefill}) -> {destroy, prefill(text)}. onSetup() opens the model wizard; prefill = a question to put in the box (PC Manager's "Ask HariAI"). */
export function mount(el, { api, onSetup, prefill: firstPrefill }) {
  const root = h('div', { class: 'ch-root' });
  el.append(root);
  const live = liveRegion();
  const offs = [];
  const S = { busy: false, id: null, power: 'off', models: null, st: null, bubble: null, text: '', stick: true, spoken: false, cues: true };
  let orb = null;

  // ---- toolbar
  const picker = h('select', { id: 'ch-model', 'aria-label': t('chat.model') });
  const pill = h('span', { class: 'ch-pill', role: 'status' });
  const powerBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => togglePower() });
  const newBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => newChat() }, t('chat.new'));
  const orbRoot = h('div', { class: 'hari-orb--compact' });
  // "Continue from <device>": shown only when handoff is on and another paired device wrote the latest message. Text only, never speaks.
  const contBtn = h('button', { class: 'hu-btn hu-ghost', type: 'button', hidden: true, onclick: () => continueFrom() });
  const bar = h('div', { class: 'ch-bar' }, h('label', { class: 'ch-pick', for: 'ch-model' }, h('span', { class: 'hu-muted' }, t('chat.model')), picker), pill, powerBtn, newBtn, contBtn, orbRoot);

  // ---- log + composer
  const log = h('div', { class: 'ch-log', role: 'log', 'aria-label': t('chat.log'), tabindex: '0' });
  log.addEventListener('scroll', () => { S.stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60; });
  const input = h('textarea', { id: 'ch-input', rows: '1', placeholder: t('chat.placeholder'), 'aria-label': t('chat.placeholder'), maxlength: '8000' });
  const sendBtn = h('button', { class: 'hu-btn', type: 'button', onclick: () => (S.busy ? stop() : send()) });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!S.busy) send(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; });
  const composer = h('div', { class: 'ch-composer' }, input, sendBtn);
  const hint = h('p', { class: 'hu-hint ch-hint' }, t('ai.neverAuto'));
  root.append(bar, log, composer, hint, live);

  const scroll = () => { if (S.stick) log.scrollTop = log.scrollHeight; };
  const add = (cls, ...kids) => { const n = h('div', { class: 'ch-msg ' + cls }, ...kids); log.append(n); scroll(); return n; };
  const userMsg = (text) => add('ch-user', h('div', { class: 'ch-text' }, text));
  const botMsg = (text) => { const body = h('div', { class: 'ch-text' }, text || ''); add('ch-bot', body); return body; };

  function empty() {
    log.textContent = '';
    const needsModel = !S.models || (S.models.brain === 'local' && !S.models.current);
    const card = h('div', { class: 'hu-card ch-empty' }, h('h2', {}, t(needsModel ? 'chat.setup.title' : 'chat.empty.title')),
      h('p', {}, t(needsModel ? 'chat.setup.body' : 'chat.empty.body')));
    if (needsModel) card.append(h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: () => onSetup && onSetup() }, t('chat.setup.go'))));
    log.append(card);
  }

  // ---- state
  function drawPower() {
    const m = S.models || {};
    const claude = m.brain === 'claude';
    powerBtn.hidden = claude;
    const label = { off: t('chat.power.off'), starting: t('chat.power.starting'), awake: t('chat.power.awake') }[S.power] || '';
    pill.textContent = claude ? t('chat.power.cloud') : label;
    pill.dataset.state = claude ? 'cloud' : S.power;
    powerBtn.textContent = S.power === 'off' ? t('chat.wake') : t('chat.sleep');
    powerBtn.disabled = S.power === 'starting' || (S.power === 'off' && !m.current);
    const gm = S.st && S.st.gameMode && S.st.gameMode.active;
    hint.textContent = gm ? t('chat.gamemode') : t('ai.neverAuto');
    hint.classList.toggle('hu-bad', !!gm);
  }
  function drawBusy() {
    sendBtn.textContent = S.busy ? t('chat.stop') : t('chat.send');
    sendBtn.classList.toggle('hu-ghost', S.busy);
    root.classList.toggle('ch-busy', S.busy);
    log.setAttribute('aria-busy', String(S.busy));
  }
  async function loadModels() {
    try { S.models = await api.ai.models(); } catch { S.models = { local: [], current: '', brain: 'local', claude: null }; }
    picker.textContent = '';
    const m = S.models;
    const local = h('optgroup', { label: t('chat.model.local') });
    for (const x of m.local) local.append(h('option', { value: 'local:' + x.id, selected: m.brain === 'local' && x.id === m.current }, x.name + (x.installed === false ? ' ' + t('chat.model.missing') : '')));
    if (!m.local.length) local.append(h('option', { value: '', disabled: true, selected: m.brain === 'local' }, t('chat.model.none')));
    picker.append(local);
    if (m.claude) picker.append(h('optgroup', { label: t('chat.model.cloud') }, h('option', { value: 'claude', selected: m.brain === 'claude' }, t('chat.model.claude'))));
    picker.disabled = S.busy;
    drawPower();
  }
  picker.addEventListener('change', async () => {
    const v = picker.value;
    await api.settings.set(v === 'claude' ? { brain: 'claude' } : { brain: 'local', aiModelId: v.slice(6) });
    say(live, t('chat.model.changed'));
    await loadModels();
    if (!log.querySelector('.ch-user')) empty();
  });

  async function togglePower() {
    powerBtn.disabled = true;
    try { await (S.power === 'off' ? api.power.wake() : api.power.sleep()); } catch (e) { add('ch-note', h('div', { class: 'hu-callout' }, e.message)); }
    S.st = await api.power.state(); drawPower();
  }

  // ---- chat
  function newChat() { if (S.busy) return; api.chat.clear(); empty(); input.focus(); }
  function stop() { if (S.id) api.chat.cancel(S.id); }
  async function refreshContinue() {
    if (!api.handoff) return;
    try { const l = await api.handoff.continueList(); S.cont = l && l[0] || null; } catch { S.cont = null; }
    contBtn.hidden = !S.cont;
    if (S.cont) contBtn.textContent = t('chat.continue').replace('{device}', S.cont.deviceName);
  }
  async function continueFrom() {
    if (!S.cont || S.busy) return;
    const th = await api.handoff.thread(S.cont.threadId);
    if (!th) return;
    log.textContent = '';
    for (const m of th.msgs) (m.role === 'user' ? userMsg : botMsg)(m.text);
    S.stick = true; log.scrollTop = log.scrollHeight; S.cont = null; contBtn.hidden = true; input.focus();
  }
  function finish() { S.busy = false; S.id = null; S.bubble = null; drawBusy(); picker.disabled = false; input.focus(); }

  const send = () => sendText(input.value.trim(), { spoken: false });
  /** One turn. spoken = it came from the orb: the answer is short and is read aloud when it finishes. */
  async function sendText(text, { spoken = false } = {}) {
    if (!text || S.busy) { if (spoken && orb) orb.machine.replyDone(); return; }
    if (!log.querySelector('.ch-msg')) log.textContent = '';
    input.value = ''; input.style.height = 'auto';
    userMsg(text);
    S.spoken = spoken; S.streamed = false;
    S.busy = true; S.id = uid(); S.text = ''; S.stick = true;
    S.bubble = botMsg('');
    S.bubble.parentNode.classList.add('ch-wait');
    S.bubble.textContent = t('chat.thinking');
    drawBusy(); picker.disabled = true;
    try { await api.chat.send({ id: S.id, text, spoken }); } catch (e) { onEvent({ id: S.id, ev: { type: 'error', message: e.message } }); }
  }

  function onEvent({ id, ev }) {
    if (id !== S.id || !S.bubble) return;
    const wrap = S.bubble.parentNode;
    if (ev.type === 'status') { if (!S.text) S.bubble.textContent = t(ev.status === 'waking' ? 'chat.waking' : 'chat.thinking'); }
    else if (ev.type === 'token') {
      if (!S.text) { S.bubble.textContent = ''; wrap.classList.remove('ch-wait'); }
      S.text += ev.text; S.bubble.append(document.createTextNode(ev.text)); scroll();
    } else if (ev.type === 'speech') {
      S.streamed = !!ev.streaming; // the engine reads the reply aloud as it is written; the orb plays the chunks
    } else if (ev.type === 'tool_start') {
      wrap.insertBefore(h('div', { class: 'ch-tool', 'data-id': ev.id }, t('chat.tool.run', { name: ev.name })), S.bubble); scroll();
    } else if (ev.type === 'tool_end') {
      const c = wrap.querySelector(`.ch-tool[data-id="${ev.id}"]`);
      if (c) { c.textContent = t(ev.ok ? 'chat.tool.ok' : 'chat.tool.fail', { name: ev.name }); c.classList.add(ev.ok ? 'hu-ok' : 'hu-bad'); }
    } else if (ev.type === 'error') {
      wrap.classList.remove('ch-wait');
      if (!S.text) S.bubble.parentNode.remove(); else S.bubble.parentNode.classList.add('ch-cut');
      const box = h('div', { class: 'hu-callout' }, h('p', {}, ev.message || t('chat.error')));
      if (ev.code === 'no_runtime' || ev.code === 'no_model') box.append(h('div', { class: 'hu-actions' }, h('button', { class: 'hu-btn', type: 'button', onclick: () => onSetup && onSetup() }, t('chat.setup.go'))));
      add('ch-note', box); say(live, ev.message || t('chat.error'));
      if (S.spoken && orb) orb.machine.replyDone();
      finish(); refreshState();
    } else if (ev.type === 'done') {
      wrap.classList.remove('ch-wait');
      if (!S.text) { S.bubble.textContent = ev.text || ''; }
      say(live, t('chat.done'));
      const reply = S.text || ev.text || '';
      if (S.spoken && orb && !S.streamed) orb.say(reply);
      finish(); refreshState();
    }
  }
  async function refreshState() { try { S.st = await api.power.state(); S.power = S.st.power; } catch { /* keep */ } drawPower(); loadModels(); }

  // ---- voice orb (push to talk). Needs the preload bridge and the two classic scripts from app.html; skipped without them.
  async function startOrb() {
    if (!window.hariVoice || !window.HariOrbMachine || !window.createMicCapture) return;
    try { await import('../vendor/hari-app-kit/face/face.js'); } catch { /* icon fallback */ }
    const workletUrl = new URL('/voice/pcm-worklet.js', location.href).href;
    orb = mountOrb(orbRoot, { api: window.hariVoice, cues: () => S.cues, mic: (cb) => window.createMicCapture(cb, { workletUrl }),
      onTranscript: (text) => sendText(text, { spoken: true }) });
    offs.push(api.events && api.events.onHotkey && api.events.onHotkey(() => orb && orb.toggle()));
    // Hold to talk (hotkey or tray): down opens the mic, up closes it and sends. Nothing else ever opens it.
    offs.push(api.events && api.events.onHotkeyDown && api.events.onHotkeyDown(() => orb && orb.holdStart()));
    offs.push(api.events && api.events.onHotkeyUp && api.events.onHotkeyUp(() => orb && orb.holdEnd()));
  }

  // ---- start
  (async () => {
    try { S.cues = (await api.settings.get()).soundCues !== false; } catch { /* default on */ }
    offs.push(api.settings.onChange && api.settings.onChange((s) => { S.cues = s.soundCues !== false; }));
    startOrb();
    offs.push(api.chat.onEvent(onEvent));
    offs.push(api.power.onState((p) => { S.power = p; drawPower(); loadModels(); }));
    offs.push(api.settings.onChange && api.settings.onChange(() => loadModels()));
    S.st = await api.power.state(); S.power = S.st.power;
    await loadModels();
    drawBusy();
    const past = await api.chat.history();
    if (past.length) { log.textContent = ''; for (const m of past) (m.role === 'user' ? userMsg : botMsg)(m.content); S.stick = true; log.scrollTop = log.scrollHeight; } else empty();
    refreshContinue();
    if (api.handoff && api.handoff.onChange) offs.push(api.handoff.onChange(refreshContinue));
    if (firstPrefill) { input.value = firstPrefill; input.dispatchEvent(new Event('input')); }
    input.focus();
  })();

  return {
    prefill(text) { input.value = String(text || ''); input.dispatchEvent(new Event('input')); input.focus(); },
    destroy() { offs.forEach((f) => f && f()); if (orb) orb.destroy(); if (S.id) api.chat.cancel(S.id); root.remove(); },
  };
}
