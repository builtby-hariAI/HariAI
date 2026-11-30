---
tags: [skill, convention]
summary: What standing facts are, where they live, and the rules for adding one so the local AI never mixes things up.
type: skill
---
# Standing facts (how they work)

Back to [[Skills MOC]]

**Standing facts** are a short list of things {{AI_NAME}} must always get right. They go into every prompt, so the small local model sees them every single time, even when it doesn't search your notes.

## Where they live
At the top of `02 Areas/Me/Profile.md`, under a heading `## Standing facts`. That's the only place. Other notes can link to it but don't copy the list.

## What belongs there
- Things that are easy to mix up: "Two friends called Alex: Alex P (college) and Alex R (work). Never merge them."
- Decisions you already made: "Budget for eating out is 300 a month."
- Rules for the AI: "Never suggest selling my car." "Work stuff never goes in notes."
- Labels: "Numbers in the weekly note are estimates unless they come from an import."

## What does not
- Everyday facts (those go in the rest of the Profile, the memory step handles them).
- Anything private: passwords, account or card numbers, IDs, addresses, other people's contact details. Those never go anywhere in the vault.

## Rules
1. **Short.** One line each, max about 10 lines total. A small model with 32K context can't afford a long list in every prompt.
2. **Written by you, or approved by you.** The AI can suggest one ("want me to add this as a standing fact?") but only adds it when you say yes.
3. **Wins over everything else.** If a note disagrees with a standing fact, the standing fact wins and the AI tells you about the other note.
4. **Say UNKNOWN, don't guess.** If two notes disagree and there's no standing fact, the AI writes both and marks it UNKNOWN until you answer.
5. **Date it.** End each line with `(since YYYY-MM)` so stale ones are easy to spot during a [[Vault health check]].

## Format
```markdown
## Standing facts
- Alex P is my college friend, Alex R is my coworker. Never merge them. (since 2026-12)
- Eating out budget: 300 a month. (since 2026-12)
```
