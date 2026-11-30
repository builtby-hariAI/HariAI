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

export const ACCENTS = {
  blue: ['#1b7fd1', '#6cc4ff'],
  teal: ['#0d9488', '#5eead4'],
  green: ['#16a34a', '#86efac'],
  orange: ['#d97706', '#fbbf24'],
  pink: ['#db2777', '#f9a8d4'],
  purple: ['#7c3aed', '#c4b5fd']
};

/** Apply theme ('light'|'dark'|'system') and accent name to the document root. */
export function applyTheme(theme, accent, root = document.documentElement) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const dark = theme === 'dark' || (theme !== 'light' && mq.matches);
  root.dataset.huTheme = dark ? 'dark' : 'light';
  const pair = ACCENTS[accent] || ACCENTS.blue;
  const c = dark ? pair[1] : pair[0];
  root.style.setProperty('--hu-accent', c);
  root.style.setProperty('--hu-accent-ink', dark ? '#06182a' : '#ffffff');
  root.style.setProperty('--hu-accent-soft', c + '1a');
  root.style.setProperty('--hu-accent-line', c + '59');
  if (theme === 'system' && !root._huMq) {
    root._huMq = mq;
    mq.addEventListener('change', () => applyTheme(root._huTheme, root._huAccent, root));
  }
  root._huTheme = theme; root._huAccent = accent;
}

export function fmtBytes(n) {
  if (!(n >= 0)) return '?';
  if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
  return Math.round(n / 1e6) + ' MB';
}

/** Live region helper: announce(el, 'Saved'). */
export function liveRegion() {
  return h('div', { class: 'hu-live', role: 'status', 'aria-live': 'polite' });
}
export function say(region, msg) {
  region.textContent = '';
  setTimeout(() => { region.textContent = msg; }, 30);
}

/** Switch (button role=switch). Returns element; opts.onChange(bool). */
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

/** Radio group of cards: options [{value,label,hint}]; roving via native radios. */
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

export function accentPicker(value, onChange) {
  const fs = h('fieldset', { class: 'hu-choice' }, h('legend', { class: 'hu-label' }, t('appearance.accent')));
  const wrap = h('div', { class: 'hu-swatches' });
  const name = nextId('ac');
  for (const key of Object.keys(ACCENTS)) {
    const id = nextId('ac');
    const input = h('input', { type: 'radio', name, id, value: key, checked: key === value });
    input.addEventListener('change', () => onChange(key));
    wrap.append(h('label', { class: 'hu-swatch', for: id, title: t('accent.' + key) }, input,
      h('span', { class: 'hu-dot', style: `background:${ACCENTS[key][0]}` }),
      h('span', { class: 'hu-sr' }, t('accent.' + key))));
  }
  fs.append(wrap);
  return fs;
}

export function themePicker(value, onChange) {
  return choice(nextId('theme'), t('appearance.theme'), [
    { value: 'light', label: t('firstrun.theme.light') },
    { value: 'dark', label: t('firstrun.theme.dark') },
    { value: 'system', label: t('firstrun.theme.system') }
  ], value, onChange);
}

/**
 * Download control shared by Settings and the wizard.
 * Renders progress/cancel/resume for api.ai.download(modelId).
 * opts: {api, modelId, gameMode(): bool, onDone(), onError(err)}
 * Returns {el, start(), destroy()}.
 */
export function downloadControl({ api, modelId, onDone, onError }) {
  const el = h('div', { class: 'hu-dl' });
  const bar = h('div', { class: 'hu-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, h('div', { class: 'hu-bar-fill' }));
  const msg = h('div', { class: 'hu-hint', role: 'status', 'aria-live': 'polite' });
  const btns = h('div', { class: 'hu-actions' });
  el.append(bar, msg, btns);
  let last = { received: 0, total: 0 }, state = 'idle', off = null;

  function setBar(pct) {
    bar.firstChild.style.width = pct + '%';
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  }
  function render() {
    btns.textContent = '';
    const pct = last.total ? Math.floor(last.received / last.total * 100) : 0;
    setBar(pct);
    if (state === 'downloading') {
      msg.textContent = t('ai.download.progress', { received: fmtBytes(last.received), total: fmtBytes(last.total) });
      btns.append(h('button', { class: 'hu-btn hu-ghost', type: 'button', onclick: () => api.ai.cancel() }, t('common.cancel')));
    } else if (state === 'paused') {
      msg.textContent = t('ai.download.paused', { percent: pct });
      btns.append(h('button', { class: 'hu-btn', type: 'button', onclick: start }, t('ai.download.resume')));
    } else if (state === 'waiting') {
      msg.textContent = t('ai.download.gameMode');
    } else if (state === 'done') {
      setBar(100);
      msg.textContent = t('ai.download.done');
    } else if (state === 'error') {
      msg.textContent = t('ai.download.error', { error: last.error || '' });
      btns.append(h('button', { class: 'hu-btn', type: 'button', onclick: start }, t('common.retry')));
    }
  }
  function onProgress(p) {
    if (p.modelId !== modelId) return;
    last = { ...last, ...p };
    state = p.state;
    render();
    if (state === 'done' && onDone) onDone();
    if (state === 'error' && onError) onError(new Error(p.error || 'download failed'));
  }
  function start() {
    if (!off) off = api.ai.onProgress(onProgress);
    state = 'downloading'; render();
    api.ai.download(modelId).catch((e) => onProgress({ modelId, state: 'error', error: e && e.message }));
  }
  render();
  return { el, start, destroy() { if (off) off(); } };
}
