// Built by Hari - MIT License
'use strict';
const { previewSource, loadUnits, chunkUnits } = require('./sources');
const { assertProviderAllowed } = require('./provider');
const { redact } = require('./redact');
const { saveProfile, appDataDir } = require('./store');

const MEMORY_LINE = /^- (.+) \(source: (claude|local|owner), date: (\d{4}-\d{2}-\d{2})\)$/; // same as win/ai/core/src/memory.js
const SECRET = /(password|passwd|passcode|api[ _-]?key|secret|token|private key|\bssn\b|card number|cvv|\bsk-[a-z0-9]{10,})/i;

const SECTIONS = [
  { id: 'talk', title: 'How I talk' },
  { id: 'care', title: 'What I care about' },
  { id: 'facts', title: 'Facts' },
  { id: 'rules', title: "Do's and don'ts" },
];

const SYSTEM = 'You summarise a person\'s own writing into a private profile that helps an assistant sound like them and know them. ' +
  'Be concrete and short. Never invent. Never repeat phone numbers, emails, addresses or card numbers (they appear as [phone], [email], [address], [card]). Output only the requested bullets.';

const PROMPTS = {
  talk: 'From the text below (written by the person), describe HOW THEY TALK: tone, typical phrases, humour style, emoji habits, message length. 3-6 bullets, each starting with "- ".',
  care: 'From the text below (written by the person), list WHAT THEY CARE ABOUT: topics, projects, values, goals. 3-8 bullets, each starting with "- ".',
  facts: 'From the text below (written by the person), extract stable FACTS about them (preferences, routines, places, relationships by first name or role, skills). One short sentence per line, each starting with "- ". No contact details. Skip anything uncertain.',
  rules: 'From the text below (written by the person), infer how an assistant should treat them. Output lines starting with "DO: " or "DONT: ". Only include what the text supports.',
};
const REDUCE = {
  talk: 'Merge these bullets into at most 8 non-duplicate bullets starting with "- ".',
  care: 'Merge these bullets into at most 10 non-duplicate bullets starting with "- ".',
  rules: 'Merge these lines into at most 10 non-duplicate lines starting with "DO: " or "DONT: ".',
};

const today = (now) => now.toISOString().slice(0, 10);
const bullets = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[-*•]\s+\S/.test(l)).map((l) => l.replace(/^[-*•]\s+/, ''));
const dedupe = (arr) => { const seen = new Set(); return arr.filter((x) => { const k = x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };

/** Local, deterministic style numbers (no model needed). Computed on the person's own chat messages only. */
function styleStats(texts) {
  if (!texts.length) return [];
  const emoji = {};
  let emojiMsgs = 0, excl = 0, lower = 0, words = 0, laugh = 0;
  for (const t of texts) {
    const em = t.match(/\p{Extended_Pictographic}/gu) || [];
    if (em.length) emojiMsgs++;
    for (const e of em) emoji[e] = (emoji[e] || 0) + 1;
    if (t.includes('!')) excl++;
    if (t === t.toLowerCase() && /[a-z]/.test(t)) lower++;
    if (/\b(lol|lmao|haha+|hehe+)\b/i.test(t)) laugh++;
    words += t.split(/\s+/).filter(Boolean).length;
  }
  const n = texts.length, pct = (x) => Math.round((100 * x) / n);
  const top = Object.entries(emoji).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([e]) => e).join(' ');
  const out = [`Typical message: about ${Math.round(words / n)} words (from ${n} messages)`];
  out.push(emojiMsgs ? `Uses emoji in ${pct(emojiMsgs)}% of messages${top ? `, favourites: ${top}` : ''}` : 'Rarely or never uses emoji');
  if (pct(lower) >= 50) out.push(`Mostly writes in lower case (${pct(lower)}% of messages)`);
  if (pct(excl) >= 15) out.push(`Uses exclamation marks often (${pct(excl)}%)`);
  if (pct(laugh) >= 5) out.push(`Laughs in text (lol/haha) in ${pct(laugh)}% of messages`);
  return out;
}

function renderRules(lines) {
  const doL = [], dontL = [];
  for (const l of lines) { const m = l.match(/^(DO|DONT|DON'T|DON’T)\s*:\s*(.+)$/i); if (m) (m[1].toUpperCase() === 'DO' ? doL : dontL).push(m[2].trim()); }
  return [doL.length ? '### Do\n' + doL.map((x) => `- ${x}`).join('\n') : '', dontL.length ? "### Don't\n" + dontL.map((x) => `- ${x}`).join('\n') : ''].filter(Boolean).join('\n\n');
}

/**
 * One profile-building run. State machine:
 *   addSource/exclude -> preview() -> run() -> [review each section] -> save()
 */
class PersonaSession {
  constructor({ provider, dataDir = appDataDir(), allowCloud = false, chunkSize = 6000, maxChunks = 30, now = () => new Date() } = {}) {
    assertProviderAllowed(provider, { allowCloud });
    Object.assign(this, { provider, dataDir, chunkSize, maxChunks, now });
    this.sources = []; this.sections = []; this.log = [];
  }

  addSource(src) {
    const s = { excludes: [], ...src, id: `s${this.sources.length + 1}` };
    this.sources.push(s);
    return { id: s.id, preview: previewSource(s) };
  }
  addInterview(interview) { return this.addSource(interview.asSource()); }
  /** Exclude a folder or file (relative to the vault root; either slash style). Returns the refreshed preview. */
  exclude(id, rel) {
    const s = this.#get(id);
    s.excludes.push(rel);
    return previewSource(s);
  }
  setMe(id, names) { const s = this.#get(id); s.me = [].concat(names); return previewSource(s); }
  preview() { return this.sources.map((s) => ({ id: s.id, ...previewSource(s) })); }
  #get(id) { const s = this.sources.find((x) => x.id === id); if (!s) throw new Error(`unknown source ${id}`); return s; }

  async #ask(prompt) { return String(await this.provider.complete({ system: SYSTEM, prompt })); }

  /** Read (redacting immediately), chunk, summarise locally, and create one draft per section. */
  async run({ onProgress = () => {} } = {}) {
    if (!this.sources.length) throw new Error('no sources chosen');
    for (const p of this.preview()) if (p.needsMe) throw new Error(`source ${p.id}: choose which author is you before reading`);
    const units = this.sources.flatMap((s) => loadUnits(s));
    if (!units.length) throw new Error('nothing to read after exclusions');
    const chunks = chunkUnits(units, this.chunkSize, this.maxChunks);
    const raw = { talk: [], care: [], facts: [], rules: [] };
    let step = 0; const total = chunks.length * 4;
    for (const [i, c] of chunks.entries()) {
      for (const id of Object.keys(raw)) {
        const out = await this.#ask(`${PROMPTS[id]}\n\n---\n${c.text}\n---`);
        raw[id].push({ out, chunk: c });
        onProgress({ step: ++step, total, section: id, chunk: i + 1 });
      }
    }
    this.sections = [];
    // how they talk
    const talkStats = styleStats(units.filter((u) => u.kind === 'chat').map((u) => u.text));
    const talk = await this.#merge('talk', raw.talk.flatMap((r) => bullets(r.out)));
    this.#draft('talk', [...talkStats, ...talk].map((x) => `- ${redact(x)}`).join('\n'));
    this.#draft('care', (await this.#merge('care', raw.care.flatMap((r) => bullets(r.out)))).map((x) => `- ${redact(x)}`).join('\n'));
    this.#draft('facts', this.#facts(raw.facts).join('\n'));
    const rules = await this.#mergeRules(raw.rules.flatMap((r) => String(r.out).split(/\r?\n/).map((l) => l.trim().replace(/^[-*•]\s+/, '')).filter((l) => /^(DO|DONT|DON'T)\s*:/i.test(l))));
    this.#draft('rules', renderRules(rules.map(redact)));
    return this.sections;
  }

  async #merge(id, items) {
    items = dedupe(items);
    if (items.length <= 8) return items;
    return dedupe(bullets(await this.#ask(`${REDUCE[id]}\n\n${items.map((x) => `- ${x}`).join('\n')}`)));
  }
  async #mergeRules(items) {
    items = dedupe(items);
    if (items.length <= 10) return items;
    return dedupe(String(await this.#ask(`${REDUCE.rules}\n\n${items.join('\n')}`)).split(/\r?\n/).map((l) => l.trim()).filter((l) => /^(DO|DONT|DON'T)\s*:/i.test(l)));
  }
  /** Facts in memory.md format with source + date. Interview answers are source owner; everything else local. */
  #facts(rawFacts) {
    const lines = [];
    for (const { out, chunk } of rawFacts) {
      for (const b of bullets(out)) {
        const f = redact(b).replace(/\s+/g, ' ').trim();
        if (!f || f.length > 300 || SECRET.test(f)) continue;
        lines.push(`- ${f} (source: ${chunk.owner ? 'owner' : 'local'}, date: ${chunk.date || today(this.now())})`);
      }
    }
    const seen = new Set();
    return lines.filter((l) => { const k = l.replace(/ \(source:.*$/, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 200);
  }
  #draft(id, text) {
    const def = SECTIONS.find((s) => s.id === id);
    this.sections.push({ id, title: def.title, status: 'pending', draft: text || '_Nothing found._', final: null });
  }

  #section(id) { const s = this.sections.find((x) => x.id === id); if (!s) throw new Error(`unknown section ${id}`); return s; }
  approve(id) { const s = this.#section(id); s.status = 'approved'; s.final = s.draft; return s; }
  reject(id) { const s = this.#section(id); s.status = 'rejected'; s.final = null; return s; }
  /** The user's own words replace the draft. Redacted again. In Facts, lines are normalised to memory.md format. */
  edit(id, text) {
    const s = this.#section(id);
    let t = redact(String(text)).trim();
    if (id === 'facts') {
      t = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
        if (MEMORY_LINE.test(l)) return l;
        return `- ${l.replace(/^[-*•]\s+/, '').replace(/\s*\(source:.*$/, '')} (source: owner, date: ${today(this.now())})`;
      }).join('\n');
    }
    if (!t) return this.reject(id);
    s.status = 'edited'; s.final = t;
    return s;
  }
  get pending() { return this.sections.filter((s) => s.status === 'pending').map((s) => s.id); }

  /** Final markdown: approved/edited sections only. */
  render() {
    const used = this.sources.map((s) => (s.type === 'vault' ? 'notes vault' : s.type === 'interview' ? 'interview' : s.type === 'chat' ? 'exported chat' : 'text file'));
    const parts = ['# Personality profile (private)',
      `<!-- hariai-persona v1; generated ${today(this.now())}; private, never committed, never synced unless you tick it -->`,
      `Built from: ${[...new Set(used)].join(', ') || 'nothing'}`];
    for (const def of SECTIONS) {
      const s = this.sections.find((x) => x.id === def.id);
      if (s && (s.status === 'approved' || s.status === 'edited')) parts.push(`## ${def.title}\n${s.final}`);
    }
    return parts.join('\n\n') + '\n';
  }

  /** Saves only after every section has been approved, edited or rejected. */
  save({ syncOptIn = false } = {}) {
    if (!this.sections.length) throw new Error('nothing to save: run first');
    if (this.pending.length) throw new Error(`sections still awaiting your decision: ${this.pending.join(', ')}`);
    if (!this.sections.some((s) => s.status !== 'rejected')) throw new Error('every section was rejected; nothing to save');
    return saveProfile(this.dataDir, this.render(), { syncOptIn, now: this.now() });
  }
}

module.exports = { PersonaSession, styleStats, SECTIONS, MEMORY_LINE };
