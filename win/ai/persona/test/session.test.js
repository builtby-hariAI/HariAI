// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PersonaSession, Interview, ollamaProvider, appDataDir, isSyncEnabled, loadProfile, previewSource, MEMORY_LINE, styleStats } = require('../src');

// Everything here is invented data in a temp dir.
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'persona-test-')); }
function makeVault(root) {
  const w = (rel, txt) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
  w('Projects/robot.md', '---\ntags: [x]\n---\nI love building tiny robots. Call me on 555-010-9999.');
  w('Diary/day1.md', 'Secret diary entry about nothing real.');
  w('Diary/Deep/day2.md', 'More diary.');
  w('.obsidian/workspace.json', '{}');
  w('Notes/ideas.txt', 'Mail ideas to fake@example.com');
  w('Notes/big.bin', 'ignored');
}
const WA = '12/03/2024, 10:15 - Alex Example: haha love this \u{1F602}\u{1F602}\n12/03/2024, 10:16 - Sam Sample: my number is 555-010-9999\n12/03/2024, 10:17 - Alex Example: lol ok!\n';

/** Mock provider: records every prompt; answers by section keyword. */
function mock(log = []) {
  return {
    name: 'mock', local: true, log,
    async complete({ prompt }) {
      log.push(prompt);
      if (/HOW THEY TALK/.test(prompt)) return '- relaxed and joking\n- says "lol"';
      if (/WHAT THEY CARE ABOUT/.test(prompt)) return '- robots\n- ideas';
      if (/FACTS/.test(prompt)) return '- builds robots\n- password is hunter2\n- reachable on [phone]';
      if (/DO: /.test(prompt)) return 'DO: be brief\nDONT: lecture';
      return '';
    },
  };
}

test('vault preview: counts, folders, exclusions; no note text; hidden dirs skipped', () => {
  const dir = tmp(); makeVault(dir);
  const p = previewSource({ type: 'vault', path: dir, excludes: [] });
  assert.equal(p.files, 4);
  assert.deepEqual(p.folders, { Projects: 1, Diary: 2, Notes: 1 });
  assert.equal(JSON.stringify(p).includes('Secret'), false);
  const p2 = previewSource({ type: 'vault', path: dir, excludes: ['diary'] });
  assert.equal(p2.files, 2);
  // Windows-style separators in an exclude also work
  assert.equal(previewSource({ type: 'vault', path: dir, excludes: ['Diary\\Deep'] }).files, 3);
});

test('full flow: preview -> run -> approve/edit/reject -> save; redacted, private, local only', async () => {
  const vault = tmp(), data = tmp(); makeVault(vault);
  const chat = path.join(tmp(), 'chat.txt'); fs.writeFileSync(chat, WA);
  const log = []; const s = new PersonaSession({ provider: mock(log), dataDir: data, now: () => new Date('2026-11-30T12:00:00Z') });

  const v = s.addSource({ type: 'vault', path: vault });
  s.exclude(v.id, 'Diary');
  const c = s.addSource({ type: 'chat', path: chat });
  assert.equal(c.preview.format, 'whatsapp');
  assert.equal(c.preview.needsMe, true);
  await assert.rejects(s.run(), /which author is you/);
  const after = s.setMe(c.id, 'alex example');
  assert.equal(after.needsMe, false);

  await s.run();
  const sent = log.join('\n');
  assert.ok(!/555-010-9999/.test(sent) && !/fake@example/.test(sent), 'model never sees raw identifiers');
  assert.ok(!/Secret diary/.test(sent), 'excluded folder never read');
  assert.ok(!/my number is/.test(sent), "other people's messages never sent");
  assert.deepEqual(s.sections.map((x) => x.id), ['talk', 'care', 'facts', 'rules']);

  const talk = s.sections.find((x) => x.id === 'talk').draft;
  assert.match(talk, /emoji in 50%|emoji in 100%|emoji/); // local stats
  const facts = s.sections.find((x) => x.id === 'facts').draft.split('\n');
  assert.ok(facts.every((l) => MEMORY_LINE.test(l)), facts.join('|'));
  assert.ok(!facts.some((l) => /hunter2/.test(l)), 'secrets dropped from facts');
  assert.ok(facts.some((l) => /builds robots \(source: local, date: 2024-03-12\)|builds robots \(source: local, date: 2026/.test(l)));

  assert.throws(() => s.save(), /awaiting your decision/);
  s.approve('talk');
  s.edit('care', '- tiny robots only\n');
  s.reject('rules');
  s.edit('facts', 'lives in a fake town\n- likes tea (source: owner, date: 2026-01-01)');
  assert.deepEqual(s.pending, []);
  const f2 = s.sections.find((x) => x.id === 'facts').final.split('\n');
  assert.equal(f2[0], '- lives in a fake town (source: owner, date: 2026-11-30)');
  assert.equal(f2[1], '- likes tea (source: owner, date: 2026-01-01)');

  const res = s.save();
  assert.equal(res.sync, false);
  const md = loadProfile(data);
  assert.match(md, /## How I talk/);
  assert.match(md, /## What I care about\n- tiny robots only/);
  assert.ok(!/Do's and don'ts/.test(md), 'rejected section omitted');
  assert.ok(!/555|fake@example/.test(md));
  assert.equal(isSyncEnabled(data), false);
  assert.match(fs.readFileSync(path.join(data, '.gitignore'), 'utf8'), /personality\.md/);
});

test('edit re-redacts user text; sync only when ticked', async () => {
  const data = tmp(); const f = path.join(tmp(), 'n.txt'); fs.writeFileSync(f, 'I like quiet mornings and coffee.');
  const s = new PersonaSession({ provider: mock(), dataDir: data });
  s.addSource({ type: 'text', path: f });
  await s.run();
  s.edit('talk', 'email me jo@example.com');
  assert.equal(s.sections[0].final, 'email me [email]');
  for (const id of ['care', 'facts', 'rules']) s.approve(id);
  s.save({ syncOptIn: true });
  assert.equal(isSyncEnabled(data), true);
});

test('cannot save when all rejected; editing to empty rejects', async () => {
  const f = path.join(tmp(), 'n.txt'); fs.writeFileSync(f, 'hello world');
  const s = new PersonaSession({ provider: mock(), dataDir: tmp() });
  s.addSource({ type: 'text', path: f }); await s.run();
  s.edit('talk', '  ');
  for (const id of ['care', 'facts', 'rules']) s.reject(id);
  assert.throws(() => s.save(), /every section was rejected/);
});

test('interview: five at a time, answers become owner facts', async () => {
  const iv = new Interview({ now: () => new Date('2026-11-30T00:00:00Z') });
  const b1 = iv.nextBatch();
  assert.equal(b1.length, 5);
  for (const q of b1) iv.answer(q.id, q.id === 'q2' ? '' : `answer for ${q.id}, reach me on 555-010-9999`);
  const b2 = iv.nextBatch();
  assert.equal(b2.length, 5);
  assert.notEqual(b2[0].id, b1[0].id);
  assert.equal(iv.answers.length, 4);

  const log = [];
  const prov = { ...mock(log), async complete(a) { log.push(a.prompt); return /FACTS/.test(a.prompt) ? '- likes quiet' : '- x'; } };
  const s = new PersonaSession({ provider: prov, dataDir: tmp(), now: () => new Date('2026-11-30T00:00:00Z') });
  s.addInterview(iv);
  await s.run();
  assert.ok(!log.join('').includes('555-010-9999'));
  assert.match(s.sections.find((x) => x.id === 'facts').draft, /\(source: owner, date: 2026-11-30\)/);
  while (!iv.finished) for (const q of iv.nextBatch()) iv.answer(q.id, '');
  assert.deepEqual(iv.nextBatch(), []);
});

test('chunking sends several smaller prompts for big input', async () => {
  const f = path.join(tmp(), 'big.txt'); fs.writeFileSync(f, ('word '.repeat(200) + '\n').repeat(30));
  const log = []; const s = new PersonaSession({ provider: mock(log), dataDir: tmp(), chunkSize: 2000, maxChunks: 3 });
  s.addSource({ type: 'text', path: f }); await s.run();
  assert.equal(log.filter((p) => /HOW THEY TALK/.test(p)).length, 3);
});

test('providers: cloud refused unless opted in; ollama host must be loopback', () => {
  assert.throws(() => new PersonaSession({ provider: { local: false, complete() {} } }), /cloud/);
  assert.doesNotThrow(() => new PersonaSession({ provider: { local: false, complete() {} }, allowCloud: true }));
  assert.throws(() => ollamaProvider({ model: 'm', host: 'https://api.example.com' }), /non-local/);
  assert.equal(ollamaProvider({ model: 'm' }).local, true);
  assert.equal(ollamaProvider({ model: 'm', host: 'http://localhost:11434' }).local, true);
  assert.equal(ollamaProvider({ model: 'm', host: 'https://example.com', allowCloud: true }).local, false);
});

test('ollama provider posts to /api/chat with injected fetch', async () => {
  let seen;
  const p = ollamaProvider({ model: 'llama-x', fetchImpl: async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return { ok: true, json: async () => ({ message: { content: 'hi' } }) }; } });
  assert.equal(await p.complete({ system: 's', prompt: 'p' }), 'hi');
  assert.equal(seen.url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(seen.body.model, 'llama-x');
});

test('appDataDir for Windows and Mac paths', () => {
  assert.equal(appDataDir({ platform: 'win32', env: { APPDATA: 'C:\\Users\\Test\\AppData\\Roaming' }, home: 'C:\\Users\\Test' }), 'C:\\Users\\Test\\AppData\\Roaming\\HariAI');
  assert.equal(appDataDir({ platform: 'win32', env: {}, home: 'C:\\Users\\Test' }), 'C:\\Users\\Test\\AppData\\Roaming\\HariAI');
  assert.equal(appDataDir({ platform: 'darwin', env: {}, home: '/Users/test' }), '/Users/test/Library/Application Support/HariAI');
});

test('styleStats', () => {
  const st = styleStats(['lol nice!', 'ok \u{1F600}', 'fine']);
  assert.ok(st.some((x) => /3 messages/.test(x)));
  assert.ok(st.some((x) => /emoji in 33%/.test(x)));
});
