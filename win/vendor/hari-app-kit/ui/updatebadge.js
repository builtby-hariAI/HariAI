// Built by Hari - MIT License
// Update badge for the shell's header/footer: "Update ready", or "paused" while Game Mode is on.
// Click opens Settings > Updates via onClick.
import { t } from './t.js';
import { h } from './core.js';
import { badgeView } from './state.js';

/** mount(el, {api, onClick}) -> {destroy} */
export function mount(el, { api, onClick }) {
  const b = h('button', { class: 'hu-badge', type: 'button', hidden: true, onclick: () => onClick && onClick() });
  el.append(b);
  const draw = (u) => {
    const v = badgeView(u);
    b.hidden = v.hidden;
    b.classList.toggle('hu-paused', v.paused);
    if (v.kind === 'ready') {
      b.textContent = t('updates.ready') + (u.version ? ' ' + u.version : '') + (v.paused ? ' (' + t('updates.badge.paused') + ')' : '');
      b.title = t('updates.ready.body', { version: u.version || '' });
    } else if (v.kind === 'paused') {
      b.textContent = t('updates.badge.paused');
      b.title = t('updates.paused');
    }
  };
  const off = api.updates.onChange(draw);
  api.updates.getState().then(draw);
  return { destroy() { off(); b.remove(); } };
}
