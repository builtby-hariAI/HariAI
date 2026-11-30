// Built by Hari - MIT License
// Settings > Devices, the parts that need no page: which words go with each pairing stage, how "last seen" reads, labels for kinds.
// No imports, so tests can load it directly. Strings live in locales/en.json (devices.* and pair.*).

/** The text key (and fill-ins) for one pairing state sent by the main process. */
export function describe(st) {
  const phone = st && st.kind === 'phone';
  switch (st && st.stage) {
    case 'waiting':
      if (st.role === 'host') return { key: phone ? 'pair.waiting.phone' : 'pair.waiting.host', vars: { address: st.address || '' } };
      return { key: 'pair.waiting.join', vars: {} };
    case 'show':
      if (st.role === 'host') return { key: phone ? 'pair.show.phone' : 'pair.show.host', vars: {} };
      return { key: 'pair.show.join', vars: {} };
    case 'confirm': return phone ? { key: 'pair.confirm.phone', vars: {} } : { key: 'pair.confirm', vars: { name: st.peerName || '' } };
    case 'checking': return { key: 'pair.checking', vars: {} };
    case 'done': return { key: 'pair.done', vars: { name: st.name || '' } };
    case 'failed': return { key: 'pair.failed', vars: { why: st.message || '' } };
    default: return null;
  }
}

/** True when the window should show the box for the digits read off the OTHER screen. */
export const needsDigits = (st) => !!(st && st.ask) && (st.stage === 'show' || st.stage === 'confirm');

/** The digits grouped for reading: "482 916". */
export const groupDigits = (c) => (/^\d{6}$/.test(String(c)) ? `${String(c).slice(0, 3)} ${String(c).slice(3)}` : String(c || ''));

/** "Last seen" as a text key and numbers. `ts` is a time in ms or an ISO string; null = never. */
export function lastSeen(ts, now = Date.now()) {
  const at = typeof ts === 'number' ? ts : (ts ? Date.parse(ts) : NaN);
  if (!Number.isFinite(at)) return { key: 'devices.seen.never', vars: {} };
  const mins = Math.max(0, Math.floor((now - at) / 60000));
  if (mins < 2) return { key: 'devices.seen.now', vars: {} };
  if (mins < 60) return { key: 'devices.seen.minutes', vars: { n: mins } };
  const hours = Math.floor(mins / 60);
  if (hours < 48) return { key: 'devices.seen.hours', vars: { n: hours } };
  return { key: 'devices.seen.days', vars: { n: Math.floor(hours / 24) } };
}

const KINDS = ['hub', 'pc', 'phone', 'ipad'];
export const kindKey = (k) => 'devices.kind.' + (KINDS.includes(k) ? k : 'pc');
export const statsKey = (s) => (s === 'sending' || s === 'ready' || s === 'off' ? 'devices.stats.' + s : null);
