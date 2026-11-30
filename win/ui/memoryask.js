// Built by Hari - MIT License
// "Save this to memory?" prompt. Hari's rule: the assistant ASKS before saving each fact. No answer = not saved.
import { t } from './t.js';
import { h } from './core.js';

/** mount(api) -> cleanup. Shows one prompt at a time (queued) and returns focus to where it was. */
export function mountMemoryAsk(api) {
  const queue = [];
  let box = null;
  let prevFocus = null;

  function next() {
    if (box || !queue.length) return;
    const { id, fact } = queue.shift();
    prevFocus = document.activeElement;
    const answer = async (yes) => {
      box.remove(); box = null;
      try { await api.memory.answer(id, yes); } catch { /* the app side times out to "no" */ }
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      next();
    };
    const yesBtn = h('button', { class: 'hu-btn', type: 'button', onclick: () => answer(true) }, t('memory.ask.yes'));
    box = h('div', { class: 'ma-box hu-card', role: 'alertdialog', 'aria-labelledby': 'ma-t', 'aria-describedby': 'ma-f' },
      h('strong', { id: 'ma-t' }, t('memory.ask.title')), h('p', { id: 'ma-f', class: 'ma-fact' }, fact),
      h('div', { class: 'hu-actions' }, yesBtn, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => answer('later') }, t('memory.ask.later')), h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => answer(false) }, t('memory.ask.no'))));
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer(false); });
    document.body.append(box);
    yesBtn.focus();
  }
  const off = api.memory.onAsk((m) => { queue.push(m); next(); });
  return () => { off(); if (box) box.remove(); };
}
