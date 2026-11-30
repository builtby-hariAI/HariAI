// Built by Hari - MIT License
'use strict';
const P = require('./profile');

const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
const bool = (v) => typeof v === 'boolean';
const str = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200;
const SECRET_LIKE = /^(sk-|ghp_|xox[bp]-|AIza)|BEGIN [A-Z ]*PRIVATE KEY/;

// validate(profile) -> { ok, errors: [{path, code, message}], warnings }. Never throws.
function validate(p) {
  const errors = []; const warnings = [];
  const err = (path, code, message) => errors.push({ path, code, message });
  const warn = (path, code, message) => warnings.push({ path, code, message });
  if (!isObj(p)) { err('', 'not_object', 'profile must be an object'); return { ok: false, errors, warnings }; }
  const top = Object.keys(P.defaults());
  for (const k of Object.keys(p)) if (!top.includes(k)) err(k, 'unknown_key', 'unknown key ' + k);
  if (p.version !== P.PROFILE_VERSION) err('version', 'bad_version', 'expected version ' + P.PROFILE_VERSION);

  if (!isObj(p.device)) err('device', 'bad_type', 'device must be an object');
  else {
    if (p.device.id != null && !str(p.device.id)) err('device.id', 'bad_value', 'device id must be a short string or null');
    if (p.device.kind != null && !['pc', 'mac', 'phone'].includes(p.device.kind)) err('device.kind', 'bad_value', 'kind must be pc, mac, phone or null');
  }
  if (!P.ROLES.includes(p.role)) err('role', 'bad_role', 'role must be one of ' + P.ROLES.join(', '));

  if (p.hub != null) {
    if (!isObj(p.hub)) err('hub', 'bad_type', 'hub must be an object or null');
    else {
      if (!str(p.hub.id)) err('hub.id', 'bad_value', 'hub.id is required when a hub is set');
      for (const k of ['tailscaleName', 'lanAddress']) if (p.hub[k] != null && !str(p.hub[k])) err('hub.' + k, 'bad_value', k + ' must be a string or null');
      if (str(p.hub.lanAddress) && !/^[A-Za-z0-9.:\-]+$/.test(p.hub.lanAddress)) err('hub.lanAddress', 'bad_value', 'lanAddress looks wrong');
    }
  }
  if (p.role === 'connected' && p.hub == null) err('hub', 'hub_required', 'a connected device needs to know which device is the hub');
  if (p.role === 'standalone' && p.hub != null) err('hub', 'hub_not_allowed', 'a standalone device has no hub');
  if (p.role === 'hub' && isObj(p.hub) && isObj(p.device) && p.hub.id !== p.device.id) err('hub', 'hub_is_other', 'a hub device cannot point at a different hub');

  if (!isObj(p.transports) || !bool(p.transports.tailscale) || !bool(p.transports.lan)) err('transports', 'bad_type', 'transports needs boolean tailscale and lan');
  else if (p.role !== 'standalone' && !p.transports.tailscale && !p.transports.lan) err('transports', 'no_transport', 'at least one transport is needed to reach other devices');

  if (!isObj(p.sync)) err('sync', 'bad_type', 'sync must be an object');
  else {
    for (const k of P.SYNC_ITEMS) if (!bool(p.sync[k])) err('sync.' + k, 'bad_value', k + ' must be true or false');
    for (const k of Object.keys(p.sync)) if (!P.SYNC_ITEMS.includes(k)) err('sync.' + k, 'unknown_key', 'unknown sync item');
    if (p.role === 'standalone' && P.SYNC_ITEMS.some((k) => p.sync[k])) err('sync', 'sync_needs_peers', 'a standalone device has nothing to sync with');
  }

  if (!isObj(p.brain)) err('brain', 'bad_type', 'brain must be an object');
  else {
    const b = p.brain;
    if (!P.BRAINS.includes(b.primary)) err('brain.primary', 'bad_value', 'unknown brain');
    if (b.fallback != null && (!P.BRAINS.includes(b.fallback) || b.fallback === 'none')) err('brain.fallback', 'bad_value', 'unknown fallback brain');
    if (b.fallback != null && b.fallback === b.primary) err('brain.fallback', 'same_as_primary', 'fallback must differ from primary');
    if (!bool(b.localModelEnabled)) err('brain.localModelEnabled', 'bad_value', 'must be true or false');
    if (b.localModel != null && !str(b.localModel)) err('brain.localModel', 'bad_value', 'localModel must be a model name or null');
    if (b.keyRef != null && (!str(b.keyRef) || SECRET_LIKE.test(b.keyRef))) err('brain.keyRef', 'secret_in_profile', 'keyRef must be the name of a stored key, never the key itself');
    if ((b.primary === 'own-key' || b.fallback === 'own-key') && !b.keyRef) err('brain.keyRef', 'key_ref_required', 'own-key needs a keyRef (name of the key in the OS credential store)');
    if ((b.primary === 'local' || b.fallback === 'local') && b.localModelEnabled === false) err('brain.localModelEnabled', 'local_not_enabled', 'local brain chosen but local models are off');
    if (b.localModel && !b.localModelEnabled) err('brain.localModel', 'model_without_enable', 'a local model is set but local models are off');
    if ((b.primary === 'home' || b.fallback === 'home') && p.role === 'standalone') err('brain', 'home_needs_hub', 'home brain needs a hub');
    if (b.primary === 'home' && p.role === 'hub') warn('brain.primary', 'home_on_hub', 'a hub is the home brain; its own fallback or local brain is used');
  }

  if (!isObj(p.gameMode) || !P.GAME_MODES.includes(p.gameMode.behavior)) err('gameMode.behavior', 'bad_value', 'gameMode.behavior must be one of ' + P.GAME_MODES.join(', '));
  if (!isObj(p.pcManager) || !bool(p.pcManager.enabled)) err('pcManager.enabled', 'bad_value', 'must be true or false');

  if (!isObj(p.privacy)) err('privacy', 'bad_type', 'privacy must be an object');
  else {
    if (!Number.isInteger(p.privacy.logDays) || p.privacy.logDays < 0 || p.privacy.logDays > P.LOG_DAYS_MAX) err('privacy.logDays', 'bad_value', 'logDays must be 0 to ' + P.LOG_DAYS_MAX);
    if (!bool(p.privacy.encryption)) err('privacy.encryption', 'bad_value', 'encryption must be true or false');
    else if (!p.privacy.encryption && isObj(p.sync) && (p.sync.personality || p.sync.chatHistory)) err('privacy.encryption', 'encryption_required', 'personality and chat history may only sync with encryption on');
  }
  if (!isObj(p.updates) || !P.CHANNELS.includes(p.updates.channel) || !bool(p.updates.daily)) err('updates', 'bad_value', 'updates needs channel (stable|beta) and daily (boolean)');

  return { ok: errors.length === 0, errors, warnings };
}

function assertValid(p) {
  const r = validate(p);
  if (!r.ok) { const e = new Error('invalid setup profile: ' + r.errors.map((x) => x.path + ' ' + x.code).join(', ')); e.errors = r.errors; throw e; }
  return p;
}

module.exports = { validate, assertValid };
