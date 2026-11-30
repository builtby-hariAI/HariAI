// Built by Hari - MIT License
// Phone page push-to-talk control + screen-reader announcer. Plain script (no build step); also loadable in Node for tests.
//  - Pointer: hold the mic, release to send.
//  - Keyboard: hold Space or Enter on the focused mic button, release to send.
//  - Screen reader / switch access: they send a plain "click" (no key or pointer events). That toggles: once to start, again to stop.
//  - aria-pressed reflects "listening"; the button name stays fixed ("Talk to HariAI") so nothing is announced twice.
//  - The announcer says each finished reply exactly once (never the streamed pieces, never twice for the same reply).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HariPtt = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const isTalkKey = (e) => e.key === ' ' || e.key === 'Spacebar' || e.key === 'Enter';

  /**
   * @param {{button: EventTarget & {setAttribute:Function}, start: ()=>void, stop: ()=>void, isLive: ()=>boolean, announce?: (text:string)=>void, labels?: {listening?:string}}} o
   * @returns {{destroy:()=>void}}
   */
  function createPtt({ button, start, stop, isLive, announce = () => {}, labels = {} }) {
    let held = null;            // 'key' | 'pointer' while a hold is in progress
    let swallowClick = false;   // the click that follows a pointer or key gesture we already handled
    const sync = () => button.setAttribute('aria-pressed', String(!!isLive()));
    const begin = (how) => { if (isLive()) return; held = how; start(); sync(); announce(labels.listening || 'Listening'); };
    const end = () => { held = null; if (isLive()) stop(); sync(); };

    const on = {
      keydown(e) {
        if (!isTalkKey(e)) return;
        e.preventDefault();                       // no scrolling, no synthetic click
        if (e.repeat) return;
        if (!held) { swallowClick = true; begin('key'); }
      },
      keyup(e) {
        if (!isTalkKey(e)) return;
        e.preventDefault();
        if (held === 'key') end();
      },
      pointerdown(e) { if (e.preventDefault) e.preventDefault(); swallowClick = true; if (!held) begin('pointer'); },
      pointerup() { if (held === 'pointer') end(); },
      pointercancel() { if (held === 'pointer') end(); },
      pointerleave() { if (held === 'pointer') end(); },
      click(e) {
        if (swallowClick) { swallowClick = false; return; }   // pointer or key already handled this gesture
        if (e.preventDefault) e.preventDefault();
        if (isLive()) end(); else begin('toggle');            // assistive tech: tap to start, tap to stop
      },
      blur() { if (held === 'key') end(); },                  // focus moved away mid-hold: stop, never leave the mic open
    };
    for (const [ev, fn] of Object.entries(on)) button.addEventListener(ev, fn);
    button.setAttribute('aria-pressed', 'false');
    return { destroy() { for (const [ev, fn] of Object.entries(on)) button.removeEventListener(ev, fn); } };
  }

  /** Live-region announcer: `say` for short status words, `reply(id, text)` once per finished reply. */
  function createAnnouncer(el, { defer = (fn) => setTimeout(fn, 30) } = {}) {
    const done = new Set();
    const put = (text) => { el.textContent = ''; defer(() => { el.textContent = text; }); };   // clear first so the same text is re-read
    return {
      say: put,
      reply(id, text) {
        if (!text || done.has(id)) return false;
        done.add(id); if (done.size > 50) done.delete(done.values().next().value);
        put(text);
        return true;
      },
    };
  }
  return { createPtt, createAnnouncer };
}));
