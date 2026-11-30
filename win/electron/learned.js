// Built by Hari - MIT License
'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { SECRET } = require('../ai/core/src/memory');

const MAX_ITEMS = 50;
const MAX_FACT = 300;
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * "Learned today": facts the assistant wants to remember that are WAITING for the user's yes (Hari: ask before saving).
 * Nothing here is memory yet. Keep writes the fact to memory.md (source "local"), Edit changes the words first, Forget drops it.
 * Stored sealed (DPAPI) like memory.md. `getMemory()` returns the live Memory object (it changes when the engine is rebuilt).
 */
function createLearned({ dataDir, sealer, getMemory, now = () => new Date(), onChange = () => {} }) {
  const file = path.join(dataDir, 'learned-pending.json');
  const load = () => { try { const j = JSON.parse(sealer.read(file) || '{}'); return Array.isArray(j.items) ? j.items.filter((i) => i && i.id && typeof i.fact === 'string') : []; } catch { return []; } };
  const save = (items) => { try { sealer.write(file, JSON.stringify({ items: items.slice(-MAX_ITEMS) })); } catch { /* disk full: the list stays as it was */ } onChange(); };
  const day = () => now().toISOString().slice(0, 10);
  const view = (i) => ({ id: i.id, fact: i.fact, date: i.date, today: i.date === day() });

  return {
    list: () => load().map(view),
    count: () => load().length,
    /** A fact the user did not answer yet (or chose "Later" for). Returns {status:'queued'|'duplicate'|'rejected', id?}. */
    add(fact) {
      fact = String(fact || '').replace(/\s+/g, ' ').trim();
      if (!fact) return { status: 'rejected', reason: 'empty' };
      if (fact.length > MAX_FACT) return { status: 'rejected', reason: 'too long' };
      if (SECRET.test(fact)) return { status: 'rejected', reason: 'looks like a secret or identifier; not stored' };
      const items = load();
      if (items.some((i) => norm(i.fact) === norm(fact))) return { status: 'duplicate' };
      let known = []; try { known = getMemory().list(); } catch { /* memory unavailable: skip the check */ }
      if (known.some((e) => norm(e.fact) === norm(fact))) return { status: 'duplicate' };
      const item = { id: 'l' + crypto.randomBytes(5).toString('hex'), fact, date: day() };
      items.push(item); save(items);
      return { status: 'queued', id: item.id };
    },
    /** Keep: save to memory now (optionally with edited words). */
    keep(id, text) {
      const items = load(); const i = items.findIndex((x) => x.id === String(id));
      if (i < 0) return { ok: false, reason: 'gone' };
      const fact = text === undefined || text === null ? items[i].fact : String(text);
      const r = getMemory().add(fact, 'local', now());
      if (r.status === 'rejected') return { ok: false, reason: r.reason };          // stays in the list so the user can edit it
      items.splice(i, 1); save(items);
      return { ok: true, status: r.status, conflictsWith: r.conflictsWith || [] };
    },
    forget(id) {
      const items = load(); const kept = items.filter((x) => x.id !== String(id));
      if (kept.length !== items.length) save(kept);
      return { ok: kept.length !== items.length };
    },
  };
}
module.exports = { createLearned, MAX_ITEMS };
