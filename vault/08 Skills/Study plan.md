---
tags: [skill]
mode: Chat
type: skill
summary: "Builds a day by day study plan from your notes."
---
# Study plan

**What it does:** Build a day by day plan for an exam or assignment from your notes.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Chat**. Then copy the prompt below into the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Make me a study plan for the exam or assignment below, using the notes I attached (lecture notes, class MOC, flashcards).

Ask me first, in one message, only for what is missing: the date, the topics, and how many hours a day I have.

Then give:
1. A day by day table: day, topic, minutes, practice task, which note to review.
2. Sessions of 25 to 50 minutes with breaks. Hardest topics early.
3. Flashcard review every day (use the /Flashcards prompt for topics without cards).
4. The last day is light: a self-test of 5 questions and rest.
```
