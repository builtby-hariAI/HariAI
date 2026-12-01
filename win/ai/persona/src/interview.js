// Built by Hari - MIT License
'use strict';
const { dateNow } = (() => { const d = (n = new Date()) => n.toISOString().slice(0, 10); return { dateNow: d }; })();

const QUESTIONS = [
  // batch 1: voice
  { id: 'q1', q: 'How would a close friend describe the way you talk, in a few words?' },
  { id: 'q2', q: 'Which phrases, slang or catchwords do you use a lot?' },
  { id: 'q3', q: 'What kind of jokes do you like (dry, silly, roasting, none)? Is roasting friends okay?' },
  { id: 'q4', q: 'Do you use emoji, and which ones? Do you write long messages or short ones?' },
  { id: 'q5', q: 'Should the assistant be blunt and no-nonsense, or warm and chatty?' },
  // batch 2: what matters
  { id: 'q6', q: 'What are you most into right now (projects, hobbies, topics)?' },
  { id: 'q7', q: 'What are your big goals this year?' },
  { id: 'q8', q: 'Which people matter most to you (first names or roles only, no contact details)?' },
  { id: 'q9', q: 'What do you want the assistant to help with most?' },
  { id: 'q10', q: 'What do you find boring or want less of?' },
  // batch 3: facts and rules
  { id: 'q11', q: 'Basic facts the assistant should always know (city, work or study, languages, routine)?' },
  { id: 'q12', q: 'What should the assistant ALWAYS do?' },
  { id: 'q13', q: 'What should the assistant NEVER do or say?' },
  { id: 'q14', q: 'Which topics are off limits?' },
  { id: 'q15', q: 'Anything else that makes you, you?' },
];

/** Interview mode: five questions at a time; any can be skipped. Answers are redacted when they enter the pipeline. */
class Interview {
  constructor({ batchSize = 5, questions = QUESTIONS, now = () => new Date() } = {}) {
    this.batchSize = batchSize; this.questions = questions; this.now = now; this.answers = [];
    this.skipped = new Set();
  }
  get remaining() { return this.questions.filter((q) => !this.#done(q.id)); }
  #done(id) { return this.skipped.has(id) || this.answers.some((a) => a.id === id); }
  /** The next (up to) five unanswered questions. Empty array when finished. */
  nextBatch() { return this.remaining.slice(0, this.batchSize).map(({ id, q }) => ({ id, q })); }
  answer(id, text) {
    const q = this.questions.find((x) => x.id === id);
    if (!q) throw new Error(`unknown question ${id}`);
    const t = String(text || '').trim();
    if (!t) { this.skipped.add(id); return; }
    this.answers = this.answers.filter((a) => a.id !== id);
    this.answers.push({ id, q: q.q, a: t, date: dateNow(this.now()) });
  }
  get finished() { return this.remaining.length === 0; }
  /** Source object for the pipeline. */
  asSource() { return { type: 'interview', answers: this.answers.slice() }; }
}

module.exports = { Interview, QUESTIONS };
