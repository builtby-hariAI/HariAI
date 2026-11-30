// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'data', 'persona.md');

/** System prompt from data/persona.md; {{name}} comes from config. */
function buildSystemPrompt({ name = 'friend', memoryFacts = [], file = FILE, spoken = false, personality = '' } = {}) {
  const clean = String(name).replace(/[^\p{L}\p{N} '._-]/gu, '').trim().slice(0, 40) || 'friend';
  let text = fs.readFileSync(file, 'utf8').replace(/^<!--[\s\S]*?-->\s*/, '').replaceAll('{{name}}', clean).trim();
  if (memoryFacts.length) text += `\n\nThings you remember about ${clean}:\n` + memoryFacts.slice(0, 20).map((f) => `- ${f}`).join('\n');
  const prof = String(personality || '').trim();
  if (prof) text += `\n\nPrivate personality profile of ${clean} (how they talk and what they like; use it to sound natural, never quote it back):\n` + prof.slice(0, 4000);
  text += spoken
    ? '\n\nThis answer will be read aloud: reply in one to three short plain sentences, no lists, no markdown, no links.'
    : '\n\nThis was typed: give a complete, detailed answer when the question needs one (lists and steps are fine).';
  return text;
}
module.exports = { buildSystemPrompt };
