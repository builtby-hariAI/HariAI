// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/layers');

const PACK = {
  format: 'hariai-persona-pack', version: 1, name: 'Dry Wit', description: 'Short and a little sarcastic',
  sections: [{ name: 'Voice and tone', body: 'Short sentences. Dry humour.' }, { name: 'Rules', body: 'Never use emoji.' }],
};
const PROFILE = "# Personality profile (private)\n<!-- hariai-persona v1; generated 2026-11-30 -->\n\n## How I talk\nBlunt and quick.\n\n## Facts\n- Likes oolong tea (source: owner, date: 2026-11-30)\n\n## People\nZorblax is the owner's cousin.\n";

test('snapshot: default only', () => {
  const r = L.buildPersonaPrompt({});
  assert.deepStrictEqual(r.layers, { default: true, pack: false, profile: false });
  assert.strictEqual(r.prompt, `${L.DEFAULT_PERSONA()}\n\n${L.SAFETY_RULES}`);
});
test('snapshot: default + pack', () => {
  const r = L.buildPersonaPrompt({ pack: PACK });
  assert.strictEqual(r.prompt, `${L.DEFAULT_PERSONA()}\n\n## Style pack: Dry Wit (lower priority than the owner profile)\n### Voice and tone\nShort sentences. Dry humour.\n### Rules\nNever use emoji.\n\n${L.SAFETY_RULES}`);
});
test('snapshot: default + profile (local brain keeps People)', () => {
  const r = L.buildPersonaPrompt({ profileMarkdown: PROFILE });
  assert.strictEqual(r.prompt, `${L.DEFAULT_PERSONA()}\n\n## Owner profile (private, highest priority after safety rules)\n### How I talk\nBlunt and quick.\n### Facts\n- Likes oolong tea (source: owner, date: 2026-11-30)\n### People\nZorblax is the owner's cousin.\n\n${L.SAFETY_RULES}`);
});
test('all three: order default < pack < profile < safety; cloud drops People', () => {
  const r = L.buildPersonaPrompt({ pack: PACK, profileMarkdown: PROFILE, cloud: true });
  const p = r.prompt;
  assert.ok(p.indexOf('HariAI') < p.indexOf('Style pack') && p.indexOf('Style pack') < p.indexOf('Owner profile') && p.indexOf('Owner profile') < p.indexOf('Safety rules'));
  assert.ok(!p.includes('Zorblax'));
  assert.ok(p.endsWith(L.SAFETY_RULES));
  assert.deepStrictEqual(r.layers, { default: true, pack: true, profile: true });
});
test('cap holds; pack trimmed before profile; safety kept', () => {
  const big = { ...PACK, sections: [{ name: 'Style', body: 'Be concise. '.repeat(150) }] };
  const bigProfile = '<!-- hariai-persona v1 -->\n## How I talk\n' + 'Blunt. '.repeat(400) + '\n## People\n' + 'Zorblax. '.repeat(100);
  for (const cap of [800, 900, 1500, 3000]) {
    const r = L.buildPersonaPrompt({ pack: big, profileMarkdown: bigProfile, cap });
    assert.ok(r.prompt.length <= cap, `cap ${cap} got ${r.prompt.length}`);
    assert.ok(r.prompt.endsWith(L.SAFETY_RULES));
    assert.ok(r.prompt.includes(L.DEFAULT_PERSONA()));
  }
  const mid = L.buildPersonaPrompt({ pack: big, profileMarkdown: bigProfile, cap: 1500 });
  assert.ok(mid.trimmed.includes('pack'));
  assert.ok(mid.prompt.includes('Owner profile'));
});
test('pending and rejected profile sections never reach the prompt', () => {
  const md = '# Persona\n\n## Voice and tone\n> status: approved | source: manual | updated: 2026-11-30\nCalm.\n\n## Humor\n> status: pending | source: manual | updated: 2026-11-30\nSECRETPENDING\n';
  const r = L.buildPersonaPrompt({ profileMarkdown: md });
  assert.ok(r.prompt.includes('Calm.') && !r.prompt.includes('SECRETPENDING'));
});
test('pack round-trips via JSON and Markdown', () => {
  assert.deepStrictEqual(L.importPack(L.exportPack(PACK)), PACK);
  assert.deepStrictEqual(L.importPack(L.exportPack(PACK, { format: 'markdown' })), PACK);
});
test('pack with a fact line is refused (import, export, markdown)', () => {
  const bad = (body) => ({ ...PACK, sections: [{ name: 'Voice and tone', body }] });
  for (const body of ['Likes tea (source: owner, date: 2026-11-30)', 'My sister is Alex.', 'I live in Leeds.', 'Mail me at a@b.com', 'Call 555 123 4567']) {
    assert.throws(() => L.importPack(JSON.stringify(bad(body))), L.PackError, body);
    assert.throws(() => L.exportPack(bad(body)), L.PackError, body);
    assert.throws(() => L.packFromMarkdown(L.packToMarkdown(PACK).replace('Never use emoji.', body)), L.PackError, body);
  }
  assert.throws(() => L.validatePack({ ...PACK, sections: [{ name: 'Facts', body: 'ok' }] }), /not allowed/);
  assert.throws(() => L.buildPersonaPrompt({ pack: bad('My wife is Jo') }), L.PackError);
});
test('private profile never appears in an export', () => {
  const built = L.buildPersonaPrompt({ pack: PACK, profileMarkdown: PROFILE });
  assert.ok(built.prompt.includes('oolong'));
  for (const fmt of ['json', 'markdown']) {
    const out = L.exportPack(PACK, { format: fmt });
    for (const secret of ['oolong', 'Zorblax', 'Blunt and quick', 'Owner profile']) assert.ok(!out.includes(secret), secret);
  }
  const smuggled = { ...PACK, sections: [{ name: 'Rules', body: '- Likes oolong tea (source: owner, date: 2026-11-30)' }] };
  assert.throws(() => L.exportPack(smuggled), L.PackError);
});
