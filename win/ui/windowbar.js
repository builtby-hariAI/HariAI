// Built by Hari - MIT License
// The window buttons at the end of the top bar. The window has no Windows title bar (electron/chrome.js): the top bar is the drag
// region (ui/chrome.css) and these three ordinary buttons minimise, maximise / restore and close. They are real <button>s, so Tab,
// Enter, Space and screen readers work; Alt+F4, Alt+Space, Win+arrows and a double-click on the bar keep working through Windows.

/** What the three buttons are for a window state. Pure, so it is tested without a window.
 *  @param {{maximized?:boolean}} state @returns {{id:string, icon:string, label:string, act:string}[]} label = locale key, act = api.win method */
export function controls(state) {
  const max = !!(state && state.maximized);
  return [
    { id: 'min', icon: 'winmin', label: 'window.minimize', act: 'minimize' },
    { id: 'max', icon: max ? 'winrestore' : 'winmax', label: max ? 'window.restore' : 'window.maximize', act: 'toggleMaximize' },
    { id: 'close', icon: 'winclose', label: 'window.close', act: 'close' },
  ];
}

/** mountWindowBar(head, {api, h, icon, t, scroller}) -> {destroy}. Adds the buttons to the bar, keeps them in step with the window
 *  (maximised, focused) and draws the bar's hairline only once the page has scrolled under it. Without api.win (an old main process,
 *  the phone page) nothing is added. */
export function mountWindowBar(head, { api, h, icon, t, scroller }) {
  const offs = [];
  const body = document.body;
  if (scroller) {
    let timer = 0;
    const onScroll = () => {
      head.classList.toggle('scrolled', scroller.scrollTop > 2);
      scroller.classList.add('is-scrolling');   // the thin scrollbar shows while scrolling, then fades
      clearTimeout(timer); timer = setTimeout(() => scroller.classList.remove('is-scrolling'), 900);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    offs.push(() => { scroller.removeEventListener('scroll', onScroll); clearTimeout(timer); });
  }
  const win = api && api.win;
  if (!win) return { destroy() { offs.forEach((f) => f()); } };

  const box = h('div', { class: 'wc', role: 'group', 'aria-label': t('window.controls') });
  head.append(box);
  let state = { maximized: false, focused: true };
  const draw = () => {
    box.textContent = '';
    for (const c of controls(state)) {
      box.append(h('button', { class: 'wc-btn wc-' + c.id, type: 'button', 'aria-label': t(c.label), title: t(c.label),
        onclick: () => Promise.resolve(win[c.act]()).then((s) => { if (s && typeof s === 'object') apply(s); }).catch(() => {}) }, icon(c.icon)));
    }
  };
  const apply = (s) => {
    const had = document.activeElement && box.contains(document.activeElement) ? [...box.children].indexOf(document.activeElement) : -1;
    const redraw = !!s.maximized !== !!state.maximized;
    state = { ...state, ...s };
    body.classList.toggle('win-max', !!state.maximized);
    body.classList.toggle('win-blur', state.focused === false);
    if (redraw) { draw(); if (had >= 0 && box.children[had]) box.children[had].focus(); }
  };
  draw();
  Promise.resolve(win.state()).then(apply).catch(() => {});
  if (win.onChange) offs.push(win.onChange(apply));
  return { destroy() { offs.forEach((f) => typeof f === 'function' && f()); box.remove(); } };
}
