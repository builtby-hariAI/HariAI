// Built by Hari - MIT License
// Orb state machine: idle -> listening -> thinking -> speaking -> idle. Pure logic, no DOM, no timers
// (time is passed in), so it is unit tested with node:test and loaded in the renderer as a classic script.
// Rules: hold to talk OR tap to start / tap to stop; Esc cancels; a spoken reply is only allowed after the
// user spoke (armed by a transcript); Game Mode locks the orb; nothing ever starts by itself.
(function (root) {
  const STATES = ['idle', 'listening', 'thinking', 'speaking'];

  /** @param {{holdMs?:number, onEffect?:(e:{type:string})=>void, onChange?:(s:object)=>void}} o */
  function createOrbMachine(o = {}) {
    const holdMs = o.holdMs ?? 350;
    let state = 'idle', mode = null /* 'hold' | 'tap' */, downAt = 0, pressed = false;
    let armed = false, locked = false, error = null;
    const fx = (type) => o.onEffect && o.onEffect({ type });
    const snap = () => ({ state, mode, armed, locked, error });
    const note = () => o.onChange && o.onChange(snap());
    const set = (s) => { state = s; note(); };

    return {
      get state() { return state; },
      get locked() { return locked; },
      get armed() { return armed; },
      snapshot: snap,
      /** Pointer / key down. */
      press(now = Date.now()) {
        if (pressed || locked) return;
        pressed = true; error = null;
        if (state === 'listening' && mode === 'tap') { mode = null; fx('stop'); set('thinking'); return; } // second tap
        if (state === 'thinking') return;
        if (state === 'speaking') { fx('stopSpeech'); armed = false; } // barge in
        downAt = now; mode = 'hold'; fx('start'); set('listening');
      },
      /** Pointer / key up. A quick release turns into tap-to-talk; a long hold stops on release. */
      release(now = Date.now()) {
        if (!pressed) return;
        pressed = false;
        if (state !== 'listening' || mode !== 'hold') return;
        if (now - downAt < holdMs) { mode = 'tap'; note(); return; }
        mode = null; fx('stop'); set('thinking');
      },
      escape() {
        pressed = false;
        if (state === 'listening') { mode = null; fx('cancel'); set('idle'); }
        else if (state === 'thinking') { fx('cancel'); armed = false; set('idle'); }
        else if (state === 'speaking') { fx('stopSpeech'); armed = false; set('idle'); }
      },
      /** Whisper finished. Empty text = nothing heard. Arms exactly one spoken reply. */
      transcribed(text) {
        if (state !== 'thinking') return;
        if (text && String(text).trim()) { armed = true; note(); } else set('idle');
      },
      /** The assistant has a reply to say. Returns false (and does nothing) when the user did not speak first. */
      replyStarted() {
        if (!armed || state === 'listening' || locked) return false;
        set('speaking'); return true;
      },
      /** Reply finished playing or failed; drops back to idle and disarms. */
      replyDone() {
        const was = state;
        armed = false; mode = null;
        if (was === 'speaking' || was === 'thinking') { fx('finishReply'); set('idle'); } else note();
      },
      failed(code) { pressed = false; mode = null; armed = false; error = code || 'ERROR'; set('idle'); },
      /** Game Mode on: cancel everything, refuse input. Off: unlocks, still idle. */
      setGameMode(on) {
        on = !!on;
        if (on === locked) return;
        locked = on;
        if (on) { pressed = false; mode = null; armed = false; fx('cancel'); fx('stopSpeech'); set('idle'); } else note();
      },
    };
  }

  const api = { createOrbMachine, STATES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HariOrbMachine = api;
})(typeof window !== 'undefined' ? window : globalThis);
