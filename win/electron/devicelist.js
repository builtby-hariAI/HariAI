// Built by Hari - MIT License
'use strict';
// ONE list of paired devices for Settings > Devices: PCs and Macs that sync with this PC (services/sync peers) and phones and iPads
// that use this PC's home brain (services/brain device records), each with a kind, last seen and stats-feed status.
// Pure: the shell passes in what it read.

/** A phone or iPad has only the name it chose when it paired. */
function kindOfControlDevice(name) {
  const n = String(name || '');
  if (/ipad|tablet/i.test(n)) return 'ipad';
  return 'phone';
}

/**
 * statsFeed: 'sending' = this PC (a connected PC with PC Manager on) sends live stats to that hub;
 *            'ready'   = that device says it can send stats; 'off' = no stats feed with it; null = does not apply (phones and iPads).
 * @param {{peers?:object[], controlDevices?:object[], statsEnabled?:boolean}} o
 */
function buildDeviceList({ peers = [], controlDevices = [], statsEnabled = false } = {}) {
  const out = [];
  for (const p of peers) {
    const kind = p.role === 'hub' ? 'hub' : 'pc';
    const caps = Array.isArray(p.capabilities) ? p.capabilities : [];
    const statsFeed = statsEnabled && kind === 'hub' ? 'sending' : (caps.includes('stats_feed') ? 'ready' : 'off');
    out.push({ id: p.id, source: 'sync', name: p.name, kind, pairedAt: p.pairedAt || null, lastSeen: p.lastSync || null, statsFeed });
  }
  for (const d of controlDevices) {
    out.push({ id: d.id, source: 'control', name: d.name, kind: kindOfControlDevice(d.name), pairedAt: d.pairedAt || null, lastSeen: d.lastSeen || null, statsFeed: null });
  }
  const t = (v) => (v ? new Date(v).getTime() || 0 : 0);
  return out.sort((a, b) => a.name.localeCompare(b.name) || t(b.pairedAt) - t(a.pairedAt));
}

module.exports = { buildDeviceList, kindOfControlDevice };
