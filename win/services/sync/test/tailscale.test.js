// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getStatus, parseStatus, isTailscaleIp } = require('../tailscale');
const { createSyncService } = require('..');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'tailscale-status.json'), 'utf8');
const fakeExec = async (bin, args) => {
  assert.deepEqual(args, ['status', '--json']);
  return fixture;
};

test('tailscale ip range check (100.64.0.0/10)', () => {
  assert.equal(isTailscaleIp('100.64.0.1'), true);
  assert.equal(isTailscaleIp('100.127.255.254'), true);
  assert.equal(isTailscaleIp('100.128.0.1'), false);
  assert.equal(isTailscaleIp('100.63.0.1'), false);
  assert.equal(isTailscaleIp('192.168.1.5'), false);
  assert.equal(isTailscaleIp('0.0.0.0'), false);
});

test('status parsing keeps only my own, online devices with a tailnet IPv4', async () => {
  const st = await getStatus({ exec: fakeExec, candidates: ['tailscale'] });
  assert.equal(st.running, true);
  assert.deepEqual(st.self, { name: 'desk-pc', dnsName: 'desk-pc.tailnet-example.ts.net', ip: '100.101.102.103' });
  assert.deepEqual(st.peers.map((p) => [p.name, p.ip]), [['macbook', '100.101.102.104']]); // not offline, other-user or non-100.x
});

test('status parsing handles stopped/logged-out tailscale', () => {
  assert.equal(parseStatus({ BackendState: 'Stopped', Self: { UserID: 1, TailscaleIPs: [] } }).self, null);
  assert.equal(parseStatus(null).running, false);
});

test('missing tailscale CLI is reported, trying every candidate path', async () => {
  const tried = [];
  await assert.rejects(getStatus({ exec: async (b) => { tried.push(b); throw new Error('ENOENT'); }, candidates: ['a', 'b'] }), /tailscale_unavailable/);
  assert.deepEqual(tried, ['a', 'b']);
});

function svcWith(extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-ts-'));
  return createSyncService({ dataDir: path.join(dir, 'd'), memoryPath: path.join(dir, 'memory.md'), notesDir: dir, enabled: true, ...extra });
}

test('listener binds ONLY to the tailscale IP, on the fixed default port', async () => {
  const listened = [];
  const svc = svcWith({
    tailscale: { exec: fakeExec, candidates: ['tailscale'] },
    createServer: () => ({ once() {}, listen(p, h, cb) { listened.push([p, h]); this.address = () => ({ port: p }); cb(); }, close(cb) { cb(); } }),
  });
  await svc.start();
  assert.deepEqual(listened, [[47821, '100.101.102.103']]);
  assert.ok(!listened.some(([, h]) => h === '0.0.0.0' || h === '::'));
  assert.deepEqual((await svc.listTailnetPeers()).map((p) => p.name), ['macbook']);
});

test('refuses to start when tailscale is unavailable or not running (no silent fallback to all interfaces)', async () => {
  const down = svcWith({ tailscale: { exec: async () => { throw new Error('nope'); }, candidates: ['t'] } });
  await assert.rejects(down.start(), /tailscale_unavailable/);
  const stopped = svcWith({ tailscale: { exec: async () => JSON.stringify({ BackendState: 'Stopped', Self: { UserID: 1, TailscaleIPs: [] } }), candidates: ['t'] } });
  await assert.rejects(stopped.start(), /tailscale_not_running/);
});

test('LAN discovery is off by default', () => {
  const svc = svcWith({ host: '127.0.0.1' });
  assert.throws(() => svc.scan(10), /lan_discovery_off/);
  assert.throws(() => svc.announce(), /lan_discovery_off/);
});
