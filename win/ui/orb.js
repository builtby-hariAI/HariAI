// Built by Hari - MIT License
// Push-to-talk voice orb. ES module for the renderer.
// Host page loads first (classic scripts): ai/voice/src/orb-machine.js and ai/voice/src/mic-capture.js,
// and the preload ai/voice/src/preload-voice.js (window.hariVoice). Then:
//   const orb = mountOrb(el, { onTranscript: (text) => askHari(text).then((r) => orb.say(r)) });
// Nothing here starts by itself: the mic opens only after the user presses the orb.
import { t } from './t.js';
import { createMicGate } from './micgate.js';

const ICONS = {
  idle: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  listening: '<path d="M4 12v0M8 8v8M12 4v16M16 8v8M20 12v0"/>',
  thinking: '<circle cx="12" cy="12" r="8" stroke-dasharray="14 10"/>',
  speaking: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
};

let fallback = null;
async function loadFallback() {
  if (fallback) return fallback;
  try { fallback = await (await fetch(new URL('./orb.locale.json', import.meta.url))).json(); } catch { fallback = {}; }
  return fallback;
}
const tr = (key) => { const s = t(key); return s !== key ? s : (fallback && fallback[key]) || key; };

/** Soft sound cues (a short, quiet tone per state change). One mute switch: o.cues() false = silent. Never plays without a user action first. */
const CUES = { listen: [660, 880], done: [880, 660], error: [220, 180], speak: [520, 520] };
let actx = null;
function playCue(kind) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = actx.currentTime;
    CUES[kind].forEach((f, i) => {
      const osc = actx.createOscillator(); const g = actx.createGain();
      osc.type = 'sine'; osc.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.09); g.gain.exponentialRampToValueAtTime(0.05, t0 + i * 0.09 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.09 + 0.14);
      osc.connect(g).connect(actx.destination); osc.start(t0 + i * 0.09); osc.stop(t0 + i * 0.09 + 0.16);
    });
  } catch { /* no audio device: stay silent */ }
}

/**
 * @param {HTMLElement} root
 * @param {{api?:object, machine?:object, mic?:Function, onTranscript?:(text:string)=>void, holdKey?:string, cues?:()=>boolean, face?:boolean}} o
 * @returns {{say:(text:string)=>Promise<void>, state:()=>string, destroy:()=>void, machine:object}}
 */
export function mountOrb(root, o = {}) {
  const api = o.api || window.hariVoice;
  const createMachine = (o.machine || window.HariOrbMachine).createOrbMachine || o.machine;
  const createMic = o.mic || window.createMicCapture;
  loadFallback().then(() => render());

  root.classList.add('hari-orb');
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'hari-orb__btn';
  btn.setAttribute('aria-label', 'Voice'); btn.setAttribute('aria-describedby', 'hari-orb-hint');
  const ring = document.createElement('span'); ring.className = 'hari-orb__ring';
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true');
  // The kit's robot face (<hari-face face-style="minimal">) when it is loaded; the icon otherwise.
  const face = o.face !== false && window.customElements && customElements.get('hari-face') ? document.createElement('hari-face') : null;
  if (face) { root.classList.add('hari-orb--face'); face.setAttribute('face-style', 'minimal'); face.setAttribute('brain', 'local'); face.setAttribute('aria-hidden', 'true'); face.className = 'hari-orb__face'; }
  btn.append(ring, face || icon);
  const label = document.createElement('span'); label.className = 'hari-orb__label';
  const msg = document.createElement('span'); msg.className = 'hari-orb__msg'; msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite');
  const hint = document.createElement('span'); hint.id = 'hari-orb-hint'; hint.className = 'hari-orb__sr';
  root.append(btn, label, msg, hint);

  let audio = null, audioUrl = null, destroyed = false, message = '', prevState = 'idle', userActed = false;
  const mic = createMic((chunk) => api.pushAudio(chunk));
  const gate = createMicGate({ api, mic }); // a quick tap can release before start resolves: the gate closes everything again

  function render() {
    const s = machine.snapshot();
    const key = s.locked ? 'locked' : s.state;
    root.dataset.state = s.state; root.dataset.locked = String(s.locked);
    icon.innerHTML = ICONS[s.state] || ICONS.idle;
    if (face) face.setAttribute('state', s.locked ? 'sleep' : s.state);
    // Fixed name + aria-pressed; the state is spoken once through the status text (no double announcement).
    label.textContent = tr('orb.state.' + key);
    btn.setAttribute('aria-label', tr('orb.label'));
    btn.setAttribute('aria-pressed', String(s.state === 'listening'));
    // A locked orb stays focusable (aria-disabled, not disabled) and says why.
    btn.setAttribute('aria-disabled', String(s.locked));
    hint.textContent = s.locked ? tr('orb.state.locked') : tr('orb.hint');
    if (prevState !== s.state) {
      if (o.cues && o.cues() && userActed) {
        if (s.state === 'listening') playCue('listen'); else if (prevState === 'listening' && s.state === 'thinking') playCue('done');
        else if (s.state === 'speaking') playCue('speak');
      }
      prevState = s.state;
    }
    msg.textContent = message || (s.error ? tr('orb.error.' + s.error) : '');
  }
  const fail = (code) => { if (o.cues && o.cues() && userActed) playCue('error'); message = ''; machine.failed(tr('orb.error.' + code) !== 'orb.error.' + code ? code : 'ERROR'); };

  function stopAudio() {
    if (audio) { audio.pause(); audio = null; }
    if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
  }

  // Streamed reply: the engine sends one sentence of audio at a time (chunk), waits for 'played', and says 'done' when the reply is over.
  // Barge-in (stopspeech) clears the queue. The page never plays anything the engine did not send for a spoken question.
  const queue = []; let playing = false;
  function playNext() {
    if (destroyed || playing || !queue.length) return;
    playing = true;
    const url = URL.createObjectURL(new Blob([queue.shift()], { type: 'audio/wav' }));
    const a = new Audio(url); audio = a; audioUrl = url;
    const next = () => { if (audio === a) { stopAudio(); } else URL.revokeObjectURL(url); playing = false; api.speechPlayed && api.speechPlayed(); playNext(); };
    a.onended = next; a.onerror = next;
    a.play().catch(next);
  }
  function onChunk(wav) {
    if (destroyed) return;
    if (machine.state === 'thinking') machine.replyStarted();
    if (machine.state !== 'speaking') { api.speechPlayed && api.speechPlayed(); return; } // not a spoken turn here: skip it, do not stall the engine
    queue.push(wav); playNext();
  }
  function onSpeechStop() { queue.length = 0; playing = false; stopAudio(); }
  function onSpeechDone() { if (machine.state === 'speaking' || machine.state === 'thinking') machine.replyDone(); }

  async function begin() {
    message = '';
    try {
      await gate.start();
    } catch (e) {
      mic.stop(); api.cancel();
      fail(e.code === 'STT_NOT_INSTALLED' || e.code === 'GAME_MODE' ? e.code : (e.name === 'NotAllowedError' || e.name === 'NotFoundError' ? 'MIC' : e.code || 'ERROR'));
    }
  }
  async function finish() {
    try {
      const r = await gate.stop();
      if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code });
      if (machine.state !== 'thinking') return; // cancelled meanwhile
      machine.transcribed(r.value);
      if (!r.value) { message = tr('orb.heard.none'); render(); return; }
      if (o.onTranscript) o.onTranscript(r.value);
    } catch (e) { fail(e.code || 'ERROR'); }
  }

  const machine = createMachine({
    onChange: render,
    onEffect: ({ type }) => {
      if (type === 'start') begin();
      else if (type === 'stop') finish();
      else if (type === 'cancel') { gate.cancel(); }
      else if (type === 'stopSpeech') stopAudio();
      else if (type === 'finishReply') api.finishReply();
    },
  });

  /** Speak a reply. Ignored unless the user just spoke (the machine and the engine both enforce this). */
  async function say(text) {
    if (destroyed || !machine.replyStarted()) return;
    try {
      const r = await api.speak(text);
      if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code });
      if (machine.state !== 'speaking') return; // Esc or Game Mode during synthesis
      audioUrl = URL.createObjectURL(new Blob([r.value.wav], { type: 'audio/wav' }));
      audio = new Audio(audioUrl);
      audio.onended = () => { stopAudio(); machine.replyDone(); };
      audio.onerror = () => { stopAudio(); machine.replyDone(); };
      await audio.play();
    } catch (e) { stopAudio(); machine.replyDone(); }
  }

  // `holding` = the person has the face down right now (pointer or Space/Enter). If that is taken away without a release
  // (pointer cancelled or lost, focus moved, window blurred, screen hidden) the mic stops: it is only on while held.
  let holding = false;
  const onDown = (e) => { userActed = true; if (e.button === 0 || e.button === undefined) { try { btn.setPointerCapture(e.pointerId); } catch {} holding = true; machine.press(); } };
  const onUp = () => { holding = false; machine.release(); };
  const letGo = () => { if (holding) { holding = false; machine.escape(); } };
  const onKey = (e) => {
    if (e.key === 'Escape') { machine.escape(); return; }
    if ((e.key === ' ' || e.key === 'Enter') && e.target === btn && !e.repeat) { e.preventDefault(); userActed = true; holding = true; machine.press(); }
  };
  const onKeyUp = (e) => { if ((e.key === ' ' || e.key === 'Enter') && e.target === btn) { holding = false; machine.release(); } };
  btn.addEventListener('pointerdown', onDown);
  btn.addEventListener('pointerup', onUp);
  btn.addEventListener('pointercancel', () => { holding = false; machine.escape(); });
  btn.addEventListener('lostpointercapture', letGo);
  btn.addEventListener('blur', letGo);
  const onWinBlur = () => letGo();
  const onHidden = () => { if (document.hidden) letGo(); };
  window.addEventListener('blur', onWinBlur);
  document.addEventListener('visibilitychange', onHidden);
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp);

  const offs = [
    api.onSpeechChunk && api.onSpeechChunk(onChunk),
    api.onSpeechStop && api.onSpeechStop(onSpeechStop),
    api.onSpeechDone && api.onSpeechDone(onSpeechDone),
    api.onLevel && api.onLevel((l) => root.style.setProperty('--level', String(Math.max(0, Math.min(1, l))))),
    api.onGameMode && api.onGameMode((on) => { machine.setGameMode(on); if (on) { mic.stop(); onSpeechStop(); } }),
  ].filter(Boolean);

  render();
  return {
    machine, say, state: () => machine.state,
    /** Global push-to-talk hotkey: press once to start, press again to stop (the OS gives key presses, not releases). */
    toggle() { userActed = true; if (machine.state === 'listening') { machine.press(); machine.release(Date.now() + 1000); } else if (machine.state === 'idle') { machine.press(); machine.release(Date.now() + 0); } },
    /** Global hold-to-talk: the key or tray went down (mic opens; also stops speech = barge-in) / came up (mic closes, sends). */
    holdStart() { userActed = true; if (machine.state === 'idle' || machine.state === 'speaking') machine.press(); },
    holdEnd() { if (machine.state === 'listening') { machine.release(Date.now() + 1000); } },
    /** The same press and release as the face, for another on-screen control (the composer's "Hold to talk" button). */
    press() { userActed = true; machine.press(); },
    release() { machine.release(); },
    cancel() { machine.escape(); },
    focus() { btn.focus(); },
    destroy() {
      destroyed = true; mic.stop(); stopAudio(); offs.forEach((f) => f());
      window.removeEventListener('blur', onWinBlur); document.removeEventListener('visibilitychange', onHidden); document.removeEventListener('keydown', onKey); document.removeEventListener('keyup', onKeyUp);
      root.replaceChildren();
    },
  };
}
