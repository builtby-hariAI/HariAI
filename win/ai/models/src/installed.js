// Built by Hari - MIT License
'use strict';
/**
 * Models already on this PC, read from Ollama's model folder on disk. Read only: nothing is started and nothing goes over the network,
 * so the setup wizard can show what a friend already has (for example from the old "Hari's Gift" app) while Ollama is asleep.
 * Layout: <models>/manifests/<registry>/<namespace>/<name>/<tag>, each a JSON manifest whose layers add up to the download size.
 */
const fs = require('node:fs');
const path = require('node:path');
const { pickModel, catalog } = require('../../core/src/picker');

const DEFAULT_REGISTRY = 'registry.ollama.ai';
// Models that cannot hold a chat (embedding models): listed nowhere in the chat pickers.
const NOT_CHAT = /embed|(^|[/_:-])(bge|all-minilm|minilm|e5|gte)([:_.-]|$)/i;   // "embed" anywhere: embeddinggemma, nomic-embed-text, mxbai-embed-large, qwen3-embedding

const isChatModel = (id) => !NOT_CHAT.test(String(id));

/** The name Ollama shows for a manifest path: library models lose "registry.ollama.ai/library/", other namespaces keep theirs. */
function nameFor(registry, ns, name, tag) {
  if (registry === DEFAULT_REGISTRY) return `${ns === 'library' ? '' : ns + '/'}${name}:${tag}`;
  return `${registry}/${ns}/${name}:${tag}`;
}

const readDir = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };

/** [{id, sizeBytes}] for every manifest under dir. Missing or unreadable folders give []. Never throws. */
function listModelsOnDisk(dir) {
  const out = [];
  if (!dir) return out;
  const root = path.join(dir, 'manifests');
  for (const reg of readDir(root)) {
    if (!reg.isDirectory()) continue;
    for (const ns of readDir(path.join(root, reg.name))) {
      if (!ns.isDirectory()) continue;
      for (const nm of readDir(path.join(root, reg.name, ns.name))) {
        if (!nm.isDirectory()) continue;
        for (const tg of readDir(path.join(root, reg.name, ns.name, nm.name))) {
          if (!tg.isFile()) continue;
          let sizeBytes = 0;
          try {
            const m = JSON.parse(fs.readFileSync(path.join(root, reg.name, ns.name, nm.name, tg.name), 'utf8'));
            for (const l of (m && m.layers) || []) sizeBytes += Number(l.size) || 0;
          } catch { continue; }   // not a manifest
          out.push({ id: nameFor(reg.name, ns.name, nm.name, tg.name), sizeBytes });
        }
      }
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Memory this PC can give a model (GB): video memory on a usable GPU, else half the RAM. Same rule as the picker. */
function budgetGb(hw) {
  return pickModel({ ramGB: hw.ramGb, vramGB: hw.vramGb || 0, gpuVendor: hw.gpuVendor || 'none', os: 'win' }).budgetGB;
}

/** Memory a model needs (GB): the catalogue's figure when it is one of ours, else about 1.3 x its download size. 0 = unknown. */
function needGb(id, sizeBytes) {
  for (const t of catalog.tiers) if (t.standard.tag === id || t.uncensored.tag === id) return t.memGB;
  return sizeBytes > 0 ? Math.round((sizeBytes / 1e9) * 1.3 * 10) / 10 : 0;
}

/** Does this model fit the PC? true / false, or null when its size is unknown. */
function fits(hw, id, sizeBytes) {
  const need = needGb(id, sizeBytes);
  if (!need) return null;
  return need <= Math.max(budgetGb(hw), Number(hw.ramGb) * 0.75 || 0);
}

/**
 * The best model the friend already has, so nothing new has to be downloaded:
 *   1. the recommended model, if it is installed;
 *   2. otherwise the biggest installed catalogue model that fits, no bigger than the recommendation's tier when one that size exists;
 *   3. otherwise the biggest installed chat model that fits.
 * Prefers the chosen style (standard / uncensored). Returns a model id or null.
 */
function suggestInstalled(models, hw, { recommended, flavor = 'standard' } = {}) {
  const chat = (models || []).filter((m) => isChatModel(m.id));
  if (!chat.length) return null;
  if (recommended && chat.some((m) => m.id === recommended)) return recommended;
  const tierOf = (id) => catalog.tiers.findIndex((t) => t.standard.tag === id || t.uncensored.tag === id);
  const flavorOf = (id) => (catalog.tiers.some((t) => t.uncensored.tag === id) ? 'uncensored' : 'standard');
  const recIdx = recommended ? tierOf(recommended) : -1;
  const ok = chat.filter((m) => fits(hw, m.id, m.sizeBytes) !== false);
  const cat = ok.filter((m) => tierOf(m.id) >= 0)
    .sort((a, b) => (flavorOf(b.id) === flavor) - (flavorOf(a.id) === flavor) || tierOf(b.id) - tierOf(a.id));
  const capped = recIdx >= 0 ? cat.filter((m) => tierOf(m.id) <= recIdx) : cat;
  if (capped.length) return capped[0].id;
  if (cat.length) return cat[cat.length - 1].id;   // all bigger than recommended but still fitting: the smallest of them
  const other = ok.filter((m) => tierOf(m.id) < 0).sort((a, b) => b.sizeBytes - a.sizeBytes);
  return other.length ? other[0].id : null;
}

module.exports = { listModelsOnDisk, suggestInstalled, isChatModel, fits, needGb, budgetGb, nameFor };
