// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'data', 'persona.md');

/** System prompt from data/persona.md; {{name}} comes from config. */
function buildSystemPrompt({ name = 'friend', memoryFacts = [], file = FILE } = {}) {
  const clean = String(name).replace(/[^\p{L}\p{N} '._-]/gu, '').trim().slice(0, 40) || 'friend';
  let text = fs.readFileSync(file, 'utf8').replace(/^<!--[\s\S]*?-->\s*/, '').replaceAll('{{name}}', clean).trim();
  if (memoryFacts.length) text += `\n\nThings you remember about ${clean}:\n` + memoryFacts.slice(0, 20).map((f) => `- ${f}`).join('\n');
  return text;
}
module.exports = { buildSystemPrompt };
