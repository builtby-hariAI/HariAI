// Built by Hari - MIT License
'use strict';
// Checks every catalog tag exists on the Ollama registry with HTTP HEAD only (no download, Ollama not needed).
// Usage: node tools/verify-tags.js   (writes data/verified.json)
const fs = require('node:fs');
const path = require('node:path');
const { buildCatalog, parseTag, REGISTRY } = require('../src/catalog');

async function verifyTags({ fetch = globalThis.fetch, ids, now = () => new Date().toISOString() } = {}) {
  const list = ids || buildCatalog({ verification: { tags: {} } }).map((r) => r.id);
  const tags = {};
  for (const id of list) {
    const p = parseTag(id);
    try {
      const r = await fetch(`${REGISTRY}/${p.ns}/${p.name}/manifests/${p.tag}`, {
        method: 'HEAD', headers: { accept: 'application/vnd.docker.distribution.manifest.v2+json' }, signal: AbortSignal.timeout(20000),
      });
      const h = (n) => (r.headers && r.headers.get ? r.headers.get(n) : '') || '';
      const raw = h('docker-content-digest') || h('ollama-content-digest');
      const m = /^(?:sha256:)?([0-9a-f]{64})$/i.exec(raw.trim());
      tags[id] = { ok: r.status === 200, status: r.status, ...(m ? { digest: m[1].toLowerCase() } : {}), at: now() };
    } catch (e) { tags[id] = { ok: false, status: 0, error: String(e.message || e), at: now() }; }
  }
  return { checkedAt: now(), method: 'HTTP HEAD registry.ollama.ai manifests', tags };
}
module.exports = { verifyTags };
if (require.main === module) {
  verifyTags().then((v) => {
    fs.writeFileSync(path.join(__dirname, '..', 'data', 'verified.json'), JSON.stringify(v, null, 2) + '\n');
    for (const [k, r] of Object.entries(v.tags)) console.log(r.ok ? 'ok     ' : 'MISSING', r.status, k);
  });
}
