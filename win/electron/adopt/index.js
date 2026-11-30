// Built by Hari - MIT License
'use strict';
/**
 * First-run adoption of the old "Hari's Gift" AI data.
 * PC Manager's first-launch migration copies the old notes/memory vault, importer state and voice settings into ONE marked folder,
 * <PC Manager userData>\HariAI-handoff, containing HARIAI-HANDOFF.json (kind 'hariai-handoff'; layout vault/, importers/state/, voice/).
 * HariAI finds that folder, imports the vault and memory, and stores them ENCRYPTED AT REST (Electron safeStorage = Windows DPAPI,
 * tied to the Windows sign-in). Nothing is ever written in plain text: with no secure storage the import waits for next launch.
 * Originals and the handoff folder are never modified or deleted (PC Manager's README says the user may delete it afterwards).
 * Runs once ('adoption.json' in HariAI's data folder); a failed or waiting run is retried next launch.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseMemory } = require('../../services/local-api/memory');

const FOLDER = 'HariAI-handoff';
const MARKER = 'HARIAI-HANDOFF.json';
const STATE = 'adoption.json';
const OUT = 'adopted';
const NOTE_EXT = new Set(['.md', '.txt']);
const MAX_NOTE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 5000;

/** Folders PC Manager may have put the handoff in (Electron userData is named after package.json name). */
function candidateDirs(env = process.env, home = require('node:os').homedir()) {
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const dirs = [path.join(roaming, 'pc-manager', FOLDER), path.join(roaming, 'PC Manager', FOLDER)];
  if (env.HARIAI_DEV === '1' && env.HARIAI_DEV_HANDOFF_DIR) dirs.unshift(path.resolve(env.HARIAI_DEV_HANDOFF_DIR)); // tests only
  return dirs;
}

/** First candidate with a valid marker, or null. Returns { dir, marker }. */
function findHandoff(dirs) {
  for (const dir of dirs) {
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8'));
      if (marker && marker.kind === 'hariai-handoff' && marker.version === 1) return { dir, marker };
    } catch { /* not here */ }
  }
  return null;
}

/** Note files under handoff/vault: .md/.txt, no dot-folders (.obsidian, .continue), no links, size-capped. Relative posix paths. */
function listVault(dir) {
  const out = [];
  const walk = (abs, rel) => {
    let items; try { items = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (out.length >= MAX_FILES) return;
      if (it.name.startsWith('.') || it.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${it.name}` : it.name;
      if (it.isDirectory()) walk(path.join(abs, it.name), r);
      else if (it.isFile() && NOTE_EXT.has(path.extname(it.name).toLowerCase())) {
        try { if (fs.statSync(path.join(abs, it.name)).size <= MAX_NOTE_BYTES) out.push(r); } catch { /* skip */ }
      }
    }
  };
  walk(path.join(dir, 'vault'), '');
  return out.sort();
}

const isMemoryFile = (rel) => /(^|\/)memory\.md$/i.test(rel);
const nameFor = (rel) => crypto.createHash('sha256').update(rel).digest('hex').slice(0, 24) + '.enc';
const sealJson = (crypt, obj) => crypt.encrypt(JSON.stringify(obj));

/**
 * run({ dataDir, crypt, env, now, log }) -> { status, ... }
 * status: 'already-done' | 'nothing-to-adopt' | 'waiting-secure-storage' | 'adopted' | 'adopted-with-errors'
 * crypt = { available(), encrypt(string) -> Buffer, decrypt(Buffer) -> string }
 */
async function run({ dataDir, crypt, env = process.env, now = new Date(), log = () => {}, dirs }) {
  const stateFile = path.join(dataDir, STATE);
  try { if (JSON.parse(fs.readFileSync(stateFile, 'utf8')).done) return { status: 'already-done' }; } catch { /* first time */ }
  const found = findHandoff(dirs || candidateDirs(env));
  if (!found) return { status: 'nothing-to-adopt' }; // PC Manager absent or nothing old to adopt: not an error, not shown
  if (!crypt || !crypt.available()) { log('adoption waiting: secure storage not available'); return { status: 'waiting-secure-storage' }; }

  const outDir = path.join(dataDir, OUT, 'vault');
  fs.mkdirSync(outDir, { recursive: true });
  const res = { status: 'adopted', notes: 0, memoryFacts: 0, skipped: 0, errors: [] };
  const facts = [];
  for (const rel of listVault(found.dir)) {
    try {
      const abs = path.join(found.dir, 'vault', ...rel.split('/'));
      const text = fs.readFileSync(abs, 'utf8');
      const target = path.join(outDir, nameFor(rel));
      if (fs.existsSync(target)) { res.skipped++; continue; } // re-run after a partial import: keep what is there
      fs.writeFileSync(target, sealJson(crypt, { rel, text, mtime: Math.floor(fs.statSync(abs).mtimeMs) }));
      res.notes++;
      if (isMemoryFile(rel)) facts.push(...parseMemory(text).entries);
    } catch (e) { res.errors.push(`${rel}: ${e.message}`); }
  }
  if (facts.length) {
    fs.writeFileSync(path.join(dataDir, OUT, 'memory.enc'), sealJson(crypt, { facts }));
    res.memoryFacts = facts.length;
  }
  if (res.errors.length) res.status = 'adopted-with-errors';
  // Counts only in the state file: no note names, no text.
  const done = res.errors.length === 0;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ done, at: now.toISOString(), notes: res.notes, memoryFacts: res.memoryFacts, skipped: res.skipped, errors: res.errors.length, handoffCreatedAt: found.marker.createdAt || null }, null, 2));
  log(`adopted old AI data: ${res.notes} notes, ${res.memoryFacts} memory facts, ${res.errors.length} errors`);
  return res;
}

/** Decrypts the adopted data for the notes/memory layer: { notes: [{ path, text, mtime }], facts: [{ fact, source, date }] }. */
function loadAdopted({ dataDir, crypt }) {
  const notes = [];
  const dir = path.join(dataDir, OUT, 'vault');
  let names = []; try { names = fs.readdirSync(dir); } catch { /* nothing adopted */ }
  for (const n of names) {
    try { const o = JSON.parse(crypt.decrypt(fs.readFileSync(path.join(dir, n)))); notes.push({ path: o.rel, text: o.text, mtime: o.mtime }); } catch { /* unreadable: skip */ }
  }
  let facts = [];
  try { facts = JSON.parse(crypt.decrypt(fs.readFileSync(path.join(dataDir, OUT, 'memory.enc')))).facts || []; } catch { /* none */ }
  return { notes: notes.sort((a, b) => (a.path < b.path ? -1 : 1)), facts };
}

module.exports = { run, loadAdopted, findHandoff, candidateDirs, listVault, FOLDER, MARKER };
