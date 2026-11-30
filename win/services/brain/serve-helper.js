// Built by Hari - MIT License
'use strict';
// Prints the exact `tailscale serve` command that gives the phone page a real HTTPS address
// (browsers only allow the microphone on HTTPS). Run: node serve-helper.js [port]
// It only READS `tailscale status --json`; it never changes anything.
const ts = require('../sync/tailscale');

const DEFAULT_BRAIN_PORT = 47822;

function buildServeCommands({ ip, dnsName, port = DEFAULT_BRAIN_PORT }) {
  if (!ip) throw new Error('no_tailscale_ip');
  return {
    start: `tailscale serve --bg --https=443 http://${ip}:${port}`,
    status: 'tailscale serve status',
    stop: 'tailscale serve --https=443 off',
    url: dnsName ? `https://${dnsName}/` : null,
  };
}

async function describe(opts = {}) {
  const st = await ts.getStatus(opts.tailscale || {});
  if (!st.running || !st.self) throw new Error('tailscale_not_running');
  return buildServeCommands({ ip: st.self.ip, dnsName: st.self.dnsName, port: opts.port });
}

module.exports = { buildServeCommands, describe, DEFAULT_BRAIN_PORT };

if (require.main === module) {
  describe({ port: Number(process.argv[2]) || DEFAULT_BRAIN_PORT }).then((c) => {
    console.log('1. In HariAI Settings > Devices, turn on "Home brain" (HariAI must stay open).');
    console.log('2. Run this once in a terminal:\n\n   ' + c.start + '\n');
    console.log('3. On the phone (on the same tailnet), open: ' + (c.url || '(HTTPS must be enabled in the Tailscale admin console first)'));
    console.log('\nCheck: ' + c.status + '\nTurn off: ' + c.stop);
  }).catch((e) => { console.error('Cannot read Tailscale (' + e.message + '). Start Tailscale and sign in, then try again.'); process.exit(1); });
}
