// Built by Hari - MIT License
'use strict';
// UI-agnostic wizard state machine. A UI renders current(state) and feeds answers back; it holds no logic.
// States are plain JSON (safe to persist), and every function returns a NEW state.
//   let s = start();  while (!current(s).done) s = answer(s, value).state;  const { profile } = finish(s, { deviceId });
const P = require('./profile');
const { validate } = require('./validate');

const PRESET_CHOICES = ['hari', 'friend', 'custom'];

// Ordered steps that apply for the answers given so far.
function stepsFor(a) {
  const steps = ['preset'];
  if (a.preset === 'hari') steps.push('device-kind');
  if (a.preset === 'custom') {
    steps.push('device-kind', 'role');
    if (a.role === 'connected') steps.push('hub');
    steps.push('transports');
    if (a.role !== 'standalone') steps.push('sync');
    steps.push('brain', 'game-mode', 'privacy', 'updates');
  }
  steps.push('review');
  return steps;
}

const isBool = (v) => typeof v === 'boolean';
const CHECK = {
  preset: (v) => PRESET_CHOICES.includes(v) || 'pick hari, friend or custom',
  'device-kind': (v) => ['pc', 'mac', 'phone'].includes(v) || 'pick pc, mac or phone',
  role: (v) => P.ROLES.includes(v) || 'pick hub, connected or standalone',
  hub: (v) => (v && typeof v.id === 'string' && v.id.length > 0) || 'the hub needs an id',
  transports: (v) => (v && isBool(v.tailscale) && isBool(v.lan) && (v.tailscale || v.lan)) || 'turn on Tailscale or LAN',
  sync: (v) => (v && P.SYNC_ITEMS.every((k) => isBool(v[k]))) || 'choose yes or no for each item',
  brain: (v) => (v && P.BRAINS.includes(v.primary)) || 'pick a brain',
  'game-mode': (v) => P.GAME_MODES.includes(v) || 'pick pause, light or ignore',
  privacy: (v) => (v && Number.isInteger(v.logDays) && isBool(v.encryption)) || 'set log days and encryption',
  updates: (v) => (v && P.CHANNELS.includes(v.channel) && isBool(v.daily)) || 'pick a channel and daily on/off',
  review: (v) => v === true || 'confirm to finish',
};

const start = () => ({ answers: {}, index: 0 });

function current(state) {
  const steps = stepsFor(state.answers);
  const id = steps[Math.min(state.index, steps.length - 1)];
  return { id, index: state.index, total: steps.length, done: state.done === true, canGoBack: state.index > 0, answer: state.answers[id], steps };
}

// answer(state, value) -> { state, error }. On an invalid value the state is returned unchanged with an error message.
function answer(state, value) {
  if (state.done) return { state, error: 'already finished' };
  const { id } = current(state);
  const ok = CHECK[id](value);
  if (typeof ok === 'string') return { state, error: ok };
  const answers = { ...state.answers, [id]: value };
  // Changing the preset or role invalidates later answers.
  if (id === 'preset' || id === 'role') for (const k of Object.keys(answers)) if (!stepsFor(answers).includes(k)) delete answers[k];
  const steps = stepsFor(answers);
  const next = { answers, index: state.index + 1 };
  if (id === 'review') return { state: { answers, index: state.index, done: true }, error: null };
  if (next.index >= steps.length) next.index = steps.length - 1;
  return { state: next, error: null };
}

const back = (state) => (state.done ? { ...state, done: false } : { ...state, index: Math.max(0, state.index - 1) });

// Builds the profile from the answers. Throws nothing; reports validation.
function build(a, { deviceId = null, deviceName = null } = {}) {
  let p;
  if (a.preset === 'friend') p = P.preset('friend');
  else if (a.preset === 'hari') p = P.preset('hari', { deviceKind: a['device-kind'] === 'mac' ? 'mac' : 'pc' });
  else {
    p = P.defaults();
    p.device.kind = a['device-kind'] || null;
    p.role = a.role || 'standalone';
    if (p.role === 'connected' && a.hub) p.hub = { id: a.hub.id, tailscaleName: a.hub.tailscaleName || null, lanAddress: a.hub.lanAddress || null };
    if (a.transports) p.transports = { tailscale: a.transports.tailscale, lan: a.transports.lan };
    if (a.sync && p.role !== 'standalone') p.sync = { ...a.sync };
    if (a.brain) p.brain = { ...p.brain, ...a.brain };
    if (p.brain.primary === 'local' || p.brain.fallback === 'local') p.brain.localModelEnabled = true;
    if (a['game-mode']) p.gameMode.behavior = a['game-mode'];
    if (a.privacy) p.privacy = { logDays: a.privacy.logDays, encryption: a.privacy.encryption };
    if (a.updates) p.updates = { channel: a.updates.channel, daily: a.updates.daily };
  }
  p.device.id = deviceId; p.device.name = deviceName;
  if (p.role === 'hub') p.hub = null;
  return p;
}

function finish(state, opts = {}) {
  const profile = build(state.answers, opts);
  return { profile, validation: validate(profile) };
}

// Live preview at any point (e.g. for the review step).
const preview = (state, opts) => finish(state, opts);

module.exports = { start, current, answer, back, finish, preview, stepsFor, PRESET_CHOICES };
