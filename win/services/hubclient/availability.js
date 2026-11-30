// Built by Hari - MIT License
'use strict';
// What works on a PC that is "connected to hub", feature by feature. Pure function; the UI shows
// whatever it returns (cards, greyed-out items) and never an error.
//   memory, notes   come from the hub through sync. Live when the hub is reachable, else the local read cache
//                   (read-only: edits are queued by sync), else not available.
//   assistant       the hub's brain when reachable and serving; else the PC's own brain if the user enabled one
//                   and Game Mode allows it; else a card.
//   game_mode, pc_manager, local_tools   always owned by this PC; they never depend on the hub.
// hub: {state:'online'|'offline'|'busy'|'not_serving'|'unpaired'|'no_tailscale'|'unverified', reason?}
// cache: {memory:boolean, notes:boolean, lastSyncAt?:number}
function featureAvailability({ profile = {}, hub = { state: 'offline' }, gameMode = false, cache = {}, pcManager = true, localBrain = false, claudeBrain = false } = {}) {
  const online = hub.state === 'online' || hub.state === 'busy' || hub.state === 'not_serving';
  const behavior = (profile.gameMode && profile.gameMode.behavior) || 'pause';
  const localEnabled = !!(localBrain && profile.brain && profile.brain.localModelEnabled);
  const localAllowed = localEnabled && (behavior === 'ignore' || !gameMode);
  const synced = (item) => {
    const wanted = !profile.sync || profile.sync[item] !== false;
    if (!wanted) return { available: false, source: 'off', reason: 'sync_off' };
    if (online) return { available: true, source: 'hub', mode: 'live' };
    if (cache[item]) return { available: true, source: 'cache', mode: 'read_only', lastSyncAt: cache.lastSyncAt || null };
    return { available: false, source: 'hub', reason: hub.state === 'unpaired' ? 'pair_needed' : 'hub_offline' };
  };
  const b = profile.brain || {};
  const claudeOk = !!claudeBrain && [b.primary, b.fallback].includes('claude-cli');
  let assistant;
  if (hub.state === 'online') assistant = { available: true, source: 'hub' };
  else if (claudeOk) assistant = { available: true, source: 'claude', reason: hub.state };
  else if (localAllowed) assistant = { available: true, source: 'local', reason: hub.state };
  else if (localEnabled && gameMode) assistant = { available: false, source: 'local', reason: 'game_mode' };
  else assistant = { available: false, source: 'hub', reason: hub.state, message: 'Mac is offline' };
  return {
    memory: synced('memory'),
    notes: synced('notes'),
    assistant,
    game_mode: { available: true, source: 'local' },
    pc_manager: { available: !!pcManager, source: 'local' },
    local_tools: { available: true, source: 'local', note: 'run on this PC under its own rules' },
  };
}

module.exports = { featureAvailability };
