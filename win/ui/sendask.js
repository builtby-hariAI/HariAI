// Built by Hari - MIT License
// "Send to another device?" confirm card. HariAI never sends a file until the person presses Send. Closing it, Escape or no answer = no.
import { t } from './t.js';
import { h } from './core.js';

/** "1.2 MB" style size. */
export function sizeText(n) {
  const u = ['B', 'KB', 'MB', 'GB']; let v = Number(n) || 0; let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${i ? v.toFixed(v < 10 ? 1 : 0) : v} ${u[i]}`;
}

/** mount(api) -> cleanup. One card at a time; later requests wait in line. Focus starts on "Don't send" (the safe choice). */
export function mountSendAsk(api) {
  const queue = []; let box = null; let prevFocus = null;
  function next() {
    if (box || !queue.length) return;
    const { id, device, files } = queue.shift();
    prevFocus = document.activeElement;
    const answer = async (yes) => {
      box.remove(); box = null;
      try { await api.send.answer(id, yes === true); } catch { /* the app side times out to "no" */ }
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      next();
    };
    const no = h('button', { class: 'hu-btn', type: 'button', onclick: () => answer(false) }, t('send.ask.no'));
    const list = h('ul', { class: 'sa-files' }); for (const f of files) list.append(h('li', {}, t('send.ask.file', { name: f.name, size: sizeText(f.size) })));
    box = h('div', { class: 'ma-box hu-card sa-box', role: 'alertdialog', 'aria-labelledby': 'sa-t', 'aria-describedby': 'sa-d' },
      h('strong', { id: 'sa-t' }, t('send.ask.title')), h('p', { id: 'sa-d', class: 'ma-fact' }, t('send.ask.to', { device })), list, h('p', { class: 'hu-hint' }, t('send.ask.note')),
      h('div', { class: 'hu-actions' }, no, h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => answer(true) }, t('send.ask.yes'))));
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer(false); });
    document.body.append(box);
    no.focus();
  }
  const off = api.send.onAsk((m) => { queue.push(m); next(); });
  return () => { off(); if (box) box.remove(); };
}
