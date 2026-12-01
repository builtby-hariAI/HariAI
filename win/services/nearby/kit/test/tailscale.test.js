// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('../src/tailscale');
const { createNearby } = require('../src');

const STATUS = {
  BackendState: 'Running',
  Self: { HostName: 'pc', UserID: 1, TailscaleIPs: ['100.64.0.1'] },
  Peer: {
    a: { HostName: 'mac', UserID: 1, Online: true, TailscaleIPs: ['100.64.0.2'], OS: 'macOS', DNSName: 'mac.t.ts.net.' },
    b: { HostName: 'friend', UserID: 2, Online: true, TailscaleIPs: ['100.64.0.3'] },
    c: { HostName: 'off', UserID: 1, Online: false, TailscaleIPs: ['100.64.0.4'] },
  },
};

test('parseStatus keeps own online peers only', () => {
  const s = ts.parseStatus(STATUS);
  assert.deepEqual(s.peers.map((p) => p.name), ['mac']);
  assert.equal(s.self.ip, '100.64.0.1');
});

test('taildropSend builds `file cp` args and rejects odd targets', async () => {
  const calls = [];
  await ts.taildropSend(['C:\\a.txt'], 'mac', { exec: async (f, a) => { calls.push(a); return ''; }, candidates: ['tailscale'] });
  assert.deepEqual(calls[0], ['file', 'cp', '--', 'C:\\a.txt', 'mac:']);
  await assert.rejects(ts.taildropSend(['a'], 'mac; rm -rf', { exec: async () => '', candidates: ['t'] }), /bad_target/);
});

test('missing tailscale gives tailscale_unavailable', async () => {
  const exec = async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); };
  await assert.rejects(ts.getStatus({ exec, candidates: ['a', 'b'] }), /tailscale_unavailable/);
});

test('Taildrop receive goes through the accept hook and safe names', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-td-'));
  try {
    const exec = async (f, args) => {
      if (args[0] === 'file' && args[1] === 'get') {
        fs.writeFileSync(path.join(args[3], 'keep.txt'), 'hi');
        fs.writeFileSync(path.join(args[3], 'drop.txt'), 'no');
      }
      return '';
    };
    const n = createNearby({ name: 'T', downloadsDir: d, exec, tailscaleCandidates: ['tailscale'], onIncoming: (offer) => offer.files.filter((f) => f.name === 'keep.txt').map((f) => f.id) });
    const saved = await n.checkTaildrop();
    assert.deepEqual(saved.map((p) => path.basename(p)), ['keep.txt']);
    assert.equal(fs.readFileSync(saved[0], 'utf8'), 'hi');
    assert.ok(!fs.existsSync(path.join(d, '.taildrop-staging', 'drop.txt')));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('device list merges tailscale peers', async () => {
  const exec = async () => JSON.stringify(STATUS);
  const n = createNearby({ name: 'T', downloadsDir: os.tmpdir(), exec, tailscaleCandidates: ['tailscale'], multicast: false, probeTailscalePeers: false, bindAddresses: ['127.0.0.1'], port: 0 });
  await n.start();
  await n.refreshPeers();
  const l = n.listPeers();
  assert.ok(l.some((p) => p.alias === 'mac' && p.transports.includes('taildrop')));
  n.stop();
});

function dropExec(files, counter) {
  return async (f, args) => {
    if (args[0] === 'file' && args[1] === 'get') {
      if (counter) counter.gets++;
      for (const n of files) fs.writeFileSync(path.join(args[3], n), 'data:' + n);
    }
    return '';
  };
}

test('Taildrop with NO onIncoming hook keeps every file (nothing deleted, nothing auto-saved) and asks', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-td0-'));
  try {
    const n = createNearby({ name: 'T', downloadsDir: d, exec: dropExec(['a.txt', 'b.txt']), tailscaleCandidates: ['tailscale'] });
    const asked = [];
    n.on('taildrop-pending', (e) => asked.push(e.files.map((f) => f.name)));
    assert.deepEqual(await n.checkTaildrop(), []);
    assert.deepEqual(asked, [['a.txt', 'b.txt']]);
    const staging = path.join(d, '.taildrop-staging');
    assert.deepEqual(fs.readdirSync(staging).sort(), ['a.txt', 'b.txt']); // still there
    assert.deepEqual(n.pendingTaildrop().sort(), ['a.txt', 'b.txt']);
    assert.deepEqual(await n.checkTaildrop(), []); // does not re-fetch or re-ask while pending
    assert.equal(asked.length, 1);
    const saved = await n.acceptTaildrop(['a.txt']);
    assert.deepEqual(saved.map((p) => path.basename(p)), ['a.txt']);
    assert.equal(fs.readFileSync(saved[0], 'utf8'), 'data:a.txt');
    assert.deepEqual(n.discardTaildrop(), ['b.txt']);
    assert.deepEqual(n.pendingTaildrop(), []);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('Taildrop: a hook that throws keeps the files', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-td1-'));
  try {
    const n = createNearby({ name: 'T', downloadsDir: d, exec: dropExec(['a.txt']), tailscaleCandidates: ['tailscale'], onIncoming: () => { throw new Error('ui crashed'); } });
    assert.deepEqual(await n.checkTaildrop(), []);
    assert.ok(fs.existsSync(path.join(d, '.taildrop-staging', 'a.txt')));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('Taildrop polling is single-flight: overlapping polls do not re-prompt or re-fetch', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-td2-'));
  try {
    const counter = { gets: 0 }; let prompts = 0; let release;
    const gate = new Promise((r) => { release = r; });
    const n = createNearby({ name: 'T', downloadsDir: d, exec: dropExec(['a.txt'], counter), tailscaleCandidates: ['tailscale'], onIncoming: async (offer) => { prompts++; await gate; return offer.files.map((f) => f.id); } });
    const first = n.checkTaildrop();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(await n.checkTaildrop(), []); // re-entrant call returns at once
    assert.deepEqual(await n.checkTaildrop(), []);
    release();
    const saved = await first;
    assert.equal(prompts, 1); assert.equal(counter.gets, 1);
    assert.equal(saved.length, 1);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('Taildrop save never overwrites an existing file of the same name', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-td3-'));
  try {
    fs.writeFileSync(path.join(d, 'a.txt'), 'mine');
    const n = createNearby({ name: 'T', downloadsDir: d, exec: dropExec(['a.txt']), tailscaleCandidates: ['tailscale'], onIncoming: () => true });
    const saved = await n.checkTaildrop();
    assert.equal(fs.readFileSync(path.join(d, 'a.txt'), 'utf8'), 'mine');
    assert.equal(path.basename(saved[0]), 'a (2).txt');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
