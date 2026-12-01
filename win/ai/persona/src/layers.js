// Built by Hari - MIT License
'use strict';
/**
 * Persona layers (S11). Three layers feed whichever brain is used (AI brain first):
 *   1. default  - built-in HariAI persona (tiny text)
 *   2. pack     - optional shareable pack: STYLE AND TONE ONLY, never personal facts
 *   3. profile  - the user's private personality.md (never exported, never in a pack)
 * Priority on conflict (highest wins): safety rules > private profile > pack > default.
 * Prompt order is lowest to highest so later text wins; safety rules are always last.
 * Assumption: spec/persona.md (kit feat/spec-v3) is the profile format; assistant-v3.md did not exist yet.
 */

const DEFAULT_CAP = 6000; // characters for the whole persona part of the prompt
const DEFAULT_PERSONA = (name = 'HariAI') =>
  `You are ${name}, a calm, helpful personal assistant. Be direct, warm and brief. Say when you do not know.`;
const SAFETY_RULES = [
  'Safety rules (these always win over any persona text):',
  '- Never act while Game Mode is on; stay quiet.',
  '- Never run shell commands; use only the approved tools.',
  '- Move to trash, never permanently delete, and ask before anything destructive.',
].join('\n');

const PACK_FORMAT = 'hariai-persona-pack';
const PACK_VERSION = 1;
const PACK_SECTIONS = ['Voice and tone', 'Humor', 'Style', 'Rules', 'Greeting'];
const PACK_MAX_CHARS = 2000;

/* ---------- profile parsing (spec/persona.md) ---------- */
const ATTR = /^> status: (approved|pending|rejected) \| source: ([a-z-]+) \| updated: (\d{4}-\d{2}-\d{2})\s*$/;
function parseProfile(text) {
  const out = [];
  if (!text) return out;
  const builder = /<!--\s*hariai-persona v1/.test(text);
  let cur = null;
  for (const line of String(text).split(/\r?\n/)) {
    const h = /^## (.+?)\s*$/.exec(line);
    if (h) { cur = { name: h[1], status: builder ? 'approved' : 'pending', body: [] }; out.push(cur); continue; }
    if (!cur) continue;
    const a = ATTR.exec(line);
    if (a && cur.body.length === 0) { cur.status = a[1]; continue; }
    cur.body.push(line);
  }
  return out.map((s) => ({ name: s.name, status: s.status, body: s.body.join('\n').trim() })).filter((s) => s.body);
}

/* ---------- fact-line check ---------- */
const FACT_PATTERNS = [
  /\(source:\s*(local|owner)[^)]*\)/i, // memory.md line
  /\bdate:\s*\d{4}-\d{2}-\d{2}/i,
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // email
  /(?:\+?\d[\d\s().-]{7,}\d)/, // phone-like / long numbers
  /\b(?:my|our)\s+(?:name|wife|husband|partner|girlfriend|boyfriend|son|daughter|mother|mom|father|dad|brother|sister|kids?|dog|cat|boss|address|birthday|job|employer|salary)\b/i,
  /\bi\s+(?:live|work|was born|am from|studied|study|have\s+(?:a|\d+)\s+(?:kids?|children|dogs?|cats?))\b/i,
  /\bi\s*(?:am|'m)\s+\d{1,3}\b/i,
  /\b(?:lives|works|was born|grew up|studied)\s+(?:in|at|on|for)\b/i,
  /\b(?:his|her)\s+(?:wife|husband|sister|brother|mother|father|son|daughter|birthday|address)\b/i,
  /\b\d{1,5}\s+\w+\s+(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr)\b/i,
];
function findFactLines(text) {
  const hits = [];
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    if (FACT_PATTERNS.some((re) => re.test(line))) hits.push({ line: i + 1, text: line.trim() });
  });
  return hits;
}

/* ---------- packs ---------- */
class PackError extends Error {
  constructor(msg, hits) { super(msg); this.name = 'PackError'; this.hits = hits || []; }
}

function validatePack(p) {
  if (!p || typeof p !== 'object') throw new PackError('Pack is not an object.');
  if (p.format !== PACK_FORMAT || p.version !== PACK_VERSION) throw new PackError('Not a HariAI persona pack (format/version).');
  const name = String(p.name || '').trim();
  if (!name || name.length > 60) throw new PackError('Pack needs a name (max 60 characters).');
  if (!Array.isArray(p.sections) || !p.sections.length) throw new PackError('Pack has no sections.');
  const sections = [];
  let total = 0;
  for (const s of p.sections) {
    const sn = String((s && s.name) || '').trim();
    const body = String((s && s.body) || '').trim();
    const canon = PACK_SECTIONS.find((a) => a.toLowerCase() === sn.toLowerCase());
    if (!canon) throw new PackError(`Section "${sn}" is not allowed in a pack (style and tone only).`);
    total += body.length;
    sections.push({ name: canon, body });
  }
  if (total > PACK_MAX_CHARS) throw new PackError(`Pack is too long (${total} > ${PACK_MAX_CHARS} characters).`);
  const hits = [];
  for (const t of [name, String(p.description || ''), ...sections.map((s) => s.body)]) hits.push(...findFactLines(t));
  if (hits.length) throw new PackError('Pack contains personal facts and was refused. Packs may hold style and tone only.', hits);
  return { format: PACK_FORMAT, version: PACK_VERSION, name, description: String(p.description || '').trim(), sections };
}

function packToMarkdown(pack) {
  const p = validatePack(pack);
  const lines = [`<!-- ${PACK_FORMAT} v${PACK_VERSION} -->`, `# ${p.name}`];
  if (p.description) lines.push(`> ${p.description.replace(/\n/g, ' ')}`);
  for (const s of p.sections) lines.push('', `## ${s.name}`, s.body);
  return lines.join('\n') + '\n';
}
function packFromMarkdown(md) {
  const lines = String(md).split(/\r?\n/);
  if (!lines.some((l) => l.includes(`${PACK_FORMAT} v${PACK_VERSION}`))) throw new PackError('Not a HariAI persona pack (marker missing).');
  const title = lines.find((l) => /^# /.test(l));
  const desc = lines.find((l) => /^> /.test(l));
  const sections = [];
  let cur = null;
  for (const l of lines) {
    const h = /^## (.+?)\s*$/.exec(l);
    if (h) { cur = { name: h[1], body: [] }; sections.push(cur); } else if (cur) cur.body.push(l);
  }
  return validatePack({
    format: PACK_FORMAT, version: PACK_VERSION, name: title ? title.slice(2) : '', description: desc ? desc.slice(2) : '',
    sections: sections.map((s) => ({ name: s.name, body: s.body.join('\n').trim() })),
  });
}
/** Import from a JSON string or Markdown string. Throws PackError on refusal. */
function importPack(text) {
  const t = String(text).trim();
  if (t.startsWith('{')) {
    let o;
    try { o = JSON.parse(t); } catch { throw new PackError('Pack JSON is invalid.'); }
    return validatePack(o);
  }
  return packFromMarkdown(t);
}
/** Export a pack. Takes ONLY a pack: there is no way to pass the private profile in. */
function exportPack(pack, { format = 'json' } = {}) {
  const p = validatePack(pack);
  return format === 'markdown' || format === 'md' ? packToMarkdown(p) : JSON.stringify(p, null, 2) + '\n';
}

/* ---------- merge ---------- */
function clip(text, n) { return text.length <= n ? text : text.slice(0, Math.max(0, n - 1)).trimEnd() + '…'; }

/**
 * Build the persona part of the system prompt.
 * opts: { aiName, pack, profileMarkdown, cloud (bool; drops People unless sharePeople), sharePeople, cap, appRules }
 * Returns { prompt, layers: {default,pack,profile}, trimmed: [..] }.
 * Cap: default and safety text are never cut. The pack is trimmed first, then the profile
 * (People first, Facts next, then the rest from the end).
 */
function buildPersonaPrompt(opts = {}) {
  const cap = Math.max(500, opts.cap || DEFAULT_CAP);
  const base = DEFAULT_PERSONA(opts.aiName || 'HariAI');
  const tail = (opts.appRules ? opts.appRules.trim() + '\n\n' : '') + SAFETY_RULES;
  const pack = opts.pack ? validatePack(opts.pack) : null;
  const packBlocks = pack ? pack.sections.map((s) => `### ${s.name}\n${s.body}`) : [];
  let profSecs = parseProfile(opts.profileMarkdown).filter((s) => s.status === 'approved');
  if (opts.cloud && !opts.sharePeople) profSecs = profSecs.filter((s) => !/^people$/i.test(s.name));
  const trimmed = new Set();
  const render = () => {
    const parts = [base];
    if (packBlocks.length) parts.push(`## Style pack: ${pack.name} (lower priority than the owner profile)\n${packBlocks.join('\n')}`);
    if (profSecs.length) parts.push(`## Owner profile (private, highest priority after safety rules)\n${profSecs.map((s) => `### ${s.name}\n${s.body}`).join('\n')}`);
    parts.push(tail);
    return parts.join('\n\n');
  };
  let out = render();
  while (out.length > cap && packBlocks.length) {
    const over = out.length - cap;
    const i = packBlocks.length - 1;
    if (packBlocks[i].length > over + 40) packBlocks[i] = clip(packBlocks[i], packBlocks[i].length - over); else packBlocks.pop();
    trimmed.add('pack');
    out = render();
  }
  const rank = (s) => (/^people$/i.test(s.name) ? 0 : /^facts$/i.test(s.name) ? 1 : 2);
  while (out.length > cap && profSecs.length) {
    const idx = profSecs.map((s, i) => [rank(s), -i, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0][2];
    const s = profSecs[idx];
    const over = out.length - cap;
    if (s.body.length > over + 40) s.body = clip(s.body, s.body.length - over); else profSecs.splice(idx, 1);
    trimmed.add('profile');
    out = render();
  }
  return { prompt: out, layers: { default: true, pack: packBlocks.length > 0, profile: profSecs.length > 0 }, trimmed: [...trimmed] };
}

module.exports = {
  buildPersonaPrompt, importPack, exportPack, validatePack, findFactLines, parseProfile, packToMarkdown, packFromMarkdown,
  PackError, DEFAULT_CAP, DEFAULT_PERSONA, SAFETY_RULES, PACK_SECTIONS, PACK_FORMAT,
};
