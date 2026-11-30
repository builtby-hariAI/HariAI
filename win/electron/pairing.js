// Built by Hari - MIT License
'use strict';
// Window-facing pairing: the ONE commit-then-reveal flow for every kind of device.
// BOTH screens show the same 6 digits. Each person types the digits they read off the OTHER screen and confirms; "yes" alone can never pair.
//   kind 'pc'    another PC or Mac that runs HariAI sync (services/sync: host() waits, join(address) connects)
//   kind 'phone' a phone or iPad that pairs with this PC's home brain (services/brain/control: host('phone') opens the window; the phone
//                does commit/reveal/confirm over HTTP, the person here types the digits the phone shows)
//   kind 'hub'   this PC connects to a hub's home brain (services/hubclient: join(address, 'hub'))
// States sent to the window ('pairing:state'): idle | waiting | show | confirm | checking | done | failed.
// `ask: true` on a state means the window should show the "type the digits from the other screen" box.

const ADDRESS = /^([A-Za-z0-9.-]{1,100}|\[[0-9a-fA-F:]+\]):(\d{2,5})$/;
const DIGITS = /^\d{6}$/;
const HUB_PORT = 47822;

/**
 * @param {object} o
 * @param {()=>object} o.getSync  the sync service (kind 'pc')
 * @param {{ensure:()=>Promise<{address:string}>, open:Function, close:Function, list:()=>{id:string,name:string}[]}} [o.phone]  hub control window (kind 'phone')
 * @param {{pair:Function}} [o.hub]  hub client (kind 'hub'): pair({host, port, onCode, promptCode}) -> {name?}
 */
function createPairing({ getSync, send = () => {}, timeoutMs = 120000, settleMs = 5000, peerRole = () => undefined, phone = null, hub = null } = {}) {
  let st = { stage: 'idle' };
  let waiter = null; let epoch = 0; let early = null; let timer = null;
  const set = (p) => { st = p; send('pairing:state', st); return st; };
  const ask = () => new Promise((resolve, reject) => { waiter = { resolve, reject }; });
  const drop = (why) => {
    early = null;
    if (timer) { clearTimeout(timer); timer = null; }
    if (waiter) { const w = waiter; waiter = null; w.reject(new Error(why)); }
  };
  const fail = (e, mine) => {
    if (mine !== epoch) return;
    const why = String((e && (e.code || e.message)) || e);
    set({ stage: 'failed', message: /mismatch|declin|bad_code/i.test(why) ? 'The codes did not match, so nothing was paired.' : String((e && e.message) || e).slice(0, 160) });
  };

  const peerIds = (svc) => new Set(svc.listPeers().map((p) => p.id));
  async function settle(svc, before, mine) {          // the other side finishes a moment after our confirm
    const end = Date.now() + settleMs;
    while (Date.now() < end && mine === epoch) {
      const fresh = svc.listPeers().find((p) => !before.has(p.id));
      if (fresh) return set({ stage: 'done', kind: 'pc', name: fresh.name });
      await new Promise((r) => setTimeout(r, 50));
    }
    if (mine === epoch) set({ stage: 'failed', message: 'The codes did not match, or the other device stopped, so nothing was paired.' });
    return st;
  }

  const self = {
    state: () => st,

    /** Wait to be paired. kind 'phone' (a phone or iPad) opens the home brain's pairing window; otherwise another PC connects over sync. */
    async host(kind) {
      if (kind === 'phone') return self.hostPhone();
      self.cancel(); const mine = ++epoch;
      const svc = getSync(); svc.enable();
      let port = svc.port; try { if (!port) port = await svc.start(); } catch (e) { return set({ stage: 'failed', message: e.message === 'tailscale_not_running' ? 'Tailscale is not running. Start it, or turn on LAN mode in Settings > Devices.' : String(e.message) }); }
      const a = svc._address(); const address = a ? `${a.address}:${a.port}` : String(port);
      const before = peerIds(svc);
      set({ stage: 'waiting', role: 'host', kind: 'pc', address });
      let code = '';
      svc.openPairing({
        timeoutMs, peerRole: peerRole() === 'hub' ? 'hub' : 'satellite', // the role this PC's setup profile gives the other device
        onCode: (c) => { code = c; if (mine === epoch) set({ stage: 'show', role: 'host', kind: 'pc', code: c, address }); },
        approve: async ({ peerName }) => {
          if (mine !== epoch) throw new Error('declined');
          set({ stage: 'confirm', role: 'host', kind: 'pc', code, peerName, address, ask: true });
          const typed = await ask();
          set({ stage: 'checking', role: 'host', kind: 'pc' });
          settle(svc, before, mine);
          return typed;
        },
      });
      return st;
    },

    /** A phone or iPad pairs with this PC's home brain (home brain must be on). The window stays open for timeoutMs. */
    async hostPhone() {
      self.cancel(); const mine = ++epoch;
      if (!phone) return set({ stage: 'failed', message: 'Pairing phones is not available here.' });
      let address;
      try { address = (await phone.ensure()).address; } catch (e) { return set({ stage: 'failed', message: String((e && e.message) || e).slice(0, 160) }); }
      if (mine !== epoch) return st;
      const before = new Set(phone.list().map((d) => d.id));
      set({ stage: 'waiting', role: 'host', kind: 'phone', address });
      let code = '';
      timer = setTimeout(() => {
        timer = null;
        if (mine === epoch && ['waiting', 'show', 'confirm'].includes(st.stage)) {
          try { phone.close(); } catch { /* closed */ }
          drop('declined');
          set({ stage: 'failed', message: 'Nobody finished pairing in time. Start again when the phone is ready.' });
        }
      }, timeoutMs);
      if (timer.unref) timer.unref();
      phone.open({
        ttlMs: timeoutMs,
        onCode: (c) => { code = c; if (mine === epoch) set({ stage: 'show', role: 'host', kind: 'phone', code: c, address, ask: true }); },
        approve: async () => {                       // the phone has sent the digits it was given; now the person here types the phone's
          if (mine !== epoch) throw new Error('declined');
          let typed;
          if (early) { typed = early; early = null; } else { set({ stage: 'confirm', role: 'host', kind: 'phone', code, address, ask: true }); typed = await ask(); }
          set({ stage: 'checking', role: 'host', kind: 'phone' });
          (async () => {                             // the phone finishes a moment after this answer
            const end = Date.now() + settleMs;
            while (Date.now() < end && mine === epoch) {
              const fresh = phone.list().find((d) => !before.has(d.id));
              if (fresh) { if (timer) { clearTimeout(timer); timer = null; } return set({ stage: 'done', kind: 'phone', name: fresh.name }); }
              await new Promise((r) => setTimeout(r, 50));
            }
            if (mine === epoch) set({ stage: 'failed', message: 'The codes did not match, or the phone stopped, so nothing was paired.' });
          })();
          return typed;
        },
      });
      return st;
    },

    /** This device connects to another one ("host:port" shown on that screen). kind 'hub': connect to a hub's home brain. */
    async join(address, kind) {
      self.cancel(); const mine = ++epoch;
      if (kind === 'hub') return self.joinHub(address, mine);
      const m = ADDRESS.exec(String(address || '').trim());
      if (!m) return set({ stage: 'failed', message: 'Type the address exactly as the other device shows it, for example 100.64.0.2:47821.' });
      const svc = getSync(); svc.enable();
      set({ stage: 'waiting', role: 'join', kind: 'pc' });
      svc.pairWith({
        host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]), timeoutMs, peerRole: peerRole() === 'hub' ? 'hub' : 'satellite',
        onCode: (c) => { if (mine === epoch) set({ stage: 'show', role: 'join', kind: 'pc', code: c, ask: true }); },
        promptCode: async () => { const typed = await ask(); set({ stage: 'checking', role: 'join', kind: 'pc' }); return typed; },
      }).then((r) => { if (mine === epoch) set({ stage: 'done', kind: 'pc', name: r.name }); }, (e) => fail(e, mine));
      return st;
    },

    async joinHub(address, mine) {
      if (!hub) return set({ stage: 'failed', message: 'Connecting to a hub is not available here.' });
      const raw = String(address || '').trim();
      const m = ADDRESS.exec(/:\d+$/.test(raw) ? raw : `${raw}:${HUB_PORT}`);
      if (!m) return set({ stage: 'failed', message: 'Type the hub address exactly as it is shown, for example 100.64.0.2.' });
      set({ stage: 'waiting', role: 'join', kind: 'hub' });
      hub.pair({
        host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]),
        onCode: (c) => { if (mine === epoch) set({ stage: 'show', role: 'join', kind: 'hub', code: c, ask: true }); },
        promptCode: async () => { const typed = await ask(); set({ stage: 'checking', role: 'join', kind: 'hub' }); return typed; },
      }).then((r) => { if (mine === epoch) set({ stage: 'done', kind: 'hub', name: (r && r.name) || 'hub' }); }, (e) => fail(e, mine));
      return st;
    },

    /** The digits the person read off the OTHER screen. Wrong length is refused here without ending the attempt. */
    confirm(digits) {
      const d = String(digits || '').replace(/\s+/g, '');
      if (!DIGITS.test(d)) throw new Error('Type all 6 digits.');
      if (!waiter) {
        // A phone sends its digits only after the person types ours on it, so the person here may be ready first: keep the digits for then.
        if (st.kind === 'phone' && st.stage === 'show') { early = d; return { ok: true }; }
        throw new Error('There is nothing to confirm right now.');
      }
      const w = waiter; waiter = null; w.resolve(d);
      return { ok: true };
    },

    cancel() {
      epoch++; drop('declined');
      try { const s = getSync(); s.closePairing(); } catch { /* sync not created yet */ }
      try { if (phone) phone.close(); } catch { /* not running */ }
      return set({ stage: 'idle' });
    },
  };
  return self;
}
module.exports = { createPairing, ADDRESS, HUB_PORT };
