---
tags: [skill]
mode: Chat
type: skill
summary: "Cleans messy lecture notes into a tidy lecture note."
---
# Summarise a lecture

**What it does:** Turn messy lecture notes into a clean lecture note with summary, definitions and questions.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Chat**. Then type `/Lecture to notes` in the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Clean up the lecture notes I attached (or pasted) into my Lecture note format. Keep my meaning; don't add facts that are not in the notes.

Give back markdown with these sections:
## Key ideas (in my own words)  (5 to 8 bullets)
## Definitions  (**term**: meaning)
## Code or examples  (fix obvious typos in code, keep it runnable)
## Questions I still have  (things that look unclear or missing)
## Summary  (3 sentences)
## Links  (suggest 2 to 4 [[wikilinks]] to concepts this lecture touches)

Keep it short. Mark anything you are unsure about with "(check)".
```
