// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, listBindTargets, windowsPublicInterfaces } = require('../src/interfaces');

const v4 = (address) => ({ family: 'IPv4', address, netmask: '255.255.255.0', internal: false });

test('classify', () => {
  assert.equal(classify('192.168.1.5'), 'private');
  assert.equal(classify('10.0.0.2'), 'private');
  assert.equal(classify('172.20.1.1'), 'private');
  assert.equal(classify('172.32.0.1'), null);
  assert.equal(classify('100.101.2.3'), 'tailscale');
  assert.equal(classify('100.50.1.1'), null);
  assert.equal(classify('8.8.8.8'), null);
  assert.equal(classify('127.0.0.1'), 'loopback');
});

test('bind targets: private + tailscale only, Public-profile LAN skipped, never global', () => {
  const interfaces = { 'Wi-Fi': [v4('192.168.1.5')], Ethernet: [v4('10.1.1.1')], Tailscale: [v4('100.100.1.1')], Wan: [v4('203.0.113.9')], lo: [v4('127.0.0.1')], v6: [{ family: 'IPv6', address: 'fe80::1' }] };
  const t = listBindTargets({ interfaces, publicNames: new Set(['Wi-Fi', 'Tailscale']) });
  assert.deepEqual(t.map((x) => x.address).sort(), ['10.1.1.1', '100.100.1.1']);
});

test('windowsPublicInterfaces parses PowerShell JSON; empty off Windows or on error', async () => {
  const exec = async () => JSON.stringify([{ InterfaceAlias: 'Wi-Fi', NetworkCategory: 0 }, { InterfaceAlias: 'Ethernet', NetworkCategory: 1 }]);
  assert.deepEqual([...await windowsPublicInterfaces({ exec, platform: 'win32' })], ['Wi-Fi']);
  assert.equal((await windowsPublicInterfaces({ exec, platform: 'linux' })).size, 0);
  assert.equal((await windowsPublicInterfaces({ exec: async () => { throw new Error('x'); }, platform: 'win32' })).size, 0);
});
