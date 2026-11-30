// Built by Hari - MIT License
'use strict';
// Two in-process peers (real HTTPS on loopback) sending files to each other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNearby } = require('../src');

function peer(name, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nearby-${name}-`));
  const incoming = [];
  const n = createNearby({
    name, downloadsDir: path.join(dir, 'in'), multicast: false, tailscale: false, bindAddresses: ['127.0.0.1'], port: 0, pin: false,
    onIncoming: (offer) => { incoming.push(offer); return true; }, ...extra,
  });
  return { n, dir, incoming };
}

test('two peers exchange files in both directions with progress and accept hook', async () => {
  const a = peer('Alice'); const b = peer('Bob');
  try {
    const sa = await a.n.start(); const sb = await b.n.start();
    const progress = [];
    a.n.on('progress', (p) => progress.push(p));
    const bAsSeenByA = await a.n.addPeerByAddress(`127.0.0.1:${sb.port}`);
    assert.equal(bAsSeenByA.alias, 'Bob');
    assert.equal(bAsSeenByA.fingerprint, b.n.fingerprint);

    const f1 = path.join(a.dir, 'hello.txt'); fs.writeFileSync(f1, 'hello from alice');
    const big = path.join(a.dir, 'big.bin'); fs.writeFileSync(big, Buffer.alloc(3 * 1024 * 1024, 42));
    const r = await a.n.send([f1, big, { name: 'mem.txt', data: Buffer.from('in memory') }], bAsSeenByA);
    assert.deepEqual(r.sent.sort(), ['big.bin', 'hello.txt', 'mem.txt']);
    assert.equal(fs.readFileSync(path.join(b.dir, 'in', 'hello.txt'), 'utf8'), 'hello from alice');
    assert.equal(fs.statSync(path.join(b.dir, 'in', 'big.bin')).size, 3 * 1024 * 1024);
    assert.equal(fs.readFileSync(path.join(b.dir, 'in', 'mem.txt'), 'utf8'), 'in memory');
    assert.equal(b.incoming[0].from.alias, 'Alice');
    assert.equal(b.incoming[0].files.length, 3);
    assert.ok(progress.some((p) => p.bytes === p.total && p.fileName === 'big.bin'));
    assert.deepEqual(fs.readdirSync(path.join(b.dir, 'in')).filter((f) => f.endsWith('.part')), []);

    // and back: Bob -> Alice (Alice learned about Bob's session via the prepare-upload info; add her by address too)
    const aAsSeenByB = await b.n.addPeerByAddress(`127.0.0.1:${sa.port}`);
    const f2 = path.join(b.dir, 'reply.txt'); fs.writeFileSync(f2, 'hi alice, from bob');
    await b.n.send([f2], aAsSeenByB);
    assert.equal(fs.readFileSync(path.join(a.dir, 'in', 'reply.txt'), 'utf8'), 'hi alice, from bob');

    // same name again is not overwritten
    await a.n.send([f1], bAsSeenByA);
    assert.equal(fs.readFileSync(path.join(b.dir, 'in', 'hello (2).txt'), 'utf8'), 'hello from alice');
  } finally { a.n.stop(); b.n.stop(); fs.rmSync(a.dir, { recursive: true, force: true }); fs.rmSync(b.dir, { recursive: true, force: true }); }
});

test('declined transfer rejects on the sender with code "rejected"', async () => {
  const a = peer('A2'); const b = peer('B2', { onIncoming: () => false });
  try {
    await a.n.start(); const sb = await b.n.start();
    const p = await a.n.addPeerByAddress(`127.0.0.1:${sb.port}`);
    await assert.rejects(a.n.send([{ name: 'x.txt', data: Buffer.from('x') }], p), (e) => e.code === 'rejected');
    assert.deepEqual(fs.existsSync(path.join(b.dir, 'in')) ? fs.readdirSync(path.join(b.dir, 'in')) : [], []);
  } finally { a.n.stop(); b.n.stop(); fs.rmSync(a.dir, { recursive: true, force: true }); fs.rmSync(b.dir, { recursive: true, force: true }); }
});

test('PIN end to end: sender needs the right PIN', async () => {
  const a = peer('A3'); const b = peer('B3', { pin: '4321' });
  try {
    await a.n.start(); const sb = await b.n.start();
    const p = await a.n.addPeerByAddress(`127.0.0.1:${sb.port}`);
    const item = [{ name: 'p.txt', data: Buffer.from('p') }];
    await assert.rejects(a.n.send(item, p), (e) => e.code === 'pin_required_or_invalid');
    await a.n.send(item, p, { pin: '4321' });
    assert.equal(fs.readFileSync(path.join(b.dir, 'in', 'p.txt'), 'utf8'), 'p');
  } finally { a.n.stop(); b.n.stop(); fs.rmSync(a.dir, { recursive: true, force: true }); fs.rmSync(b.dir, { recursive: true, force: true }); }
});

test('sender cancel (AbortSignal) while the receiver is still deciding leaves nothing behind', async () => {
  let release;
  const a = peer('A4'); const b = peer('B4', { onIncoming: () => new Promise((r) => { release = r; }) });
  try {
    await a.n.start(); const sb = await b.n.start();
    const p = await a.n.addPeerByAddress(`127.0.0.1:${sb.port}`);
    const ac = new AbortController();
    const sending = a.n.send([{ name: 'c.txt', data: Buffer.from('c') }], p, { signal: ac.signal }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 300));
    ac.abort();
    const err = await sending;
    assert.ok(err instanceof Error);
    release(true);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!fs.existsSync(path.join(b.dir, 'in')) || fs.readdirSync(path.join(b.dir, 'in')).length === 0);
    // receiver is free for a new session
    await a.n.send([{ name: 'd.txt', data: Buffer.from('d') }], p).catch(() => {});
  } finally { a.n.stop(); b.n.stop(); fs.rmSync(a.dir, { recursive: true, force: true }); fs.rmSync(b.dir, { recursive: true, force: true }); }
});
