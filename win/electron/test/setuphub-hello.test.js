// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSetupHub } = require('../setuphub');

const peers = ['mac', 'nas', 'phone', 'quiet'].map((n, i) => ({ name: n, dnsName: n + '.tail1.ts.net', ip: '100.64.0.' + (i + 1) }));
const svc = { listPeers: () => [], listTailnetPeers: async () => peers };
const answers = { '100.64.0.1': { role: 'hub', name: 'Mac mini', pairing: 'open' }, '100.64.0.2': { role: 'satellite', name: 'nas', pairing: 'closed' } };
const probe = async (h) => answers[h] || null;

test('discover: lists only tailnet peers that answer hello, marks hubs', async () => {
  const hub = createSetupHub({ getSync: () => svc, probe });
  const out = await hub.discover();
  assert.deepEqual(out.map((p) => [p.name, p.role]), [['Mac mini', 'hub'], ['nas', 'satellite']]);
});
test('discover: nobody answers means an empty list', async () => {
  assert.deepEqual(await createSetupHub({ getSync: () => svc, probe: async () => null }).discover(), []);
});
test('addAddress: tailnet range enforced, LAN only with fallback, non-hub refused', async () => {
  let lan = false;
  const hub = createSetupHub({ getSync: () => svc, probe, lanFallback: () => lan });
  await assert.rejects(hub.addAddress('8.8.8.8'), { code: 'address_not_allowed' });
  await assert.rejects(hub.addAddress('192.168.1.5'), { code: 'address_not_allowed' });
  lan = true;
  assert.equal((await hub.addAddress('192.168.1.5')).lanAddress, '192.168.1.5');
  assert.equal((await hub.addAddress('100.64.0.1')).name, 'Mac mini');
  await assert.rejects(hub.addAddress('100.64.0.2'), { code: 'address_not_hub' });
  assert.equal((await hub.addAddress('100.64.0.9')).role, 'hub'); // silent (older build): trust what the person typed
});
