// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('../../core/src/picker'); // read-only: the shared tier data (core/data/models.json)

/** Approximate download sizes in bytes (Ollama q4_K_M). Used only for the disk precheck and the picker label. */
const SIZE_BYTES = { '1.7b': 1.4e9, '4b': 2.6e9, '8b': 5.2e9, '14b': 9.3e9, '32b': 20.2e9 };
const REGISTRY = 'https://registry.ollama.ai/v2';

/** Split "huihui_ai/qwen3-abliterated:4b" into {ns, name, tag} (ns is "library" when none). */
function parseTag(tag) {
  const [left, t = 'latest'] = String(tag).split(':');
  const parts = left.split('/');
  const name = parts.pop();
  return { ns: parts.join('/') || 'library', name, tag: t };
}

/** Verification record written by tools/verify-tags.js (HTTP HEAD on the Ollama registry). */
function loadVerification(file = path.join(__dirname, '..', 'data', 'verified.json')) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { checkedAt: null, tags: {} }; }
}

/**
 * Catalog rows, Standard + Uncensored per tier. Same shape as ui/wizard.js reads:
 * {id, name, flavor, tier, blurb, sizeBytes, minRamGb, verified, recommended}.
 * verified is true only when a HEAD check confirmed the tag; anything else is unverified (false).
 */
function buildCatalog({ tiers = core.catalog.tiers, verification = loadVerification(), recommendedIds = [] } = {}) {
  const rows = [];
  for (const t of tiers) {
    for (const flavor of ['standard', 'uncensored']) {
      const m = t[flavor];
      const v = verification.tags && verification.tags[m.tag];
      rows.push({
        id: m.tag, name: `${t.params} ${t.label.replace(/\s*\(.*\)$/, '')}`, flavor, tier: t.id, params: t.params, blurb: t.label,
        sizeBytes: Math.round(SIZE_BYTES[String(t.params).toLowerCase()] || t.memGB * 0.6e9), minRamGb: t.memGB,
        verified: v ? v.ok === true : false, digest: v && v.ok === true && /^[0-9a-f]{64}$/.test(v.digest || '') ? v.digest : '', verifiedAt: v ? v.at : null, recommended: recommendedIds.includes(m.tag),
      });
    }
  }
  return rows;
}
const findEntry = (rows, id) => rows.find((r) => r.id === id) || null;
module.exports = { buildCatalog, findEntry, parseTag, loadVerification, SIZE_BYTES, REGISTRY };
