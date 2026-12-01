// Built by Hari - MIT License
'use strict';
// The agent's real send_file / list_devices tools (ai/core) wired to the real service, receiver on loopback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setup } = require('../../../ai/core/test/helpers/fixtures');
const { createNearbyService } = require('..');

const LO = { lo: [{ address: '127.0.0.1', family: 'IPv4' }] };
const mk = (name, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hari-nba-${name}-`));
  const svc = createNearbyService({ userDataDir: path.join(dir, 'd'), deviceName: name, downloadsDir: path.join(dir, 'Nearby'), askTimeoutMs: 3000, interfaces: LO, includeLoopback: true, platform: 'linux',
    kitOptions: { multicast: false, tailscale: false, port: 0, ...extra }});
  return { svc, dir, dl: path.join(dir, 'Nearby') };
};

test('send_file: the tool waits for the confirm card; "no" sends nothing, "yes" sends and the receiver still asks', async () => {
  const me = mk('HariAI-Win'); const phone = mk('Hari Phone', { pin: false });
  const cards = [];
  // The engine's own confirm card (names, sizes, device) comes first; the service then sends without a second question.
  const t = setup({ nearby: me.svc.confirmedAgent, confirmSend: async (info) => { cards.push(info); return cards.length > 1; } });
  try {
    const sb = await phone.svc.setEnabled(true); await me.svc.setEnabled(true);
    await me.svc.addAddress(`127.0.0.1:${sb.port}`);
    phone.svc.on((e) => { if (e.type === 'ask' && e.ask.kind === 'incoming') setImmediate(() => phone.svc.answer(e.ask.id, true)); });
    const f = path.join(t.home, 'photo.jpg'); fs.writeFileSync(f, 'img');

    const d = await t.engine.toolbox.call('list_devices', {});
    assert.deepEqual(d.result.devices.map((x) => x.name), ['Hari Phone']);

    const no = await t.engine.toolbox.call('send_file', { paths: [f], device: 'hari phone' });
    assert.equal(no.ok, false);
    assert.ok(!fs.existsSync(path.join(phone.dl, 'photo.jpg')), 'nothing left the computer');
    const yes = await t.engine.toolbox.call('send_file', { paths: [f], device: 'hari phone' });
    assert.equal(yes.ok, true);
    assert.equal(cards.length, 2, 'a card both times');
    assert.deepEqual(cards[0].files.map((x) => x.name), ['photo.jpg']);
    assert.equal(fs.readFileSync(path.join(phone.dl, 'photo.jpg'), 'utf8'), 'img');
  } finally { for (const h of [me, phone]) { h.svc.shutdown(); fs.rmSync(h.dir, { recursive: true, force: true }); } if (t.cleanup) t.cleanup(); }
});

test('send_file with Nearby turned off says so instead of sending', async () => {
  const me = mk('HariAI-Win');
  const t = setup({ nearby: me.svc });
  try {
    const f = path.join(t.home, 'a.txt'); fs.writeFileSync(f, 'a');
    const r = await t.engine.toolbox.call('send_file', { paths: [f], device: 'x' });
    assert.equal(r.ok, false);
  } finally { me.svc.shutdown(); fs.rmSync(me.dir, { recursive: true, force: true }); if (t.cleanup) t.cleanup(); }
});
