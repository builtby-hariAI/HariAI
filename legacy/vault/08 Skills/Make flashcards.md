---
tags: [skill]
mode: Chat
type: skill
summary: "Makes 10 foldable study flashcards from a note."
---
# Make flashcards

**What it does:** Make 10 study flashcards from the attached note, as foldable Obsidian callouts.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Chat**. Then type `/Flashcards` in the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Make 10 flashcards from the note I attached. Only use facts from the note.

Format each card exactly like this so it folds in Obsidian (the answer stays hidden until I click):

> [!question]- Question text here?
> Answer in one or two short sentences.

Mix the types: 4 definitions, 3 "why" or "when would you use" questions, 3 small problems (for code topics: "what is the Big O of..." or "what does this print"). Put the hardest cards last.
```
