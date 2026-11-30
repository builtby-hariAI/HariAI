// Built by Hari - MIT License
'use strict';
// Window-facing pairing for device sync (thin layer over services/sync, which does commit-then-reveal).
// BOTH screens show the same 6 digits. Each person types the digits they read off the OTHER screen and confirms; "yes" alone can never pair.
// States sent to the window ('pairing:state'): idle | waiting | show | confirm | checking | done | failed.

const ADDRESS = /^([A-Za-z0-9.-]{1,100}|\[[0-9a-fA-F:]+\]):(\d{2,5})$/;
const DIGITS = /^\d{6}$/;

function createPairing({ getSync, send = () => {}, timeoutMs = 120000, settleMs = 5000, peerRole = () => undefined } = {}) {
  let st = { stage: 'idle' };
  let waiter = null; let epoch = 0;
  const set = (p) => { st = p; send('pairing:state', st); return st; };
  const ask = () => new Promise((resolve, reject) => { waiter = { resolve, reject }; });
  const drop = (why) => { if (waiter) { const w = waiter; waiter = null; w.reject(new Error(why)); } };
  const fail = (e, mine) => { if (mine === epoch) set({ stage: 'failed', message: /mismatch|declin/i.test(String(e && e.message)) ? 'The codes did not match, so nothing was paired.' : String((e && e.message) || e).slice(0, 160) }); };

  const peerIds = (svc) => new Set(svc.listPeers().map((p) => p.id));
  async function settle(svc, before, mine) {          // the other side finishes a moment after our confirm
    const end = Date.now() + settleMs;
    while (Date.now() < end && mine === epoch) {
      const fresh = svc.listPeers().find((p) => !before.has(p.id));
      if (fresh) return set({ stage: 'done', name: fresh.name });
      await new Promise((r) => setTimeout(r, 50));
    }
    if (mine === epoch) set({ stage: 'failed', message: 'The codes did not match, or the other device stopped, so nothing was paired.' });
    return st;
  }

  return {
    state: () => st,
    /** This device waits to be paired: shows its address and its 6 digits. */
    async host() {
      this.cancel(); const mine = ++epoch;
      const svc = getSync(); svc.enable();
      let port = svc.port; try { if (!port) port = await svc.start(); } catch (e) { return set({ stage: 'failed', message: e.message === 'tailscale_not_running' ? 'Tailscale is not running. Start it, or turn on LAN mode in Settings > Devices.' : String(e.message) }); }
      const a = svc._address(); const address = a ? `${a.address}:${a.port}` : String(port);
      const before = peerIds(svc);
      set({ stage: 'waiting', role: 'host', address });
      let code = '';
      svc.openPairing({
        timeoutMs, peerRole: peerRole() === 'hub' ? 'hub' : 'satellite', // the role this PC's setup profile gives the other device

        onCode: (c) => { code = c; if (mine === epoch) set({ stage: 'show', role: 'host', code: c, address }); },
        approve: async ({ peerName }) => {
          if (mine !== epoch) throw new Error('declined');
          set({ stage: 'confirm', role: 'host', code, peerName, address });
          const typed = await ask();
          set({ stage: 'checking', role: 'host' });
          settle(svc, before, mine);
          return typed;
        },
      });
      return st;
    },
    /** This device connects to another one ("host:port" shown on that screen). */
    async join(address) {
      this.cancel(); const mine = ++epoch;
      const m = ADDRESS.exec(String(address || '').trim());
      if (!m) return set({ stage: 'failed', message: 'Type the address exactly as the other device shows it, for example 100.64.0.2:47821.' });
      const svc = getSync(); svc.enable(); const before = peerIds(svc);
      set({ stage: 'waiting', role: 'join' });
      svc.pairWith({
        host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]), timeoutMs, peerRole: peerRole() === 'hub' ? 'hub' : 'satellite',
        onCode: (c) => { if (mine === epoch) set({ stage: 'show', role: 'join', code: c, ask: true }); },
        promptCode: async () => { const typed = await ask(); set({ stage: 'checking', role: 'join' }); return typed; },
      }).then((r) => { if (mine === epoch) set({ stage: 'done', name: r.name }); }, (e) => fail(e, mine));
      return st;
    },
    /** The digits the person read off the OTHER screen. Wrong length is refused here without ending the attempt. */
    confirm(digits) {
      const d = String(digits || '').replace(/\s+/g, '');
      if (!DIGITS.test(d)) throw new Error('Type all 6 digits.');
      if (!waiter) throw new Error('There is nothing to confirm right now.');
      const w = waiter; waiter = null; w.resolve(d);
      return { ok: true };
    },
    cancel() {
      epoch++; drop('declined');
      try { const s = getSync(); s.closePairing(); } catch { /* sync not created yet */ }
      return set({ stage: 'idle' });
    },
  };
}
module.exports = { createPairing, ADDRESS };
