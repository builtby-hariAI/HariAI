// Built by Hari - MIT License
// Pure logic for the chat home and the top-bar brain chip, so it is unit-tested without a window. No DOM, no strings a person reads:
// this returns locale KEYS and the view code translates them.

/** Suggestion chips on the empty chat. Every one is something the app really does: the first three are answered instantly on this PC
 *  (ai/instant: PC stats, timers, help), the fourth uses the memory tool. `text` is the locale key of the chip label, which is also the sentence sent. */
export const SUGGESTIONS = Object.freeze([
  { id: 'pc', icon: 'pulse', text: 'chat.suggest.pc' },
  { id: 'timer', icon: 'clock', text: 'chat.suggest.timer' },
  { id: 'help', icon: 'wand', text: 'chat.suggest.help' },
  { id: 'memory', icon: 'brain', text: 'chat.suggest.memory' },
]);

/** 5-11 morning, 12-17 afternoon, otherwise evening. */
export function dayPart(hour) {
  const h = Number(hour);
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'afternoon';
  return 'evening';
}

/** The greeting. Uses the name the person gave in first run or Settings; never a built-in name (this app ships to other people).
 *  @returns {{key:string, name:string}} name is '' when unknown: then say just "Good evening". */
export function greeting({ name, hour }) {
  const clean = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 40);
  return { key: 'chat.hello.' + dayPart(hour), name: clean };
}

const KEY_NAMES = { control: 'Ctrl', commandorcontrol: 'Ctrl', ctrl: 'Ctrl', cmdorctrl: 'Ctrl', command: 'Cmd', cmd: 'Cmd', option: 'Alt', super: 'Win', meta: 'Win' };

/** "Control+Space" -> ["Ctrl", "Space"] for the keycap hint. Empty or missing -> []. */
export function hotkeyKeys(accel) {
  return String(accel || '').split('+').map((k) => k.trim()).filter(Boolean).map((k) => KEY_NAMES[k.toLowerCase()] || k);
}

/** True when chat cannot answer yet: the local brain is chosen and no model is installed. */
export function needsBrain(models) {
  return !models || (models.brain === 'local' && !models.current);
}

/** What the top-bar chip shows. where: 'local' (this PC) | 'cloud' (the AI brain). state: 'awake' | 'starting' | 'off' | 'online'. */
export function chipView(models, power) {
  const m = models || {};
  if (m.brain === 'claude') return { where: 'cloud', state: 'online', dot: 'ok', canSleep: false };
  const state = power === 'awake' || power === 'starting' ? power : 'off';
  return { where: 'local', state, dot: state === 'awake' ? 'ok' : state === 'starting' ? 'warn' : 'off', canSleep: true };
}
