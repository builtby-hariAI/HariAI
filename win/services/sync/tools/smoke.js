// Built by Hari - MIT License
'use strict';
// Real-tailnet smoke test (NOT a unit test): node services/sync/tools/smoke.js
// If Tailscale is up, starts the sync listener bound to this machine's 100.x address for 30 seconds,
// proves it is NOT reachable on 127.0.0.1, prints how to pair from another device, then stops.
// It uses a throwaway data folder, so nothing of yours is touched. Pairing needs a human: the code
// is shown here and you must type y to approve (no input = declined).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const readline = require('node:readline');
const { createSyncService } = require('..');
const ts = require('../tailscale');

const SECONDS = Number(process.env.SMOKE_SECONDS) || 30;
const tryConnect = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: 2000 });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.once('timeout', () => { s.destroy(); resolve(false); });
});

(async () => {
  let st;
  try { st = await ts.getStatus(); } catch { st = null; }
  if (!st || !st.running || !st.self) {
    console.log('Tailscale is not running here, so there is nothing to bind to. Start Tailscale and run again.');
    process.exit(0);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-smoke-'));
  fs.mkdirSync(path.join(dir, 'notes'));
  const svc = createSyncService({ dataDir: path.join(dir, 'data'), deviceName: 'smoke-test', memoryPath: path.join(dir, 'memory.md'),
    notesDir: path.join(dir, 'notes'), enabled: true });
  const port = await svc.start();
  console.log(`Listening on ${st.self.ip}:${port} (Tailscale address only) for ${SECONDS}s.`);
  console.log(`Reachable via 127.0.0.1? ${await tryConnect('127.0.0.1', port) ? 'YES (bad)' : 'no (good)'}`);
  console.log(`Reachable via ${st.self.ip}? ${await tryConnect(st.self.ip, port) ? 'yes (good)' : 'NO (bad)'}`);
  console.log(`Check with:  netstat -ano | findstr :${port}`);
  console.log(`\nTo pair from another device on your tailnet: open HariAI > Settings > Devices, choose "Pair", enter ${st.self.ip} and port ${port}.`);
  console.log('A 6-digit code appears here; type it on the other device, then answer y below.');
  svc.openPairing({ peerRole: 'satellite',
    timeoutMs: SECONDS * 1000,
    onCode: (code) => console.log(`\nPairing code: ${code}`),
    approve: ({ peerName }) => new Promise((resolve) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const t = setTimeout(() => { rl.close(); resolve(false); }, 20000);
      rl.question(`Approve pairing with "${peerName}"? (y/N) `, (a) => { clearTimeout(t); rl.close(); resolve(/^y/i.test(a)); });
    }),
  });
  await new Promise((r) => setTimeout(r, SECONDS * 1000));
  await svc.stop();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('\nStopped. Temporary data removed.');
  process.exit(0);
})().catch((e) => { console.error('smoke failed:', e.message); process.exit(1); });
