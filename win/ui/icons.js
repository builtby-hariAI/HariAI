// Built by Hari - MIT License
// Line icons for the Hari Signature look: 24 box, stroke 1.5, round caps and joins, no fills, currentColor (see svg.ic in the kit's ui.css).
// icon('mic') -> <svg class="ic">. Unknown names draw nothing. Paths only: no strings a person reads live here.
const PATHS = {
  home: 'M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  chat: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7l-4 4v-4H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  pad: 'M7 8h10a4 4 0 0 1 4 4v2a3 3 0 0 1-5.4 1.8L15 15H9l-.6.8A3 3 0 0 1 3 14v-2a4 4 0 0 1 4-4zM8 11v2M7 12h2M16 12h.01',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  heart: 'M12 20s-7-4.4-7-9.5A3.5 3.5 0 0 1 12 8a3.5 3.5 0 0 1 7 2.5C19 15.6 12 20 12 20z',
  book: 'M5 5h6a2 2 0 0 1 1 1.7V19a2 2 0 0 0-1-1H5zM19 5h-6a2 2 0 0 0-1 1.7V19a2 2 0 0 1 1-1h6z',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8',
  bolt: 'M13 3 5 13h6l-1 8 8-10h-6z',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4',
  monitor: 'M4 5h16v11H4zM9 20h6M12 16v4',
  mic: 'M12 4a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v3',
  send: 'M5 12h13M12 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5 10 17l9-10',
  chev: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  ext: 'M7 17 17 7M9 7h8v8',
  cpu: 'M8 8h8v8H8zM5 5h14v14H5zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3',
  temp: 'M12 4a2 2 0 0 0-2 2v8.3a4 4 0 1 0 4 0V6a2 2 0 0 0-2-2zM12 11v6',
  ram: 'M4 8h16v8H4zM8 8v8M12 8v8M16 8v8M6 16v3M18 16v3',
  disk: 'M5 5h14v14H5zM5 14h14M15.5 16.5h.01',
  fan: 'M12 12m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 10c0-4 1-6 3.5-6S18 8 14 11M14 12c4 0 6 1 6 3.5S16 18 13 14M12 14c0 4-1 6-3.5 6S6 16 10 13M10 12c-4 0-6-1-6-3.5S8 6 11 10',
  broom: 'M14 4 20 10M11 7l6 6-4 4c-2 2-6 3-9 3 0-3 1-7 3-9z',
  shield: 'M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z',
  down2: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20a8 8 0 0 1 16 0',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 7.5v.01',
  brain: 'M12 5v14M12 7a3 3 0 0 0-6 0 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 0M12 7a3 3 0 0 1 6 0 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 0',
  share: 'M12 15V4M8 8l4-4 4 4M5 13v6h14v-6',
  list: 'M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01',
  palette: 'M12 3a9 9 0 0 0 0 18c1.5 0 2-1 2-2s-.5-1.5-.5-2.5S14.5 15 16 15h2a3 3 0 0 0 3-3 9 9 0 0 0-9-9zM7.5 12h.01M9.5 8h.01M14.5 8h.01',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  laptop: 'M6 6h12v9H6zM3 18h18',
  hub: 'M12 12m-3 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 3v6M12 15v6M3 12h6M15 12h6',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  wand: 'M5 19 16 8M14 6l4 4M18 3v3M16.5 4.5h3M6 5v2M5 6h2M19 15v2M18 16h2',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  pause: 'M9 6v12M15 6v12',
  // window buttons (top bar): same box and stroke as every other icon
  winmin: 'M7 12h10',
  winmax: 'M9.5 7h5A2.5 2.5 0 0 1 17 9.5v5a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 14.5v-5A2.5 2.5 0 0 1 9.5 7z',
  winrestore: 'M10 6.5h5A2.5 2.5 0 0 1 17.5 9v5M8.5 9.5h4A2.5 2.5 0 0 1 15 12v3.5a2 2 0 0 1-2 2H8.5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z',
  winclose: 'M7.5 7.5l9 9M16.5 7.5l-9 9'
};

const SVG_NS = 'http://www.w3.org/2000/svg';

/** icon(name, size?) size: 'lg' for the 20 px icon-tile size; default 16 px. Decorative: aria-hidden. */
export function icon(name, size = '') {
  const d = PATHS[name];
  if (!d || typeof document === 'undefined' || !document.createElementNS) return document.createTextNode('');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'ic' + (size ? ' ' + size : ''));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

export const hasIcon = (name) => name in PATHS;
