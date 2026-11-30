// Built by Hari - MIT License
'use strict';
// Conflict detection: compares THIS device's profile with what peers advertise (caps-r: role, who they treat as hub).
// peers: [{ id, role?: 'hub'|'connected'|'standalone', online?: bool, hubId?: string|null, tailscaleName?, lanAddress? }]
// ctx:   { tailscaleUp?: bool, lanAvailable?: bool }
// Returns [{ code, severity: 'error'|'warn'|'info', message, fix: [action ids] }], errors first.

function detectConflicts(profile, peers = [], ctx = {}) {
  const out = [];
  const add = (code, severity, message, fix = []) => out.push({ code, severity, message, fix });
  const selfId = profile.device && profile.device.id;
  const others = peers.filter((p) => p && p.id && p.id !== selfId);
  const hubPeers = others.filter((p) => p.role === 'hub');

  if (profile.role === 'hub' && hubPeers.length) {
    add('two_hubs', 'error', 'This device and another device both think they are the hub.', ['make_this_connected', 'keep_this_hub_and_demote_other']);
  } else if (profile.role !== 'hub' && hubPeers.length > 1) {
    add('two_hubs', 'error', 'More than one device on your network is acting as the hub.', ['pick_hub']);
  }

  if (profile.role === 'connected' && profile.hub) {
    const hub = others.find((p) => p.id === profile.hub.id);
    if (!hub) {
      add('hub_unknown', 'warn', 'The hub has not been seen yet.', ['wait_for_hub', 'pick_hub']);
    } else {
      if (hub.role && hub.role !== 'hub') add('hub_not_hub', 'error', 'The device chosen as hub is not acting as a hub.', ['pick_hub']);
      if (hub.online === false) add('hub_offline', 'warn', 'The hub is offline.', ['use_local_fallback']);
    }
    const disagree = others.filter((p) => p.role === 'connected' && p.hubId && p.hubId !== profile.hub.id);
    if (disagree.length) add('hub_disagreement', 'warn', 'Other connected devices point at a different hub.', ['pick_hub']);

    const h = profile.hub;
    const viaTs = !!h.tailscaleName && profile.transports.tailscale;
    const viaLan = !!h.lanAddress && profile.transports.lan;
    if (!viaTs && !viaLan) add('transport_mismatch', 'error', 'The hub can only be reached over a transport that is turned off on this device.', ['enable_tailscale', 'enable_lan']);
  }

  if (profile.role !== 'standalone') {
    const tsUsable = profile.transports.tailscale && ctx.tailscaleUp === true;
    const lanUsable = profile.transports.lan && ctx.lanAvailable !== false;
    if (!tsUsable && !lanUsable) add('no_route', 'warn', 'No way to reach other devices right now (Tailscale is down and LAN is off).', ['start_tailscale', 'enable_lan']);
  }

  const rank = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

module.exports = { detectConflicts };
