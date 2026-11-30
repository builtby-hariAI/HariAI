// Built by Hari - MIT License
// Push-to-talk voice orb. ES module for the renderer.
// Host page loads first (classic scripts): ai/voice/src/orb-machine.js and ai/voice/src/mic-capture.js,
// and the preload ai/voice/src/preload-voice.js (window.hariVoice). Then:
//   const orb = mountOrb(el, { onTranscript: (text) => askHari(text).then((r) => orb.say(r)) });
// Nothing here starts by itself: the mic opens only after the user presses the orb.
import { t } from './t.js';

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

/**
 * @param {HTMLElement} root
 * @param {{api?:object, machine?:object, mic?:Function, onTranscript?:(text:string)=>void, holdKey?:string}} o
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
  btn.append(ring, icon);
  const label = document.createElement('span'); label.className = 'hari-orb__label';
  const msg = document.createElement('span'); msg.className = 'hari-orb__msg'; msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite');
  const hint = document.createElement('span'); hint.id = 'hari-orb-hint'; hint.className = 'hari-orb__sr';
  root.append(btn, label, msg, hint);

  let audio = null, audioUrl = null, destroyed = false, message = '';
  const mic = createMic((chunk) => api.pushAudio(chunk));

  function render() {
    const s = machine.snapshot();
    const key = s.locked ? 'locked' : s.state;
    root.dataset.state = s.state; root.dataset.locked = String(s.locked);
    icon.innerHTML = ICONS[s.state] || ICONS.idle;
    label.textContent = tr('orb.state.' + key);
    btn.setAttribute('aria-label', tr('orb.label') + ': ' + tr('orb.state.' + key));
    btn.setAttribute('aria-pressed', String(s.state === 'listening'));
    btn.disabled = s.locked;
    hint.textContent = tr('orb.hint');
    msg.textContent = message || (s.error ? tr('orb.error.' + s.error) : '');
  }
  const fail = (code) => { message = ''; machine.failed(tr('orb.error.' + code) !== 'orb.error.' + code ? code : 'ERROR'); };

  function stopAudio() {
    if (audio) { audio.pause(); audio = null; }
    if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
  }

  async function begin() {
    message = '';
    try {
      const r = await api.start();
      if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code });
      await mic.start();
    } catch (e) {
      mic.stop(); api.cancel();
      fail(e.code === 'STT_NOT_INSTALLED' || e.code === 'GAME_MODE' ? e.code : (e.name === 'NotAllowedError' || e.name === 'NotFoundError' ? 'MIC' : e.code || 'ERROR'));
    }
  }
  async function finish() {
    mic.stop();
    try {
      const r = await api.stop();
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
      else if (type === 'cancel') { mic.stop(); api.cancel(); }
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

  const onDown = (e) => { if (e.button === 0 || e.button === undefined) { try { btn.setPointerCapture(e.pointerId); } catch {} machine.press(); } };
  const onUp = () => machine.release();
  const onKey = (e) => {
    if (e.key === 'Escape') { machine.escape(); return; }
    if ((e.key === ' ' || e.key === 'Enter') && e.target === btn && !e.repeat) { e.preventDefault(); machine.press(); }
  };
  const onKeyUp = (e) => { if ((e.key === ' ' || e.key === 'Enter') && e.target === btn) machine.release(); };
  btn.addEventListener('pointerdown', onDown);
  btn.addEventListener('pointerup', onUp);
  btn.addEventListener('pointercancel', () => machine.escape());
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp);

  const offs = [
    api.onLevel && api.onLevel((l) => root.style.setProperty('--level', String(Math.max(0, Math.min(1, l))))),
    api.onGameMode && api.onGameMode((on) => { machine.setGameMode(on); if (on) { mic.stop(); stopAudio(); } }),
  ].filter(Boolean);

  render();
  return {
    machine, say, state: () => machine.state,
    destroy() {
      destroyed = true; mic.stop(); stopAudio(); offs.forEach((f) => f());
      document.removeEventListener('keydown', onKey); document.removeEventListener('keyup', onKeyUp);
      root.replaceChildren();
    },
  };
}
