// Built by Hari - MIT License
// The chat page: a home with the face, a greeting and suggestion chips; then streaming answers; one composer bar (hold to talk, input, Send).
// The brain picker and Wake / Sleep live in one chip in the top bar. Nothing here starts the AI by itself:
// the AI process starts only when you send a message or press Wake, and the mic is only on while you hold the button or the key.
import { t } from './t.js';
import { h, liveRegion, say, choice } from './core.js';
import { icon } from './icons.js';
import { mountOrb } from './orb.js';
import { SUGGESTIONS, greeting, hotkeyKeys, needsBrain, chipView } from './homestate.js';

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
const REPLIES = ['chat.reply.more', 'chat.reply.short', 'chat.reply.thanks'];
const CHIP_STATE = { awake: 'chat.chip.awake', starting: 'chat.chip.starting', off: 'chat.chip.off', online: 'chat.chip.online' };

/** mount(el, {api, onSetup, prefill, chipSlot}) -> {destroy, prefill(text)}. onSetup() opens the model wizard; prefill = a question to put in the box
 *  (PC Manager's "Ask HariAI"); chipSlot = the top-bar element the brain chip goes into. */
export function mount(el, { api, onSetup, prefill: firstPrefill, chipSlot }) {
  const root = h('div', { class: 'ch-root' });
  el.append(root);
  const live = liveRegion();
  const offs = [];
  const S = { busy: false, id: null, power: 'off', models: null, st: null, bubble: null, text: '', stick: true, spoken: false, cues: true, userName: '', voiceOn: false, hotkey: '', started: false };
  let orb = null;

  // ---- top-bar chip: brain + power in one place
  const chipText = h('span');
  const chipDot = h('i', { class: 'dot' });
  const chip = h('button', { class: 'chip', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false', onclick: () => toggleMenu() }, chipDot, chipText, icon('down'));
  const menu = h('div', { class: 'brain-menu', hidden: true, role: 'group', 'aria-label': t('chat.menu.title') });
  if (chipSlot) chipSlot.append(chip, menu);

  // ---- face + the strip shown once a chat has started
  const orbEl = h('div', { class: 'ch-orb' });   // one face; it moves between the home and the strip
  const newBtn = h('button', { class: 'hu-btn hu-ghost sm', type: 'button', onclick: () => newChat() }, icon('plus'), t('chat.new'));
  // "Continue from <device>": shown only when handoff is on and another paired device wrote the latest message. Text only, never speaks.
  const contBtn = h('button', { class: 'hu-btn hu-ghost sm', type: 'button', hidden: true, onclick: () => continueFrom() });
  const who = h('b', {}, 'HariAI');   // the assistant's name (Settings > Assistant)
  const strip = h('div', { class: 'ch-strip' }, h('div', { class: 'ch-orb-sm' }), h('div', { class: 'grow' }, who, h('p', { class: 'hint' }, t('chat.who.ready'))), contBtn, newBtn);
  const orbSmall = strip.querySelector('.ch-orb-sm');

  // ---- home: greeting, suggestion chips, hold-to-talk hint
  const hello = h('h1', { class: 'hello' });
  const lead = h('p', { class: 'sub ch-lead' }, t('chat.home.lead'));
  const setup = h('div', { class: 'callout warn', role: 'status', hidden: true }, icon('info'),
    h('div', { class: 'grow' }, h('b', {}, t('chat.setup.title')), h('p', { class: 'hint' }, t('chat.setup.body'))),
    h('button', { class: 'hu-btn', type: 'button', onclick: () => onSetup && onSetup() }, t('chat.setup.go')));
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': t('chat.suggest.label') },
    SUGGESTIONS.map((s) => h('button', { class: 'chip', type: 'button', onclick: () => sendText(t(s.text), { spoken: false }) }, icon(s.icon), t(s.text))));
  const keyHint = h('p', { class: 'hint ch-keyhint' });
  const home = h('section', { class: 'ch-home' }, orbEl, h('div', {}, hello, lead), setup, chips, keyHint);

  // ---- log + composer
  const log = h('div', { class: 'ch-log', role: 'log', 'aria-label': t('chat.log'), tabindex: '0' });
  log.addEventListener('scroll', () => { S.stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60; });
  const input = h('textarea', { id: 'ch-input', rows: '1', placeholder: t('chat.placeholder'), 'aria-label': t('chat.placeholder'), maxlength: '8000' });
  const sendBtn = h('button', { class: 'btn', type: 'button', onclick: () => (S.busy ? stop() : send()) });
  const ptt = h('button', { class: 'ptt', type: 'button', hidden: true, 'aria-label': t('chat.ptt.aria') }, icon('mic'), t('chat.ptt'));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!S.busy) send(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; });
  const composer = h('div', { class: 'composer' }, ptt, input, sendBtn);
  const hint = h('p', { class: 'foot' }, t('chat.foot'));
  root.append(home, strip, log, composer, hint, live);

  // Hold to talk: the same press and release as the face. Nothing else ever opens the mic.
  let held = false;
  const down = (e) => { if (e.button !== undefined && e.button !== 0) return; if (!orb) return; e.preventDefault(); held = true; try { ptt.setPointerCapture(e.pointerId); } catch { /* no capture */ } orb.press(); ptt.classList.add('on'); };
  const up = () => { if (!held) return; held = false; ptt.classList.remove('on'); if (orb) orb.release(); };
  ptt.addEventListener('pointerdown', down);
  ptt.addEventListener('pointerup', up);
  ptt.addEventListener('pointercancel', () => { if (held) { held = false; ptt.classList.remove('on'); if (orb) orb.cancel(); } });
  ptt.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); down({ button: 0, preventDefault() {} }); } });
  ptt.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') up(); });
  // The mic is on only while the person holds it: losing the button, the window or the screen lets go and stops the mic.
  const letGo = () => { if (held) { held = false; ptt.classList.remove('on'); if (orb) orb.cancel(); } };
  ptt.addEventListener('blur', letGo);
  ptt.addEventListener('lostpointercapture', letGo);
  window.addEventListener('blur', letGo);
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });

  const scroll = () => { if (S.stick) log.scrollTop = log.scrollHeight; };
  const clearReplies = () => { for (const n of log.querySelectorAll('.ch-replies')) n.remove(); };
  const add = (cls, ...kids) => { const n = h('div', { class: 'msg ' + cls }, ...kids); log.append(n); scroll(); return n; };
  const userMsg = (text) => add('user', h('div', { class: 'ch-text' }, text));
  const botMsg = (text) => { const body = h('div', { class: 'ch-text' }, text || ''); add('bot', body); return body; };
  const toolLine = (ic, text, cls = '') => h('div', { class: 'tool ' + cls }, icon(ic), h('span', {}, text));

  // ---- home / chat switch
  function drawHello() {
    const g = greeting({ name: S.userName, hour: new Date().getHours() });
    hello.textContent = g.name ? t('chat.hello.named', { greeting: t(g.key), name: g.name }) : t(g.key);
  }
  function drawKeyHint() {
    keyHint.textContent = '';
    const keys = S.voiceOn ? hotkeyKeys(S.hotkey) : [];
    if (!keys.length) { keyHint.textContent = t('chat.hint.nokeys'); return; }
    const [pre, post] = t('chat.hint.keys').split('{keys}');
    keyHint.append(pre);
    keys.forEach((k, i) => keyHint.append(h('kbd', {}, k), i < keys.length - 1 ? ' ' : ''));
    keyHint.append(post || '');
  }
  function showHome() {
    S.started = false;
    root.classList.remove('ch-started');
    log.textContent = '';
    home.prepend(orbEl);
    drawHello(); drawKeyHint(); drawSetup();
  }
  function showChat() {
    if (S.started) return;
    S.started = true;
    root.classList.add('ch-started');
    orbSmall.append(orbEl);
  }
  function drawSetup() { setup.hidden = !needsBrain(S.models); }

  // ---- state
  function drawChip() {
    const v = chipView(S.models, S.power);
    chipDot.className = 'dot ' + (v.dot === 'off' ? '' : v.dot);
    const where = t(v.where === 'cloud' ? 'chat.chip.cloud' : 'chat.chip.local'); const state = t(CHIP_STATE[v.state]);
    chipText.textContent = `${where} · ${state}`;
    chip.setAttribute('aria-label', t('chat.chip.aria', { where, state }));
    drawSetup();
    const gm = S.st && S.st.gameMode && S.st.gameMode.active;
    hint.textContent = gm ? t('chat.gamemode') : t('chat.foot');
    hint.classList.toggle('hu-bad', !!gm);
  }
  function drawBusy() {
    sendBtn.replaceChildren(...(S.busy ? [t('chat.stop')] : [icon('send'), t('chat.send')]));
    sendBtn.classList.toggle('btn2', S.busy); sendBtn.classList.toggle('btn', !S.busy);
    root.classList.toggle('ch-busy', S.busy);
    log.setAttribute('aria-busy', String(S.busy));
  }
  function drawMenu() {
    menu.textContent = '';
    const m = S.models || { local: [], current: '', brain: 'local', claude: null };
    const options = m.local.map((x) => ({ value: 'local:' + x.id, label: x.name + (x.installed === false ? ' ' + t('chat.model.missing') : ''), hint: t('chat.model.local') }));
    if (m.claude) options.push({ value: 'claude', label: t('chat.model.claude'), hint: t('chat.model.cloud') });
    const value = m.brain === 'claude' ? 'claude' : 'local:' + m.current;
    menu.append(h('b', {}, t('chat.menu.title')));
    if (options.length) menu.append(choice('ch-brain', t('chat.model'), options, value, (v) => pickBrain(v)));
    else menu.append(h('p', { class: 'hint' }, t('chat.model.none')));
    const v = chipView(S.models, S.power);
    if (v.canSleep) {
      const power = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => togglePower() }, t(S.power === 'off' ? 'chat.wake' : 'chat.sleep'));
      power.disabled = S.power === 'starting' || (S.power === 'off' && !m.current);
      menu.append(h('div', { class: 'hu-actions' }, power));
    }
  }
  function toggleMenu(force) {
    const open = force === undefined ? menu.hidden : force;
    if (open) drawMenu();
    menu.hidden = !open; chip.setAttribute('aria-expanded', String(open));
  }
  const outside = (e) => { if (!menu.hidden && !menu.contains(e.target) && !chip.contains(e.target)) toggleMenu(false); };
  const esc = (e) => { if (e.key === 'Escape' && !menu.hidden) { toggleMenu(false); chip.focus(); } };
  document.addEventListener('pointerdown', outside); document.addEventListener('keydown', esc);

  async function loadModels() {
    try { S.models = await api.ai.models(); } catch { S.models = { local: [], current: '', brain: 'local', claude: null }; }
    drawChip();
    if (!menu.hidden) drawMenu();
  }
  async function pickBrain(v) {
    await api.settings.set(v === 'claude' ? { brain: 'claude' } : { brain: 'local', aiModelId: v.slice(6) });
    say(live, t('chat.model.changed'));
    await loadModels();
    if (!S.started) drawSetup();
  }

  async function togglePower() {
    try { await (S.power === 'off' ? api.power.wake() : api.power.sleep()); } catch (e) { showChat(); add('ch-note', h('div', { class: 'callout' }, icon('info'), h('span', {}, e.message))); }
    S.st = await api.power.state(); S.power = S.st.power; drawChip(); if (!menu.hidden) drawMenu();
  }

  // ---- chat
  function newChat() { if (S.busy) return; api.chat.clear(); showHome(); input.focus(); }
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
    showChat(); log.textContent = '';
    for (const m of th.msgs) (m.role === 'user' ? userMsg : botMsg)(m.text);
    S.stick = true; log.scrollTop = log.scrollHeight; S.cont = null; contBtn.hidden = true; input.focus();
  }
  function finish() { S.busy = false; S.id = null; S.bubble = null; drawBusy(); input.focus(); }

  const send = () => sendText(input.value.trim(), { spoken: false });
  /** One turn. spoken = it came from the orb: the answer is short and is read aloud when it finishes. */
  async function sendText(text, { spoken = false } = {}) {
    if (!text || S.busy) { if (spoken && orb) orb.machine.replyDone(); return; }
    showChat(); clearReplies();
    input.value = ''; input.style.height = 'auto';
    userMsg(text);
    S.spoken = spoken; S.streamed = false;
    S.busy = true; S.id = uid(); S.text = ''; S.stick = true;
    S.bubble = botMsg('');
    S.bubble.parentNode.classList.add('ch-wait');
    S.bubble.textContent = t('chat.thinking');
    drawBusy();
    try { await api.chat.send({ id: S.id, text, spoken }); } catch (e) { onEvent({ id: S.id, ev: { type: 'error', message: e.message } }); }
  }
  const replyChips = () => {
    const row = h('div', { class: 'chips ch-replies', role: 'group', 'aria-label': t('chat.reply.label') }, REPLIES.map((k) => h('button', { class: 'chip', type: 'button', onclick: () => sendText(t(k), { spoken: false }) }, t(k))));
    log.append(row); scroll();
  };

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
      const line = toolLine('bolt', t('chat.tool.run', { name: ev.name }));
      line.dataset.id = ev.id;
      wrap.insertBefore(line, S.bubble); scroll();
    } else if (ev.type === 'tool_end') {
      const c = wrap.querySelector(`.tool[data-id="${ev.id}"]`);
      if (c) { c.replaceChildren(icon(ev.ok ? 'check' : 'info'), h('span', {}, t(ev.ok ? 'chat.tool.ok' : 'chat.tool.fail', { name: ev.name }))); c.classList.add(ev.ok ? 'hu-ok' : 'hu-bad'); }
    } else if (ev.type === 'error') {
      wrap.classList.remove('ch-wait');
      if (!S.text) S.bubble.parentNode.remove(); else S.bubble.parentNode.classList.add('ch-cut');
      const box = h('div', { class: 'callout warn' }, icon('info'), h('div', { class: 'grow' }, h('p', {}, ev.message || t('chat.error'))));
      if (['no_runtime', 'no_model', 'model_missing', 'model_too_big'].includes(ev.code)) box.append(h('button', { class: 'hu-btn', type: 'button', onclick: () => onSetup && onSetup() }, t('chat.setup.go')));
      add('ch-note', box); say(live, ev.message || t('chat.error'));
      if (S.spoken && orb) orb.machine.replyDone();
      finish(); refreshState();
    } else if (ev.type === 'done') {
      wrap.classList.remove('ch-wait');
      if (!S.text) { S.bubble.textContent = ev.text || ''; }
      say(live, t('chat.done'));
      const reply = S.text || ev.text || '';
      if (S.spoken && orb && !S.streamed) orb.say(reply);
      finish(); replyChips(); refreshState();
    }
  }
  async function refreshState() { try { S.st = await api.power.state(); S.power = S.st.power; } catch { /* keep */ } drawChip(); loadModels(); }

  // ---- voice orb (push to talk). Needs the preload bridge and the two classic scripts from app.html; skipped without them.
  async function startOrb() {
    if (!window.hariVoice || !window.HariOrbMachine || !window.createMicCapture) return;
    try { await import('../vendor/hari-app-kit/face/face.js'); } catch { /* icon fallback */ }
    const workletUrl = new URL('/voice/pcm-worklet.js', location.href).href;
    orb = mountOrb(orbEl, { api: window.hariVoice, cues: () => S.cues, mic: (cb) => window.createMicCapture(cb, { workletUrl }),
      onTranscript: (text) => sendText(text, { spoken: true }) });
    ptt.hidden = false;
    offs.push(api.events && api.events.onHotkey && api.events.onHotkey(() => orb && orb.toggle()));
    // Hold to talk (hotkey or tray): down opens the mic, up closes it and sends. Nothing else ever opens it.
    offs.push(api.events && api.events.onHotkeyDown && api.events.onHotkeyDown(() => orb && orb.holdStart()));
    offs.push(api.events && api.events.onHotkeyUp && api.events.onHotkeyUp(() => orb && orb.holdEnd()));
  }

  // ---- start
  const applySettings = (s) => {
    who.textContent = s.assistantName || 'HariAI'; S.cues = s.soundCues !== false; S.userName = s.name || ''; S.voiceOn = !!s.voice; S.hotkey = s.hotkey || '';
    if (!S.started) { drawHello(); drawKeyHint(); }
  };
  (async () => {
    try { applySettings(await api.settings.get()); } catch { /* defaults */ }
    drawHello(); drawKeyHint(); drawBusy();
    offs.push(api.settings.onChange && api.settings.onChange((s) => { applySettings(s); loadModels(); }));
    startOrb();
    offs.push(api.chat.onEvent(onEvent));
    offs.push(api.power.onState((p) => { S.power = p; drawChip(); if (!menu.hidden) drawMenu(); loadModels(); }));
    S.st = await api.power.state(); S.power = S.st.power;
    await loadModels();
    const past = await api.chat.history();
    if (past.length) { showChat(); log.textContent = ''; for (const m of past) (m.role === 'user' ? userMsg : botMsg)(m.content); S.stick = true; log.scrollTop = log.scrollHeight; } else showHome();
    refreshContinue();
    if (api.handoff && api.handoff.onChange) offs.push(api.handoff.onChange(refreshContinue));
    if (firstPrefill) { input.value = firstPrefill; input.dispatchEvent(new Event('input')); }
    input.focus();
  })();

  return {
    prefill(text) { input.value = String(text || ''); input.dispatchEvent(new Event('input')); input.focus(); },
    destroy() {
      offs.forEach((f) => f && f()); if (orb) orb.destroy(); if (S.id) api.chat.cancel(S.id);
      document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', esc);
      chip.remove(); menu.remove(); root.remove();
    },
  };
}
