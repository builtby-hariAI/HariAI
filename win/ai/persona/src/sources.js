// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseChat, detectFormat } = require('./parsers');
const { redact } = require('./redact');

const MAX_FILE = 1024 * 1024; // skip notes larger than 1 MB (usually attachments/dumps)
const NOTE_EXT = new Set(['.md', '.markdown', '.txt']);
const DEFAULT_SKIP_DIRS = new Set(['.obsidian', '.git', '.trash', 'node_modules', '.stfolder', '_attachments']);

/** Normalise to forward slashes + lower case so excludes work for both "Private\\Diary" (Windows) and "Private/Diary" (Mac). */
const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '').toLowerCase();

function isExcluded(rel, excludes) {
  const r = norm(rel);
  return excludes.some((e) => { const x = norm(e); return x && (r === x || r.startsWith(x + '/')); });
}

/** Walk a vault. Never follows symlinks, never reads contents. */
function scanVault(root, excludes = []) {
  const files = [];
  const folders = {};
  let skipped = 0;
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) { skipped++; continue; }
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || DEFAULT_SKIP_DIRS.has(e.name) || isExcluded(r, excludes)) { skipped++; continue; }
        walk(path.join(dir, e.name), r);
      } else if (e.isFile() && NOTE_EXT.has(path.extname(e.name).toLowerCase())) {
        if (isExcluded(r, excludes)) { skipped++; continue; }
        const st = fs.statSync(path.join(dir, e.name));
        if (st.size > MAX_FILE || st.size === 0) { skipped++; continue; }
        files.push({ rel: r, abs: path.join(dir, e.name), size: st.size, date: st.mtime.toISOString().slice(0, 10) });
        const top = rel ? r.split('/')[0] : '(root)';
        folders[top] = (folders[top] || 0) + 1;
      }
    }
  };
  walk(root, '');
  return { files, folders, skipped };
}

const stripFrontmatter = (t) => t.replace(/^﻿/, '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

/** Returns the info shown to the user BEFORE anything is summarised. Contains counts and names only, never note text. */
function previewSource(src) {
  const ex = src.excludes || [];
  if (src.type === 'vault') {
    const { files, folders, skipped } = scanVault(src.path, ex);
    return { type: 'vault', path: src.path, files: files.length, bytes: files.reduce((a, f) => a + f.size, 0), folders, skipped, excludes: ex };
  }
  if (src.type === 'chat' || src.type === 'text') {
    const text = fs.readFileSync(src.path, 'utf8');
    const format = src.type === 'text' ? 'text' : (src.format || detectFormat(src.path, text));
    const { messages } = parseChat(format, text);
    const authors = {};
    for (const m of messages) authors[m.author] = (authors[m.author] || 0) + 1;
    const dates = messages.map((m) => m.date).filter(Boolean).sort();
    const hasOwnerFlag = messages.some((m) => m.fromMe);
    const me = ownerNames(src);
    return {
      type: src.type, path: src.path, format, messages: messages.length, authors,
      from: dates[0] || null, to: dates[dates.length - 1] || null,
      needsMe: !hasOwnerFlag && me.length === 0 && Object.keys(authors).length > 0, excludes: ex,
    };
  }
  if (src.type === 'interview') return { type: 'interview', answers: src.answers.length };
  throw new Error(`unknown source type: ${src.type}`);
}

const ownerNames = (src) => [].concat(src.me || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean);

/**
 * Load a source as redacted units { text, date, owner }.
 * Chats: ONLY the owner's own messages are used; other people's words are dropped.
 */
function loadUnits(src) {
  if (src.type === 'vault') {
    return scanVault(src.path, src.excludes || []).files.map((f) => ({
      text: redact(stripFrontmatter(fs.readFileSync(f.abs, 'utf8'))).trim(), date: f.date, owner: false, kind: 'note', label: f.rel,
    })).filter((u) => u.text);
  }
  if (src.type === 'chat' || src.type === 'text') {
    const text = fs.readFileSync(src.path, 'utf8');
    const format = src.type === 'text' ? 'text' : (src.format || detectFormat(src.path, text));
    const { messages } = parseChat(format, text);
    const me = ownerNames(src);
    const own = messages.filter((m) => m.fromMe || me.includes(m.author.toLowerCase()));
    if (src.type === 'chat' && !own.length && messages.length) throw new Error('no messages matched "me"; pick which name is yours');
    return own.map((m) => ({ text: redact(m.text).trim(), date: m.date, owner: false, kind: 'chat', label: format })).filter((u) => u.text);
  }
  if (src.type === 'interview') return src.answers.map((a) => ({ text: redact(`Q: ${a.q}\nA: ${a.a}`), date: a.date, owner: true, kind: 'interview', label: 'interview' }));
  throw new Error(`unknown source type: ${src.type}`);
}

/** Pack units into chunks of at most `size` chars, keeping the newest date of each chunk. Evenly samples down to `maxChunks`. */
function chunkUnits(units, size = 6000, maxChunks = 30) {
  const chunks = [];
  let cur = null;
  const push = () => { if (cur && cur.text.trim()) chunks.push(cur); cur = null; };
  for (const u of units) {
    const pieces = [];
    for (let i = 0; i < u.text.length; i += size) pieces.push(u.text.slice(i, i + size));
    for (const p of pieces) {
      if (cur && (cur.text.length + p.length + 2 > size || cur.owner !== u.owner)) push();
      cur = cur || { text: '', date: null, owner: u.owner };
      cur.text += (cur.text ? '\n\n' : '') + p;
      if (u.date && (!cur.date || u.date > cur.date)) cur.date = u.date;
    }
  }
  push();
  if (chunks.length <= maxChunks) return chunks;
  const out = [];
  for (let i = 0; i < maxChunks; i++) out.push(chunks[Math.floor((i * chunks.length) / maxChunks)]);
  return out;
}

module.exports = { scanVault, previewSource, loadUnits, chunkUnits, isExcluded, norm };
