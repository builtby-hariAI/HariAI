// Built by Hari - MIT License
'use strict';
// Routing policy for a PC whose setup profile says "connected to hub".
//   1. Ask the hub first (Mac mini). Hub requests do not use this PC's GPU, so they are fine in Game Mode.
//   2. If the hub is offline, busy, not serving, or fails BEFORE the first word: use the PC's own brain,
//      but only if the user enabled one AND Game Mode allows it (no local AI while gaming).
//   3. Otherwise show a card: "Mac is offline" (or busy / not serving / pair needed / ...). Never an error.
//   4. A stream that breaks AFTER words arrived is not replayed anywhere: the partial text is kept and the
//      user decides (`interrupted`). Mixing two brains in one answer would be wrong.
// "AI never starts by itself": `ask` refuses unless the caller says a person just asked (`userInitiated: true`);
// this module has no timers, no polling and never warms a model.
// Events: {t:'route',via,reason?,model?} {t:'token',text} {t:'done',via} {t:'cancelled'}
//         {t:'interrupted',via,code,partial} {t:'card',id,message,reason,hint?}

const CARDS = {
  hub_offline: ['mac_offline', 'Mac is offline'],
  unreachable: ['mac_offline', 'Mac is offline'],
  timeout: ['mac_offline', 'Mac is offline'],
  server_error: ['mac_offline', 'Mac is offline'],
  stream_cut: ['mac_offline', 'Mac is offline'],
  app_closed: ['mac_offline', 'Mac is offline', 'Open HariAI on your Mac.'],
  busy: ['mac_busy', 'Mac is busy, try again in a moment'],
  rate_limited: ['mac_busy', 'Mac is busy, try again in a moment'],
  game_mode: ['mac_not_serving', 'Mac is not answering right now'],
  no_model: ['mac_not_serving', 'The Mac has no model ready'],
  model_error: ['mac_not_serving', 'The Mac could not answer'],
  not_paired: ['pair_needed', 'Pair this PC with your Mac again', 'Open Settings, Devices.'],
  no_tailscale: ['add_tailscale', 'Turn on Tailscale to reach your Mac'],
  identity_mismatch: ['hub_identity_changed', 'That is not the Mac you paired with', 'Pair again if you changed devices.'],
  identity_unverified: ['hub_identity_changed', 'Could not check that this is your Mac'],
  https_required: ['mac_offline', 'Mac is offline', 'The Mac wants the secure address (tailscale serve).'],
  bad_host: ['mac_offline', 'Mac is offline'],
};

const card = (reason, extra = {}) => {
  const [id, message, hint] = CARDS[reason] || CARDS.hub_offline;
  return { t: 'card', id, message, reason, ...(hint ? { hint } : {}), ...extra };
};

// profile: setup profile (role 'connected'); hub: {open({signal}) -> {ok, client, caps} | {ok:false, reason}};
// fallbacks: {'claude-cli': brain, local: brain}, each {name, stream({messages, signal}) -> async iterable of strings};
// localBrain is shorthand for fallbacks.local. gameMode: () => boolean (PC Manager's Game Mode or the full-screen check).
// Order after the hub comes from the profile's brain list (primary, fallback): Hari's preset is home -> claude-cli,
// and 'local' is appended last only when localModelEnabled. A brain the profile does not list is never used.
// Game Mode holds only the GPU-heavy local model (and PC voice processing); the hub and Claude CLI (cloud) are allowed.
function createRouter({ profile, hub, localBrain = null, fallbacks = {}, gameMode = () => false } = {}) {
  const getProfile = typeof profile === 'function' ? profile : () => profile;
  const brains = { ...fallbacks, ...(localBrain ? { local: localBrain } : {}) };
  const gaming = (p) => (((p.gameMode && p.gameMode.behavior) || 'pause') !== 'ignore') && gameMode();

  // Ordered list of fallback brain ids for the current profile.
  function order(p = getProfile() || {}) {
    const b = p.brain || {};
    const ids = [b.primary, b.fallback].filter((x) => x && x !== 'home' && x !== 'none');
    if (b.localModelEnabled && !ids.includes('local')) ids.push('local');
    // 'local' only counts when the user enabled it; own-key is not offered by this router.
    return [...new Set(ids)].filter((id) => (id === 'local' ? !!b.localModelEnabled : id === 'claude-cli') && brains[id]);
  }
  // 'ok' | 'disabled' | 'game_mode' for the local model.
  function localState() {
    const p = getProfile() || {};
    if (!(brains.local && p.brain && p.brain.localModelEnabled && order(p).includes('local'))) return 'disabled';
    return gaming(p) ? 'game_mode' : 'ok';
  }

  async function* run(messages, signal) {
    const p = getProfile() || {};
    if (p.role !== 'connected') throw new Error('profile_not_connected');
    let reason;
    let tokens = 0;

    // ----- 1. the hub -----
    const opened = await hub.open({ signal });
    if (signal.aborted) { yield { t: 'cancelled' }; return; }
    if (!opened.ok) reason = opened.reason;
    else {
      const model = (opened.caps.brain.models || [])[0] || null;
      try {
        for await (const ev of opened.client.chat({ messages, signal })) {
          if (ev.t === 'token') {
            if (!tokens) yield { t: 'route', via: 'hub', model };
            tokens++;
            yield ev;
          } else if (ev.t === 'done') {
            if (!tokens) yield { t: 'route', via: 'hub', model };
            yield { t: 'done', via: 'hub' }; return;
          } else if (ev.t === 'cancelled') { yield ev; return; }
        }
        return;
      } catch (e) {
        if (e.code === 'cancelled') { yield { t: 'cancelled' }; return; }
        if (tokens) { yield { t: 'interrupted', via: 'hub', code: e.code || 'stream_cut', partial: e.partial || '' }; return; }
        if (!e.fallbackable) throw e;
        reason = e.code;
      }
    }

    // ----- 2. the profile's other brains, in order -----
    let blockedByGame = false;
    for (const id of order(p)) {
      const brain = brains[id];
      const via = id === 'local' ? 'local' : id;
      if (id === 'local' && gaming(getProfile() || {})) { blockedByGame = true; continue; }
      let sent = '';
      let announced = false;
      try {
        for await (const tok of brain.stream({ messages, signal })) {
          if (signal.aborted) { yield { t: 'cancelled' }; return; }
          if (id === 'local' && gaming(getProfile() || {})) { yield { t: 'interrupted', via, code: 'game_mode', partial: sent }; return; }
          if (!announced) { announced = true; yield { t: 'route', via, reason, model: brain.name || null }; }
          sent += String(tok);
          yield { t: 'token', text: String(tok) };
        }
        if (signal.aborted) { yield { t: 'cancelled' }; return; }
        if (!announced) yield { t: 'route', via, reason, model: brain.name || null };
        yield { t: 'done', via }; return;
      } catch (e) {
        if (signal.aborted) { yield { t: 'cancelled' }; return; }
        if (announced) { yield { t: 'interrupted', via, code: 'model_error', partial: sent }; return; }
        // failed before any word: try the next brain in the list
      }
    }
    if (blockedByGame) { yield { t: 'card', id: 'paused_game_mode', message: 'Paused while you game. The Mac is not reachable, so I am waiting.', reason }; return; }
    yield card(reason);
  }

  // Start one answer. Returns {events, cancel}. `userInitiated` must be true: a person pressed send or spoke.
  function ask(messages, { signal, userInitiated = false } = {}) {
    if (userInitiated !== true) throw new Error('ai_never_starts_by_itself');
    const ac = new AbortController();
    if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener('abort', () => ac.abort(), { once: true }); }
    return { events: run(messages, ac.signal), cancel: () => ac.abort() };
  }

  return { ask, localState };
}


module.exports = { createRouter, CARDS };
