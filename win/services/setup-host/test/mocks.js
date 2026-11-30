// Built by Hari - MIT License
'use strict';
// Test doubles: a mock hub (discovery + 6-digit pairing), a mock model manager and a mock credential store. No network, no Ollama.
const MAC = { id: 'mac-mini', name: "Hari's Mac mini", role: 'hub', online: true, tailscaleName: 'mac-mini.tail', lanAddress: null };

function mockHub(peers = [MAC], { code = '482916', discoverFails = false } = {}) {
  const hub = {
    peers, code, pairCalls: 0, discoverFails,
    async discover() { if (hub.discoverFails) throw new Error('tailscale down'); return hub.peers.map((p) => ({ ...p })); },
    async pair({ hubId, onCode, promptCode }) {
      hub.pairCalls += 1;
      const peer = hub.peers.find((p) => p.id === hubId);
      if (!peer) throw new Error('no such device');
      onCode(hub.code);                              // this PC shows its 6 digits
      const typed = String(await promptCode());       // the person types what the main device shows
      if (typed !== hub.code) throw new Error('code mismatch: pairing aborted (possible interception)');
      return { pairKey: 'pairkey-' + hubId, hub: { id: peer.id, name: peer.name, tailscaleName: peer.tailscaleName || null, lanAddress: peer.lanAddress || null } };
    },
  };
  return hub;
}

const ROWS = [
  { id: 'qwen-3b', name: '3B small', flavor: 'standard', blurb: 'Small', sizeBytes: 2e9, minRamGb: 8 },
  { id: 'qwen-8b', name: '8B medium', flavor: 'standard', blurb: 'Medium', sizeBytes: 5e9, minRamGb: 16 },
  { id: 'abl-3b', name: '3B small', flavor: 'uncensored', blurb: 'Small', sizeBytes: 2e9, minRamGb: 8 },
  { id: 'abl-8b', name: '8B medium', flavor: 'uncensored', blurb: 'Medium', sizeBytes: 5e9, minRamGb: 16 },
];
const mockModels = () => ({
  catalog: () => ROWS.map((r) => ({ ...r })),
  recommend: (f) => ({ modelId: f === 'uncensored' ? 'abl-8b' : 'qwen-8b', reason: 'fits' }),
});

const mockCreds = () => { const c = { saved: {}, async set(ref, secret) { c.saved[ref] = secret; } }; return c; };

const CAPS = { os: 'win32', ramGb: 32, gpu: { vramGb: 8 }, tailscaleUp: true, lanAvailable: true, claudeCliLoggedIn: true, keyPresent: false, hasVoice: true };

module.exports = { mockHub, mockModels, mockCreds, MAC, CAPS, ROWS };
