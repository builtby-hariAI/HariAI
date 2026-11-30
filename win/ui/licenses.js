// Built by Hari - MIT License
// Settings > About > Licenses: shows legal/THIRD-PARTY-NOTICES.txt (made at build time). The kit's About tab has no extension hook,
// so this watches the settings view and adds one card under About when that tab is open.
import { t } from './t.js';
import { h } from './core.js';

export function mountLicenses(pane, { api }) {
  if (pane.querySelector('[data-licenses]')) return;
  const body = h('pre', { class: 'lic-text', tabindex: '0', role: 'region', 'aria-label': t('licenses.label'), hidden: true });
  const btn = h('button', { class: 'hu-btn hu-ghost', type: 'button', 'aria-expanded': 'false' }, t('licenses.show'));
  let loaded = false;
  btn.addEventListener('click', async () => {
    const open = body.hidden; body.hidden = !open;
    btn.setAttribute('aria-expanded', String(open)); btn.textContent = t(open ? 'licenses.hide' : 'licenses.show');
    if (open && !loaded) {
      body.textContent = t('licenses.loading');
      let txt = ''; try { txt = await api.app.licenses(); } catch { /* none */ }
      body.textContent = txt || t('licenses.empty'); loaded = !!txt;
    }
  });
  pane.append(h('div', { class: 'lic-card', 'data-licenses': '' }, h('h2', { class: 'hu-label' }, t('licenses.title')), h('p', { class: 'hu-hint' }, t('licenses.intro')), btn, body));
}

/** Watch the settings view; when the About tab is selected, add the Licenses card once. Returns a stop function. */
export function watchAbout(root, { api }) {
  const check = () => {
    const tab = root.querySelector('#tab-about');
    const pane = root.querySelector('.hu-pane');
    if (tab && pane && tab.getAttribute('aria-selected') === 'true') mountLicenses(pane, { api });
  };
  const mo = new MutationObserver(check);
  mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
  check();
  return () => mo.disconnect();
}
