// Built by Hari - MIT License
'use strict';
// Cross-language vectors: the JSON the Swift tests read must be exactly what this Node code produces, and the real
// wire traffic must match the spec-1 shapes the Swift side speaks. Regenerate with:
//   node services/sync/tools/gen-vectors.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('./vectors');

const DIR = path.resolve(__dirname, '..', '..', '..', '..', 'apple', 'Packages', 'HariAICore', 'Tests', 'HariAICoreTests', 'Vectors');
const has = fs.existsSync(DIR);

test('committed vectors match what Node produces (regenerate with tools/gen-vectors.js)', { skip: !has && 'apple/ not in this checkout' }, async () => {
  const files = await build();
  for (const [name, data] of Object.entries(files)) {
    const onDisk = JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
    assert.deepEqual(onDisk, JSON.parse(JSON.stringify(data)), `${name} is stale`);
  }
});

test('generation is deterministic', async () => {
  assert.deepEqual(JSON.parse(JSON.stringify(await build())), JSON.parse(JSON.stringify(await build())));
});

test('recorded wire frames have exactly the spec-1 shapes (extensions add only tombs, wipe, unpair, ok, refused)', async () => {
  const { 'wire.json': wire } = await build();
  const S = wire.scenarios;
  const keys = (m) => Object.keys(m).sort().join(',');
  const shapes = {
    offer: ['manifest,memory,settings,t', 'manifest,memory,settings,t,tombs'],
    reply: ['manifest,memory,settings,t,want', 'manifest,memory,settings,t,tombs,want'],
    want: ['paths,t'], end: ['t'], file: ['data,m,path,t'], caps: ['t'],
    'caps-r': ['app_version,brain,features,game_mode,role,spec,t'],
    'brain-req': ['id,max_tokens,messages,stream,system,t', 'id,max_tokens,messages,stream,t'],
    wipe: ['t'], ok: ['t'],
  };
  const evt = { start: 'ev,id,t', delta: 'ev,id,t,text', stop: 'ev,id,stop_reason,t,usage', error: 'code,ev,id,message,t' };
  for (const [name, frames] of Object.entries(S)) {
    assert.ok(frames.length > 0, name);
    for (const f of frames) {
      if (f.t === 'brain-evt') { assert.ok(Object.values(evt).includes(keys(f)), `${name}: brain-evt ${keys(f)}`); continue; }
      assert.ok(shapes[f.t], `${name}: unexpected message ${f.t}`);
      assert.ok(shapes[f.t].includes(keys(f)), `${name}: ${f.t} has keys ${keys(f)}`);
      if (wire.forbiddenKeys[f.t]) for (const k of wire.forbiddenKeys[f.t]) assert.ok(!(k in f), `${f.t} must not carry ${k}`);
    }
  }
  // spec 1 (extensions off) carries no tombstones at all
  assert.ok(S.sync_spec1.every((f) => !('tombs' in f)));
  assert.ok(S.sync_extensions_tombstone.some((f) => f.tombs && Object.keys(f.tombs.notes).length));
  const caps = S.caps[1];
  assert.equal(caps.spec, 1); assert.ok(['hub', 'satellite'].includes(caps.role));
  assert.ok(caps.features.every((x) => ['memory', 'notes', 'settings', 'brain', 'voice', 'pc_manager'].includes(x)));
  assert.equal(S.caps_game_mode[1].brain.serving, false);
  assert.deepEqual(S.brain_game_mode[1].code, 'game_mode');
  const stop = S.brain.find((f) => f.ev === 'stop');
  assert.equal(stop.stop_reason, 'end_turn');
  assert.deepEqual(S.wipe.map((f) => f.t), ['wipe', 'ok']);
});
