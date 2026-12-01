// Built by Hari - MIT License
// The one confirm dialog (replaces window.confirm): a card with the popover shadow, a title, one line, a ghost and a primary button.
// confirmDialog({title, body, yes, no, danger}) -> Promise<boolean>. Esc or the ghost button = false. Focus goes to the ghost button
// (the safe answer) and returns to where it was.
import { h } from './core.js';

export function confirmDialog({ title, body = '', yes, no, root = document.body }) {
  return new Promise((resolve) => {
    const before = document.activeElement;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); wrap.remove(); if (before && before.focus) before.focus(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
    const cancel = h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => done(false) }, no);
    const ok = h('button', { class: 'hu-btn', type: 'button', onclick: () => done(true) }, yes);
    const card = h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'dlg-t', 'aria-describedby': body ? 'dlg-b' : false },
      h('h2', { id: 'dlg-t' }, title), body ? h('p', { id: 'dlg-b' }, body) : null, h('div', { class: 'hu-actions' }, cancel, ok));
    const wrap = h('div', { class: 'dialog-wrap' }, card);
    document.addEventListener('keydown', onKey, true);
    root.append(wrap);
    cancel.focus();
  });
}
