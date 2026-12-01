// Built by Hari - MIT License
'use strict';
/**
 * Parsers for exported chats. Every parser returns
 *   { format, messages: [{ ts: string|null, date: 'YYYY-MM-DD'|null, author: string, text: string, fromMe?: boolean }] }
 * Nothing is redacted here; redaction happens in the pipeline right after parsing.
 */

const decodeEntities = (s) => s
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');
const stripTags = (s) => decodeEntities(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
const stripBom = (s) => s.replace(/^﻿/, '');

/** Best-effort ISO date from "12/03/2024", "2024-03-12", "3/12/24", "2024-03-12T10:00:00Z". Null if unsure. */
function isoDate(raw) {
  if (!raw) return null;
  let m = String(raw).match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = String(raw).match(/(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})/);
  if (!m) return null;
  const [a, b] = [+m[1], +m[2]];
  let y = +m[3];
  if (y < 100) y += 2000;
  let d = a, mo = b; // day-first unless the data says otherwise
  if (b > 12 && a <= 12) { mo = a; d = b; }
  if (mo > 12 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// ---------- WhatsApp .txt ----------
const TIME = '(\\d{1,2}[:.]\\d{2}(?::\\d{2})?(?:\\s?[AaPp]\\.?[Mm]\\.?)?)';
const DATE = '(\\d{1,4}[/.]\\d{1,2}[/.]\\d{2,4})';
const WA_ANDROID = new RegExp(`^${DATE},?\\s+${TIME}\\s+-\\s+(.*)$`);
const WA_IOS = new RegExp(`^\\[${DATE},?\\s+${TIME}\\]\\s+(.*)$`);
const WA_SKIP = /(<Media omitted>|<attached:|image omitted|video omitted|sticker omitted|audio omitted|GIF omitted|This message was deleted|You deleted this message|Messages and calls are end-to-end encrypted|<This message was edited>)/i;

function parseWhatsApp(text) {
  const messages = [];
  let cur = null;
  const flush = () => { if (cur && cur.text.trim() && !WA_SKIP.test(cur.text)) { cur.text = cur.text.trim(); messages.push(cur); } cur = null; };
  for (const rawLine of stripBom(text).split(/\r?\n/)) {
    const line = rawLine.replace(/ /g, ' ').replace(/[‎‏]/g, '');
    const m = line.match(WA_IOS) || line.match(WA_ANDROID);
    if (m) {
      flush();
      const rest = m[3];
      const i = rest.indexOf(': ');
      if (i < 1) { cur = null; continue; } // system line (joined, changed subject...)
      cur = { ts: `${m[1]} ${m[2]}`, date: isoDate(m[1]), author: rest.slice(0, i).trim(), text: rest.slice(i + 2) };
    } else if (cur) cur.text += '\n' + line;
  }
  flush();
  return { format: 'whatsapp', messages };
}

// ---------- CSV (RFC 4180-ish) ----------
function parseCsvRows(text) {
  const rows = []; let row = [], f = '', q = false;
  const s = stripBom(text);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else f += c;
  }
  row.push(f); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const col = (hdr, names) => { for (const n of names) { const i = hdr.findIndex((h) => h === n); if (i >= 0) return i; } return hdr.findIndex((h) => names.some((n) => h.includes(n))); };

/** Handles exporters with headers like "Message Date,Sender Name,Text,Type" or "date,sender,is_from_me,text". */
function parseImessageCsv(text) {
  const rows = parseCsvRows(text);
  if (!rows.length) return { format: 'imessage-csv', messages: [] };
  const hdr = rows[0].map((h) => h.trim().toLowerCase());
  const iText = col(hdr, ['text', 'body', 'message']);
  const iDate = col(hdr, ['date', 'time']);
  const iFrom = col(hdr, ['is_from_me', 'is from me', 'from me']);
  const iType = hdr.findIndex((h) => h === 'type' || h === 'direction' || h === 'message type');
  const iSender = col(hdr, ['sender name', 'sender', 'from', 'handle', 'contact']);
  if (iText < 0) throw new Error('imessage csv: no text/body column found');
  const messages = [];
  for (const r of rows.slice(1)) {
    const t = (r[iText] || '').trim();
    if (!t || t === '￼') continue;
    let fromMe = null;
    if (iFrom >= 0) fromMe = /^(1|true|yes)$/i.test((r[iFrom] || '').trim());
    else if (iType >= 0) { const v = (r[iType] || '').toLowerCase(); if (/outgoing|sent/.test(v)) fromMe = true; else if (/incoming|received/.test(v)) fromMe = false; }
    const sender = iSender >= 0 && iSender !== iText ? (r[iSender] || '').trim() : '';
    if (fromMe === null && /^me$/i.test(sender)) fromMe = true;
    const ts = iDate >= 0 ? (r[iDate] || '').trim() : null;
    messages.push({ ts, date: isoDate(ts), author: fromMe ? 'Me' : (sender || 'Them'), text: t, fromMe: fromMe === true });
  }
  return { format: 'imessage-csv', messages };
}

/** imessage-exporter / iMazing style HTML: blocks with class "sent"/"received", a timestamp span, sender span and bubble spans. */
function parseImessageHtml(html) {
  const messages = [];
  const blockRe = /<div[^>]*class="[^"]*\b(sent|received)\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\b(?:sent|received)\b|$)/gi;
  let m;
  while ((m = blockRe.exec(html))) {
    const body = m[2];
    const ts = (body.match(/class="[^"]*timestamp[^"]*"[^>]*>([\s\S]*?)<\/(?:span|a|div)>/i) || [])[1];
    const sender = (body.match(/class="[^"]*sender[^"]*"[^>]*>([\s\S]*?)<\/span>/i) || [])[1];
    const parts = [...body.matchAll(/class="[^"]*\bbubble\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|p)>/gi)].map((x) => stripTags(x[1])).filter(Boolean);
    const text = parts.join('\n').trim();
    if (!text) continue;
    const fromMe = m[1].toLowerCase() === 'sent';
    const tsText = ts ? stripTags(ts) : null;
    messages.push({ ts: tsText, date: isoDate(tsText), author: fromMe ? 'Me' : (sender ? stripTags(sender) : 'Them'), text, fromMe });
  }
  return { format: 'imessage-html', messages };
}

// ---------- Discord ----------
/** DiscordChatExporter ({messages:[{author:{name}}]}) or the official data package (array of {Timestamp, Contents}). */
function parseDiscord(text) {
  const data = JSON.parse(stripBom(text));
  const list = Array.isArray(data) ? data : (data.messages || []);
  const messages = [];
  for (const x of list) {
    const content = (x.content ?? x.Contents ?? '').toString().trim();
    if (!content) continue;
    const a = x.author || {};
    if (a.isBot) continue;
    const ts = x.timestamp || x.Timestamp || null;
    const own = x.Contents !== undefined; // data package only holds the owner's messages
    messages.push({ ts, date: isoDate(ts), author: own ? 'Me' : (a.nickname || a.name || 'Unknown'), text: content, fromMe: own });
  }
  return { format: 'discord', messages };
}

// ---------- plain text ----------
function parsePlainText(text) {
  const t = stripBom(text).replace(/\r\n/g, '\n').trim();
  return { format: 'text', messages: t ? [{ ts: null, date: null, author: 'Me', text: t, fromMe: true }] : [] };
}

/** Guess a parser from filename + content. */
function detectFormat(name, text) {
  const ext = (String(name).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  const lines = stripBom(text).slice(0, 4000).split(/\r?\n/).map((l) => l.replace(/ /g, ' ').replace(/[‎‏]/g, ''));
  if (ext === 'json') return 'discord';
  if (ext === 'csv') return 'imessage-csv';
  if (ext === 'html' || ext === 'htm') return 'imessage-html';
  if (lines.some((l) => WA_IOS.test(l) || WA_ANDROID.test(l))) return 'whatsapp';
  return 'text';
}

const PARSERS = { whatsapp: parseWhatsApp, 'imessage-csv': parseImessageCsv, 'imessage-html': parseImessageHtml, discord: parseDiscord, text: parsePlainText };
function parseChat(format, text) {
  const p = PARSERS[format];
  if (!p) throw new Error(`unknown chat format: ${format}`);
  return p(text);
}

module.exports = { parseChat, detectFormat, parseWhatsApp, parseImessageCsv, parseImessageHtml, parseDiscord, parsePlainText, parseCsvRows, isoDate };
