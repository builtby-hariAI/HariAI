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
// localBrain: {name, stream({messages, signal}) -> async iterable of strings} or null;
// gameMode: () => boolean (PC Manager's Game Mode or the full-screen check).
function createRouter({ profile, hub, localBrain = null, gameMode = () => false } = {}) {
  const getProfile = typeof profile === 'function' ? profile : () => profile;

  // May the PC's own brain run right now? 'light' and 'pause' both stop local AI; only 'ignore' lets it run.
  function localState() {
    const p = getProfile() || {};
    const enabled = !!(localBrain && p.brain && p.brain.localModelEnabled);
    if (!enabled) return 'disabled';
    const behavior = (p.gameMode && p.gameMode.behavior) || 'pause';
    if (behavior !== 'ignore' && gameMode()) return 'game_mode';
    return 'ok';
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
      try {
        for await (const ev of opened.client.chat({ messages, signal })) {
          if (ev.t === 'token') {
            if (!tokens) yield { t: 'route', via: 'hub', model: (opened.caps.brain.models || [])[0] || null };
            tokens++;
            yield ev;
          } else if (ev.t === 'done') {
            if (!tokens) yield { t: 'route', via: 'hub', model: (opened.caps.brain.models || [])[0] || null };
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

    // ----- 2. the PC's own brain, only if the user turned it on -----
    const local = localState();
    if (local === 'game_mode') { yield { t: 'card', id: 'paused_game_mode', message: 'Paused while you game. The Mac is not reachable, so I am waiting.', reason }; return; }
    if (local === 'disabled') { yield card(reason); return; }
    yield { t: 'route', via: 'local', reason, model: localBrain.name || null };
    try {
      for await (const tok of localBrain.stream({ messages, signal })) {
        if (signal.aborted) { yield { t: 'cancelled' }; return; }
        const p2 = getProfile() || {};
        if (((p2.gameMode && p2.gameMode.behavior) || 'pause') !== 'ignore' && gameMode()) {
          yield { t: 'interrupted', via: 'local', code: 'game_mode', partial: '' }; return;
        }
        tokens++;
        yield { t: 'token', text: String(tok) };
      }
      if (signal.aborted) { yield { t: 'cancelled' }; return; }
      yield { t: 'done', via: 'local' };
    } catch (e) {
      if (signal.aborted) { yield { t: 'cancelled' }; return; }
      yield { t: 'interrupted', via: 'local', code: 'model_error', partial: '' };
    }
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
