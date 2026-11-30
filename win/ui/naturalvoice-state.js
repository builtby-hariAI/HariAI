// Built by Hari - MIT License
// Pure helpers for the "Natural voice" install card (no DOM, no imports, so node tests can load it).

/** m:ss from milliseconds. */
export function clock(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * One install progress event (or a status object) -> what the card shows.
 * @returns {{phase:'idle'|'working'|'done'|'failed', key:string, vars:object, value:number, max:number, busy:boolean}}
 * key is a locales/en.json key; vars fill its {placeholders}.
 */
export function view(ev, status = {}) {
  if (ev && ev.part === 'natural') {
    const max = ev.steps || 3; const step = Math.min(max, Math.max(1, ev.step || 1));
    if (ev.state === 'done') return { phase: 'done', key: 'voice.natural.done', vars: {}, value: max, max, busy: false };
    if (ev.state === 'failed') return { phase: 'failed', key: 'voice.natural.failed', vars: { why: ev.message || '' }, value: 0, max, busy: false };
    const key = { preparing: 'voice.natural.step.preparing', downloading: 'voice.natural.step.downloading', checking: 'voice.natural.step.checking' }[ev.state] || 'voice.natural.step.preparing';
    return { phase: 'working', key, vars: { step, steps: max, time: clock(ev.elapsedMs) }, value: step, max, busy: true };
  }
  if (status.naturalInstalling) return { phase: 'working', key: 'voice.natural.step.downloading', vars: { step: 2, steps: 3, time: '0:00' }, value: 2, max: 3, busy: true };
  if (status.kokoroInstalled) return { phase: 'done', key: 'voice.natural.done', vars: {}, value: 3, max: 3, busy: false };
  if (status.naturalError) return { phase: 'failed', key: 'voice.natural.failed', vars: { why: status.naturalError }, value: 0, max: 3, busy: false };
  return { phase: 'idle', key: 'voice.natural.idle', vars: {}, value: 0, max: 3, busy: false };
}
