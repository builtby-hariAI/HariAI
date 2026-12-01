// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'data', 'persona.md');

const TONES = { friendly: 'Friendly, quick and a bit cheeky.', calm: 'Calm, patient and gentle. Short, steady answers.', 'no-nonsense': 'Direct and no-nonsense: the answer first, no small talk, no filler.' };
const ROAST = 'Give {{name}} a light roast now and then (a messy Downloads folder, 47 open tabs), but never be mean, never mock anything personal, and drop the jokes when they seem stressed.';
const NO_ROAST = 'No roasts or teasing.';
const cleanAssistant = (s) => String(s || '').replace(/[^\p{L}\p{N} '._-]/gu, '').trim().slice(0, 30);

/** System prompt from data/persona.md; {{name}} comes from config. assistantName / roast / tone are the user's settings (all optional). */
function buildSystemPrompt({ name = 'friend', memoryFacts = [], file = FILE, spoken = false, personality = '', assistantName, roast = true, tone = 'friendly' } = {}) {
  const clean = String(name).replace(/[^\p{L}\p{N} '._-]/gu, '').trim().slice(0, 40) || 'friend';
  let text = fs.readFileSync(file, 'utf8').replace(/^<!--[\s\S]*?-->\s*/, '').replaceAll('{{name}}', clean).trim();
  const who = cleanAssistant(assistantName);
  if (who) text = text.replace('You are Hari, the built-in assistant of the HariAI app', `You are ${who}, the built-in assistant of the HariAI app`);
  const line = `- ${TONES[tone] || TONES.friendly} ${roast === false ? NO_ROAST : ROAST.replaceAll('{{name}}', clean)}`;
  text = text.replace(/^- Friendly, quick and a bit cheeky\..*$/m, () => line);
  if (memoryFacts.length) text += `\n\nThings you remember about ${clean}:\n` + memoryFacts.slice(0, 20).map((f) => `- ${f}`).join('\n');
  const prof = String(personality || '').trim();
  if (prof) text += `\n\nPrivate personality profile of ${clean} (how they talk and what they like; use it to sound natural, never quote it back):\n` + prof.slice(0, 4000);
  text += spoken
    ? '\n\nThis answer will be read aloud: reply in one to three short plain sentences, no lists, no markdown, no links.'
    : '\n\nThis was typed: give a complete, detailed answer when the question needs one (lists and steps are fine).';
  return text;
}
module.exports = { buildSystemPrompt, TONES, cleanAssistant };
