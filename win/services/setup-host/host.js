// Built by Hari - MIT License
'use strict';
// Setup host: the Windows adapter between the setup wizard screens and the vendored setup-profile backend
// (vendor/setup, see VENDORED.json). The screens hold NO logic: they render view() and call the methods below.
//
// createSetupHost({ hubClient, models, credentials, detect, profilePath, device }) -> host
//   hubClient   { discover() -> [{id,name,role,online,tailscaleName,lanAddress}],
//                 pair({hubId, onCode(sas), promptCode() -> Promise<string>}) -> Promise<{pairKey, hub}> }
//   models      model manager: { catalog() -> rows {id,name,flavor,blurb,sizeBytes,minRamGb}, recommend(flavor) -> {modelId, reason} }
//   credentials { set(ref, secret) -> Promise }   (OS credential store; the key never enters the profile)
//   detect      async () -> caps for decide(): { claudeCliLoggedIn, keyPresent, ramGb, gpu, tailscaleUp, lanAvailable }
//   profilePath where finish() saves the profile (omit to skip saving, e.g. in a dry run)
//   device      { id, name }
// Nothing here talks to Ollama, the network or the disk except through those handles.
const S = require('./vendor/setup');
const { canonical } = require('./vendor/setup/portable');
const LOCALE = require('../../ui/setup-wizard/wizard.locale.json');

const KEY_REF = 'hariai-own-key';
const MIN_KEY_LEN = 20;
const SYNC_ITEMS = S.SYNC_ITEMS;
const clone = S.clone;
const msg = (key, vars) => String(LOCALE[key] || key).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
const err = (code, vars, field) => ({ code, field: field || null, message: msg('setup.err.' + code, vars) });

// ---- which screens apply -------------------------------------------------------------------------------------
function screensFor(mode, role) {
  if (mode === 'hari') return ['role', 'pair', 'review'];
  if (mode === 'friend') return ['role', 'review'];
  const s = ['role'];
  if (role === 'connected') s.push('pair');
  if (role !== 'standalone') s.push('sync');
  s.push('brain', 'privacy', 'updates', 'review');
  return s;
}

// ---- defaults per role: friends get "this PC does everything"; a connected PC gets the hub brain first -------------
function roleDefaults(role) {
  const sync = Object.fromEntries(SYNC_ITEMS.map((k) => [k, false]));
  if (role === 'connected') for (const k of ['memory', 'notes', 'settings', 'chatHistory']) sync[k] = true; // never personality
  return {
    sync,
    brain: role === 'connected'
      ? { primary: 'home', fallback: 'claude-cli', flavor: 'standard', localModel: null, gameMode: 'pause' }
      : { primary: 'local', fallback: null, flavor: 'standard', localModel: null, gameMode: 'pause' },
  };
}

function freshDrafts() {
  const d = roleDefaults('hub');
  return {
    role: { role: 'hub', transports: { tailscale: true, lan: false } },
    pair: { hubId: null, later: false },
    sync: d.sync, brain: d.brain,
    privacy: { logDays: 30, encryption: true },
    updates: { channel: 'stable', daily: true },
    personalityOptIn: false, // personality sync has its own explicit yes; every preset starts with it off
  };
}

// ---- the decision engine with the lead's Game Mode rule ---------------------------------------------------------
// Game Mode pause/light holds only this device's local AI. The brain order stays what the profile says (hub, Claude CLI,
// local only if enabled); a cloud or hub brain keeps working. The vendored engine would stop the whole assistant on
// "pause", so we run it as "light" (which blocks only the local model) and then report the real setting.
function decideForHost(profile, caps, peers) {
  const gm = profile.gameMode.behavior;
  const held = !!(caps && caps.gameModeActive) && (gm === 'pause' || gm === 'light');
  const p = clone(profile);
  if (gm === 'pause') p.gameMode.behavior = 'light';
  const r = S.decide(p, caps || {}, peers || []);
  r.assistantPaused = false;
  r.cards = r.cards.filter((c) => c !== 'paused_game_mode');
  r.warnings = r.warnings.filter((w) => !/^game mode light/.test(w));
  r.gameMode = { behavior: gm, active: !!(caps && caps.gameModeActive), localAiHeld: held };
  if (held) r.cards.push('paused_game_mode');
  return r;
}

// ---- host -------------------------------------------------------------------------------------------------------
function createSetupHost(opts = {}) {
  const { hubClient, models, credentials, detect, profilePath } = opts;
  const device = { id: 'this-pc', name: 'This PC', ...(opts.device || {}) };
  let st;
  let caps = {};
  let peers = [];
  let secret = { key: null, pairKey: null };   // never leaves this closure and never appears in view()
  let codeResolver = null;
  let result = null;

  function reset() {
    st = { mode: 'custom', idx: 0, drafts: freshDrafts(), snaps: [S.wizard.start()], pairing: { status: 'idle', hubId: null, shownCode: null, error: null, hub: null }, error: null, done: false, imported: null };
    secret = { key: null, pairKey: null }; result = null;
  }
  reset();

  const screens = () => screensFor(st.mode, st.drafts.role.role);
  const screen = () => screens()[st.idx];
  const d = () => st.drafts;
  const catalog = () => (models && models.catalog ? models.catalog() : []);
  const hubPeers = () => peers.filter((p) => p.id !== device.id && p.role === 'hub');
  const hubById = (id) => peers.find((p) => p.id === id) || null;
  const flavorRows = (f) => catalog().filter((m) => m.flavor === f);

  // ---- building the profile the way the screens describe it ----
  // The backend's build() only reads the answers, so we hand it the answers for every screen before "review".
  function buildProfile() {
    const answers = {};
    for (const [id, v] of feedsUpTo(screens().length - 1)) answers[id] = v;
    const { profile } = S.wizard.finish({ answers, index: 0 }, { deviceId: device.id, deviceName: device.name });
    return { profile: adapt(profile), error: null };
  }

  // Answers the backend wizard needs, in its own order, for the screens before index n.
  function feedsUpTo(n) {
    const out = [];
    const sc = screens();
    for (let i = 0; i < n; i++) out.push(...feedsFor(sc[i]));
    return out;
  }

  function hubObject() {
    const id = d().pair.hubId;
    const kept = d().pair.hub && d().pair.hub.id === id ? d().pair.hub : null;
    const h = hubById(id) || (st.pairing.hub && st.pairing.hub.id === id ? st.pairing.hub : null) || kept;
    return { id, tailscaleName: h ? h.tailscaleName || null : null, lanAddress: h ? h.lanAddress || null : null };
  }

  function brainValue() {
    const b = d().brain;
    const uses = (k) => b.primary === k || b.fallback === k;
    return {
      primary: b.primary, fallback: b.fallback || null,
      localModelEnabled: uses('local'), localModel: uses('local') ? b.localModel : null,
      keyRef: uses('own-key') ? KEY_REF : null,
    };
  }

  function feedsFor(id) {
    const r = d().role;
    switch (id) {
      case 'role':
        if (st.mode === 'friend') return [['preset', 'friend']];
        if (st.mode === 'hari') return [['preset', 'hari'], ['device-kind', 'pc']];
        return [['preset', 'custom'], ['device-kind', 'pc'], ['role', r.role], ...(r.role === 'connected' ? [] : [['transports', { ...r.transports }]])];
      case 'pair': return st.mode === 'hari' ? [] : [['hub', hubObject()], ['transports', { ...r.transports }]];
      case 'sync': return [['sync', { ...d().sync, personality: false }]];
      case 'brain': return [['brain', brainValue()], ['game-mode', d().brain.gameMode]];
      case 'privacy': return [['privacy', { ...d().privacy }]];
      case 'updates': return [['updates', { ...d().updates }]];
      case 'review': return [['review', true]];
      default: return [];
    }
  }

  // Things the backend wizard does not know: the hub we paired with, personality's own opt-in, the friend's model.
  function adapt(p) {
    const q = clone(p);
    if (q.role === 'connected') q.hub = d().pair.hubId ? hubObject() : null;
    if (q.role === 'hub') q.hub = null;
    const wants = q.role !== 'standalone' && d().personalityOptIn === true;
    q.sync = { ...q.sync, personality: wants };
    if (st.mode === 'friend' && q.brain.localModelEnabled && !q.brain.localModel) {
      const rec = models && models.recommend ? models.recommend('standard') : null;
      if (rec && rec.modelId) q.brain.localModel = rec.modelId;
    }
    return q;
  }

  // ---- validation per screen, in plain words ----
  function validateScreen(id) {
    const r = d().role;
    switch (id) {
      case 'role': {
        if (st.mode === 'friend' || (st.mode === 'custom' && r.role === 'hub')) { if (hubPeers().length) return err('two_hubs_role', { name: hubPeers()[0].name || hubPeers()[0].id }); }
        if (st.mode !== 'custom') return null;
        if (!S.ROLES.includes(r.role)) return err('role_missing');
        if (r.role !== 'standalone' && !r.transports.tailscale && !r.transports.lan) return err('no_transport', null, 'transports');
        return null;
      }
      case 'pair': {
        const pr = st.pairing;
        if (!d().pair.hubId) return err('hub_missing');
        if (pr.status === 'paired' && pr.hubId === d().pair.hubId) return null;
        if (d().pair.later) return null;
        if (pr.status === 'waiting-code' || pr.status === 'pairing') return err('pair_in_progress');
        return err('pair_needed');
      }
      case 'sync': return syncNeedsEncryption() ? err('sync_needs_encryption', null, 'privacy') : null;
      case 'brain': return validateBrain();
      case 'privacy': {
        const p = d().privacy;
        if (!Number.isInteger(p.logDays) || p.logDays < 0 || p.logDays > S.LOG_DAYS_MAX) return err('log_days_bad', { max: S.LOG_DAYS_MAX }, 'logDays');
        if (typeof p.encryption !== 'boolean') return err('internal', { step: 'privacy' });
        if (!p.encryption && syncNeedsEncryption()) return err('sync_needs_encryption', null, 'encryption');
        return null;
      }
      case 'updates': return (S.CHANNELS.includes(d().updates.channel) && typeof d().updates.daily === 'boolean') ? null : err('channel_bad', null, 'channel');
      case 'review': {
        const { profile, error } = buildProfile();
        if (error) return error;
        const v = S.validate(profile);
        if (!v.ok) return err('fix_first', { what: v.errors.map(plainValidation).join(' ') });
        const blockers = conflictsFor(profile).filter((c) => c.blocking);
        if (blockers.length) return err('conflict_blocks', { what: blockers.map((c) => c.message).join(' ') });
        return null;
      }
      default: return null;
    }
  }

  function syncNeedsEncryption() {
    if (st.mode === 'friend' || d().role.role === 'standalone') return false;
    if (d().privacy.encryption !== false) return false;
    return d().sync.chatHistory || d().personalityOptIn;
  }

  function validateBrain() {
    const b = d().brain; const role = d().role.role;
    if (!S.BRAINS.includes(b.primary)) return err('brain_missing', null, 'primary');
    if (b.primary === 'home' && role !== 'connected') return err('home_needs_hub', null, 'primary');
    if (b.fallback && (!S.BRAINS.includes(b.fallback) || b.fallback === 'none')) return err('brain_missing', null, 'fallback');
    if (b.fallback === 'home' && role !== 'connected') return err('home_needs_hub', null, 'fallback');
    if (b.fallback && b.fallback === b.primary) return err('same_brain', null, 'fallback');
    const uses = (k) => b.primary === k || b.fallback === k;
    if (uses('own-key') && !(typeof secret.key === 'string' && secret.key.length >= MIN_KEY_LEN)) return err('key_missing', { min: MIN_KEY_LEN }, 'key');
    if (uses('local')) {
      if (!['standard', 'uncensored'].includes(b.flavor)) return err('flavor_missing', null, 'flavor');
      if (!flavorRows(b.flavor).some((m) => m.id === b.localModel)) return err('model_missing', null, 'localModel');
    }
    if (!S.GAME_MODES.includes(b.gameMode)) return err('game_mode_bad', null, 'gameMode');
    return null;
  }

  function plainValidation(e) {
    const map = { hub_required: 'v_hub_required', no_transport: 'v_no_transport', encryption_required: 'v_encryption', key_ref_required: 'v_key', local_not_enabled: 'v_local' };
    return LOCALE['setup.' + (map[e.code] || 'v_other')] ? msg('setup.' + (map[e.code] || 'v_other'), { path: e.path }) : e.message;
  }

  // ---- conflicts: shown, never silent ----
  const SEVERE_OK_WHEN_CHOSEN = 'two_hubs';
  const FIXES = ['make_this_connected', 'pick_hub', 'wait_for_hub', 'use_local_fallback', 'enable_tailscale', 'enable_lan'];
  function conflictsFor(profile) {
    const ctx = { tailscaleUp: caps.tailscaleUp === true, lanAvailable: caps.lanAvailable !== false };
    const list = S.detectConflicts(profile, peers, ctx);
    return list.map((c) => {
      let severity = c.severity;
      // A connected device that has chosen (and paired with) its hub can live with a second hub on the network: warn, don't block.
      if (c.code === SEVERE_OK_WHEN_CHOSEN && profile.role === 'connected' && st.pairing.status === 'paired') severity = 'warn';
      // Before pairing finishes, "hub not seen yet" is expected, not a problem.
      if (c.code === 'hub_unknown' && st.pairing.status === 'paired') return null;
      return { ...c, severity, fix: c.fix.filter((f) => FIXES.includes(f)), text: msg('setup.conflict.' + c.code), blocking: severity === 'error' };
    }).filter(Boolean).map((c) => ({ ...c, message: c.text || c.message }));
  }

  const draftProfile = () => buildProfile().profile;

  // ---- navigation ----
  function setError(e) { st.error = e; return { ok: false, error: e }; }

  function next() {
    if (st.done) return { ok: false, error: err('already_done') };
    const id = screen();
    const e = validateScreen(id);
    if (e) return setError(e);
    if (id === 'review') return finish();
    let s = st.snaps[st.idx];
    for (const [step, v] of feedsFor(id)) {
      const r = S.wizard.answer(s, v);
      if (r.error) return setError(err('internal', { step }));
      s = r.state;
    }
    st.snaps = st.snaps.slice(0, st.idx + 1); st.snaps.push(s);
    st.idx += 1; st.error = null;
    return { ok: true, screen: screen() };
  }

  function back() {
    if (st.idx === 0) return { ok: false, error: err('at_start') };
    if (st.done) { st.done = false; result = null; }
    st.idx -= 1; st.error = null;
    return { ok: true, screen: screen() };
  }

  // ---- edits (each clears the last error and re-derives what depends on it) ----
  function edit(fn) { fn(st.drafts); st.error = null; return view(); }

  function chooseRole(role) {
    edit((x) => {
      const fromPreset = st.mode !== 'custom';
      if (fromPreset) { st.mode = 'custom'; st.snaps = [S.wizard.start()]; st.idx = 0; }
      if (fromPreset || x.role.role !== role) {
        const def = roleDefaults(role);
        x.role.role = role; x.sync = def.sync; x.brain = def.brain; x.personalityOptIn = false;
        x.pair = { hubId: null, later: false, hub: null };
        resetPairing();
        secret.key = null;
      }
    });
    autoPick();
    return view();
  }
  function chooseSimple() { return startPreset('friend'); }
  function chooseHari() { return startPreset('hari'); }
  function startPreset(mode) {
    st.mode = mode; st.idx = 0; st.snaps = [S.wizard.start()]; st.error = null;
    const x = st.drafts;
    x.personalityOptIn = false;
    if (mode === 'hari') { x.role.role = 'connected'; x.role.transports = { tailscale: true, lan: false }; x.pair = { hubId: null, later: false }; resetPairing(); }
    if (mode === 'hari') autoPick();
    if (mode === 'friend') { x.role.role = 'hub'; x.pair = { hubId: null, later: false }; }
    return next();
  }
  function setTransports(t) { return edit((x) => { x.role.transports = { tailscale: !!t.tailscale, lan: !!t.lan }; }); }
  function setSync(item, on) {
    if (!SYNC_ITEMS.includes(item)) throw new Error('unknown sync item');
    if (item === 'personality') return setPersonality(on);
    return edit((x) => { x.sync[item] = !!on; });
  }
  function setPersonality(on) { return edit((x) => { x.personalityOptIn = on === true; }); }
  function setBrain(patch) {
    return edit((x) => {
      for (const k of ['primary', 'fallback', 'flavor', 'localModel', 'gameMode']) if (k in patch) x.brain[k] = patch[k] === '' ? null : patch[k];
      if ('flavor' in patch) {
        // pick the model manager's recommendation for the new flavor, unless the old pick is still valid there
        if (!flavorRows(x.brain.flavor).some((m) => m.id === x.brain.localModel)) x.brain.localModel = recommended(x.brain.flavor);
      }
      if ((x.brain.primary === 'local' || x.brain.fallback === 'local') && !x.brain.localModel) x.brain.localModel = recommended(x.brain.flavor);
      if (x.brain.fallback === x.brain.primary) x.brain.fallback = null;
    });
  }
  function recommended(flavor) {
    const rec = models && models.recommend ? models.recommend(flavor) : null;
    const rows = flavorRows(flavor);
    return rec && rows.some((m) => m.id === rec.modelId) ? rec.modelId : null;
  }
  function setKey(k) { secret.key = typeof k === 'string' && k.trim() ? k.trim() : null; st.error = null; return view(); }
  function setPrivacy(patch) { return edit((x) => { if ('logDays' in patch) x.privacy.logDays = patch.logDays; if ('encryption' in patch) x.privacy.encryption = patch.encryption; }); }
  function setUpdates(patch) { return edit((x) => { if ('channel' in patch) x.updates.channel = patch.channel; if ('daily' in patch) x.updates.daily = patch.daily; }); }

  // ---- finding and pairing the main device ----
  async function scan() {
    if (detect) { try { caps = { ...caps, ...(await detect()) }; } catch { /* keep what we had */ } }
    if (hubClient) {
      try { peers = (await hubClient.discover()) || []; st.scanError = null; } catch (e) { peers = []; st.scanError = err('scan_failed'); }
    }
    autoPick();
    return view();
  }
  // Exactly one main device around and none chosen yet: pick it for the person (they still confirm the 6 digits).
  function autoPick() {
    const hubs = hubPeers();
    if (!d().pair.hubId && hubs.length === 1 && screens().includes('pair')) selectHub(hubs[0].id);
  }

  function resetPairing() {
    if (codeResolver) { codeResolver(''); codeResolver = null; }
    st.pairing = { status: 'idle', hubId: null, shownCode: null, error: null, hub: null };
    secret.pairKey = null;
  }
  function selectHub(id) {
    if (d().pair.hubId !== id) { resetPairing(); d().pair = { hubId: id, later: false }; }
    st.error = null;
    return view();
  }
  // Starts pairing; resolves when it ends. While it runs, view().pairing shows this device's 6 digits and asks for the other device's.
  async function startPairing() {
    const id = d().pair.hubId;
    if (!id) return setError(err('hub_missing'));
    const peer = hubById(id);
    if (peer && peer.online === false) { st.pairing = { ...st.pairing, status: 'failed', hubId: id, error: err('hub_offline', { name: peer.name || id }) }; return { ok: false, error: st.pairing.error }; }
    if (!hubClient || !hubClient.pair) return setError(err('pair_unavailable'));
    st.pairing = { status: 'waiting-code', hubId: id, shownCode: null, error: null, hub: null };
    d().pair.later = false; st.error = null;
    try {
      const out = await hubClient.pair({
        hubId: id,
        onCode: (sas) => { st.pairing.shownCode = String(sas); },
        promptCode: () => new Promise((resolve) => { codeResolver = resolve; st.pairing.status = 'waiting-code'; }),
      });
      if (!out || !out.pairKey) throw new Error('no pair key');
      secret.pairKey = out.pairKey;
      st.pairing = { status: 'paired', hubId: id, shownCode: null, error: null, hub: out.hub || (peer ? { id: peer.id, name: peer.name, tailscaleName: peer.tailscaleName || null, lanAddress: peer.lanAddress || null } : { id }) };
      st.error = null;
      return { ok: true };
    } catch (e) {
      const mismatch = /mismatch|declined|intercept/i.test(e && e.message || '');
      st.pairing = { status: 'failed', hubId: id, shownCode: null, error: err(mismatch ? 'pair_mismatch' : 'pair_failed') , hub: null };
      return { ok: false, error: st.pairing.error };
    } finally { codeResolver = null; }
  }
  // The person types the 6 digits the main device shows.
  function submitCode(text) {
    const code = String(text == null ? '' : text).replace(/\s+/g, '');
    if (st.pairing.status !== 'waiting-code' || !codeResolver) return setError(err('pair_not_waiting'));
    if (!/^\d{6}$/.test(code)) return setError(err('code_format'));
    st.error = null; st.pairing.status = 'pairing';
    const r = codeResolver; codeResolver = null; r(code);
    return { ok: true };
  }
  function cancelPairing() { resetPairing(); return view(); }
  // The main device is off: carry on, remember who it is, and finish pairing when it is back.
  function pairLater() {
    const id = d().pair.hubId;
    if (!id) return setError(err('hub_missing'));
    d().pair.later = true; st.error = null;
    return { ok: true };
  }
  // One-click fixes for conflict cards.
  function applyFix(action) {
    switch (action) {
      case 'make_this_connected': chooseRole('connected'); return { ok: true, screen: screen() };
      case 'pick_hub': case 'wait_for_hub': return { ok: true };
      case 'use_local_fallback': return pairLater();
      case 'enable_tailscale': return setTransports({ ...d().role.transports, tailscale: true }) && { ok: true };
      case 'enable_lan': return setTransports({ ...d().role.transports, lan: true }) && { ok: true };
      default: return setError(err('unknown_fix'));
    }
  }

  // ---- finishing ----
  async function finish() {
    const e = validateScreen('review');
    if (e) return setError(e);
    const { profile } = buildProfile();
    const v = S.validate(profile);
    if (!v.ok) return setError(err('fix_first', { what: v.errors.map(plainValidation).join(' ') }));
    try {
      const uses = (k) => profile.brain.primary === k || profile.brain.fallback === k;
      if (uses('own-key')) {
        if (!credentials || !credentials.set) return setError(err('no_credential_store'));
        await credentials.set(profile.brain.keyRef, secret.key);
      }
      if (profilePath) S.saveProfile(profilePath, profile);
    } catch (x) { return setError(err('save_failed')); }
    const pending = profile.role === 'connected' && st.pairing.status !== 'paired';
    result = { profile, pendingPairing: pending, decisions: decideForHost(profile, caps, peers), conflicts: conflictsFor(profile) };
    st.done = true; st.error = null;
    return { ok: true, result: publicResult() };
  }
  const publicResult = () => (result ? { profile: clone(result.profile), pendingPairing: result.pendingPairing, decisions: clone(result.decisions), conflicts: clone(result.conflicts) } : null);

  // ---- export / import ----
  function exportBundle() {
    const p = result ? result.profile : (buildProfile().profile);
    const self = { id: device.id, tailscaleName: opts.self && opts.self.tailscaleName || null, lanAddress: opts.self && opts.self.lanAddress || null };
    return S.exportSetup(p, { self, pairKey: secret.pairKey || undefined });
  }

  // Bring a setup from another device into the wizard (it lands on the review screen). Anything that changes who this device
  // talks to or sends data to (role, hub, transports, sync) needs a signed bundle AND the person's yes.
  function importBundle(bundle, { pairKey, confirm, current } = {}) {
    const cur = current || (profilePath ? S.loadProfile(profilePath).profile : null);
    const imp = S.importSetup(bundle, { device: { id: device.id, name: device.name, kind: 'pc' }, pairKey: pairKey || secret.pairKey || undefined });
    const base = cur || S.defaults();
    const changes = [];
    const a = imp.profile;
    if (base.role !== a.role) changes.push('role');
    if (canonical(base.hub || null) !== canonical(a.hub || null)) changes.push('hub');
    if (canonical(base.transports) !== canonical(a.transports)) changes.push('transports');
    if (canonical(base.sync) !== canonical(a.sync)) changes.push('sync');
    if (changes.length) {
      const signed = Boolean(bundle.hmac && (pairKey || secret.pairKey));
      if (!signed) throw new S.ImportError('signature_required', msg('setup.err.import_unsigned', { what: changes.join(', ') }), changes);
      if (typeof confirm !== 'function' || confirm(changes) !== true) throw new S.ImportError('confirm_required', msg('setup.err.import_confirm', { what: changes.join(', ') }), changes);
    }
    loadIntoDrafts(a);
    return { profile: a, changes, warnings: imp.warnings };
  }

  function loadIntoDrafts(p) {
    reset();
    st.mode = 'custom';
    const x = st.drafts;
    x.role = { role: p.role, transports: { ...p.transports } };
    x.sync = { ...p.sync, personality: false };
    x.personalityOptIn = p.sync.personality === true && p.role !== 'standalone';
    x.brain = {
      primary: p.brain.primary, fallback: p.brain.fallback, flavor: 'standard', localModel: p.brain.localModel, gameMode: p.gameMode.behavior,
    };
    x.privacy = { ...p.privacy }; x.updates = { channel: p.updates.channel, daily: p.updates.daily };
    if (p.role === 'connected' && p.hub) x.pair = { hubId: p.hub.id, later: true, hub: { ...p.hub } };
    st.imported = true;
    // Walk to the review screen using the normal checks. Steps that cannot pass yet (a key, pairing) stop the walk there.
    let guard = 12;
    while (screen() !== 'review' && guard--) { const r = nextForImport(); if (!r.ok) break; }
  }
  function nextForImport() {
    const id = screen();
    if (id === 'brain' && (d().brain.primary === 'own-key' || d().brain.fallback === 'own-key') && !secret.key) return { ok: false };
    return next();
  }

  // ---- the view the screens render ----
  function summaryRows(profile) {
    const rows = [];
    const roleName = { hub: 'role_hub', connected: 'role_connected', standalone: 'role_standalone' }[profile.role];
    rows.push({ id: 'role', label: msg('setup.sum.role'), value: msg('setup.sum.' + roleName, { hub: profile.hub ? (nameOf(profile.hub.id)) : '' }) });
    const items = SYNC_ITEMS.filter((k) => profile.sync[k]);
    rows.push({ id: 'sync', label: msg('setup.sum.sync'), value: items.length ? items.map((k) => msg('setup.sync.' + k)).join(', ') : msg('setup.sum.sync_none') });
    const b = profile.brain;
    const bn = (k) => msg('setup.brain.' + k, { model: b.localModel || '' });
    rows.push({ id: 'brain', label: msg('setup.sum.brain'), value: [b.primary, b.fallback].filter(Boolean).map(bn).join(' > ') });
    rows.push({ id: 'game', label: msg('setup.sum.game'), value: msg('setup.game.' + profile.gameMode.behavior) });
    rows.push({ id: 'privacy', label: msg('setup.sum.privacy'), value: msg(profile.privacy.encryption ? 'setup.sum.privacy_on' : 'setup.sum.privacy_off', { days: profile.privacy.logDays }) });
    rows.push({ id: 'updates', label: msg('setup.sum.updates'), value: msg('setup.channel.' + profile.updates.channel) });
    return rows;
  }
  const nameOf = (id) => { const p = hubById(id) || (st.pairing.hub && st.pairing.hub.id === id ? st.pairing.hub : null); return p && p.name ? p.name : id; };

  function view() {
    const sc = screens();
    const id = sc[Math.min(st.idx, sc.length - 1)];
    const out = {
      screen: id, screens: sc, index: st.idx, total: sc.length, mode: st.mode, done: st.done,
      canBack: st.idx > 0, canNext: !st.done,
      drafts: { role: clone(d().role), pair: clone(d().pair), sync: clone(d().sync), brain: clone(d().brain), privacy: clone(d().privacy), updates: clone(d().updates), personalityOptIn: d().personalityOptIn },
      hasKey: !!secret.key, error: st.error, scanError: st.scanError || null,
      peers: peers.filter((p) => p.id !== device.id).map((p) => ({ id: p.id, name: p.name || p.id, role: p.role || null, online: p.online !== false })),
      hubCandidates: hubPeers().map((p) => ({ id: p.id, name: p.name || p.id, online: p.online !== false })),
      pairing: { status: st.pairing.status, hubId: st.pairing.hubId, shownCode: st.pairing.shownCode, error: st.pairing.error },
      caps: { claudeCliLoggedIn: !!caps.claudeCliLoggedIn, ramGb: caps.ramGb || null, localModelCapable: S.localModelCapable(caps) },
      models: { standard: flavorRows('standard'), uncensored: flavorRows('uncensored'), recommended: { standard: recommended('standard'), uncensored: recommended('uncensored') } },
      sync: { items: SYNC_ITEMS.filter((k) => k !== 'personality'), personality: d().personalityOptIn },
      conflicts: [], summary: null, warnings: [], result: publicResult(),
    };
    const p = draftProfile();
    if (p) {
      out.conflicts = conflictsFor(p);
      if (id === 'review' || st.done) {
        out.summary = summaryRows(p);
        const dec = decideForHost(p, caps, peers);
        out.warnings = dec.cards.map((c) => LOCALE['setup.card.' + c]).filter(Boolean);
        out.pendingPairing = p.role === 'connected' && st.pairing.status !== 'paired';
      }
    }
    return out;
  }

  return {
    view, next, back, scan, reset, finish,
    chooseRole, chooseSimple, chooseHari, setTransports, setSync, setPersonality, setBrain, setKey, setPrivacy, setUpdates,
    selectHub, startPairing, submitCode, cancelPairing, pairLater, applyFix,
    exportBundle, importBundle, decide: (p, c, pr) => decideForHost(p, c || caps, pr || peers),
  };
}

module.exports = { createSetupHost, decideForHost, screensFor, KEY_REF, MIN_KEY_LEN, S };
