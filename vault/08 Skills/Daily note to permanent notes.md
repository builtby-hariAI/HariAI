---
tags: [skill]
mode: Chat
type: skill
summary: "Turns today's daily note into one to three permanent notes."
---
# Daily note to permanent notes

**What it does:** Turn today's daily note into 1 to 3 permanent (Zettelkasten) notes.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Chat**. Then type `/Daily to permanent notes` in the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Read the daily note I attached. Find the 1 to 3 ideas most worth keeping long term (things I learned or thought, not to-dos).

For each one, draft a permanent note:
- Title: one full sentence claim, like "Hash maps trade memory for speed".
- Body: 3 to 8 sentences in plain words, as if I'm explaining to a friend.
- **Related:** 1 to 3 [[wikilinks]] to notes or concepts that probably exist (guess sensible names).
- **Why I care:** one line.

Use this property block at the top of each:
---
tags: [permanent]
created: today's date
source: "[[the daily note name]]"
---

Show them in chat. I will paste the good ones into `06 Zettelkasten`. (In Agent mode, create them there only if I say "save them".)
```
