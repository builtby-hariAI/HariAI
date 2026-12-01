// Built by Hari - MIT License
// Small DOM helpers and shared components (no framework).
import { t } from './t.js';

/** h('div', {class:'x', onclick: fn, 'aria-label': 'y'}, child, 'text') */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

let uid = 0;
export const nextId = (p = 'hu') => `${p}-${++uid}`;

/** Apply 'light' | 'dark' | 'system'. System removes the override so the theme follows the OS. */
export function applyTheme(theme, root = document.documentElement) {
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
}

export function fmtBytes(n) {
  if (!(n >= 0)) return '?';
  if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
  return Math.round(n / 1e6) + ' MB';
}

/** Live region helper: say(region, 'Saved'). */
export function liveRegion() {
  return h('div', { class: 'hu-live', role: 'status', 'aria-live': 'polite' });
}
export function say(region, msg) {
  region.textContent = '';
  setTimeout(() => { region.textContent = msg; }, 30);
}

/** Switch (button role=switch). onChange(bool). Returned row has setChecked(bool). */
export function toggle(label, checked, onChange, hint) {
  const id = nextId('sw');
  const btn = h('button', { class: 'hu-switch', role: 'switch', 'aria-checked': String(!!checked), 'aria-labelledby': id + 'l', 'aria-describedby': hint ? id + 'h' : false, type: 'button' });
  btn.append(h('span', { class: 'hu-knob' }));
  btn.addEventListener('click', () => {
    const v = btn.getAttribute('aria-checked') !== 'true';
    btn.setAttribute('aria-checked', String(v));
    onChange(v);
  });
  const row = h('div', { class: 'hu-row' },
    h('div', { class: 'hu-row-text' }, h('div', { class: 'hu-label', id: id + 'l' }, label), hint ? h('div', { class: 'hu-hint', id: id + 'h' }, hint) : null),
    btn);
  row.setChecked = (v) => btn.setAttribute('aria-checked', String(!!v));
  return row;
}

/** Radio group of cards: options [{value,label,hint}]. */
export function choice(name, legend, options, value, onChange) {
  const fs = h('fieldset', { class: 'hu-choice' }, h('legend', { class: 'hu-label' }, legend));
  for (const o of options) {
    const id = nextId('rd');
    const input = h('input', { type: 'radio', name, id, value: o.value, checked: o.value === value });
    input.addEventListener('change', () => onChange(o.value));
    fs.append(h('label', { class: 'hu-opt', for: id }, input,
      h('span', {}, h('span', { class: 'hu-opt-l' }, o.label), o.hint ? h('span', { class: 'hu-hint' }, o.hint) : null)));
  }
  return fs;
}

export function themePicker(value, onChange) {
  return choice(nextId('theme'), t('appearance.theme'), [
    { value: 'light', label: t('theme.light') },
    { value: 'dark', label: t('theme.dark') },
    { value: 'system', label: t('theme.system') }
  ], value, onChange);
}

/**
 * friendlyError(err, t) -> element. Never shows raw error text: a plain sentence plus a "Details" toggle
 * holding the technical text. Maps common failure codes to plain words (keys error.* in locales).
 */
export function friendlyError(err, tr = t) {
  const raw = String((err && (err.code ? err.code + ': ' : '') + (err.message || err)) || err || '');
  let key = 'error.generic';
  if (/ECONNREFUSED|ENOAPP|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|offline|network/i.test(raw)) key = 'error.offline';
  else if (/ETIMEDOUT|timeout/i.test(raw)) key = 'error.timeout';
  else if (/EACCES|EPERM|denied|unauthori[sz]ed|forbidden/i.test(raw)) key = 'error.denied';
  else if (/game_mode|busy/i.test(raw)) key = 'error.busy';
  return h('div', { class: 'hu-err', role: 'alert' },
    h('p', { class: 'hu-bad', style: 'margin:0' }, tr(key)),
    h('details', {}, h('summary', {}, tr('error.details')), h('pre', {}, raw)));
}
