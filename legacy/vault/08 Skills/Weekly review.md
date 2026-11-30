---
tags: [skill]
mode: Chat
type: skill
summary: "Helps you do your weekly review from your daily notes."
---
# Weekly review

**What it does:** Help me do my weekly review from my last daily notes.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Chat**. Then type `/Weekly review` in the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Help me do my weekly review. I attached my daily notes from this week (or my Weekly Review note).

Give me, short:
1. **Wins** (3 bullets) and **what drained me** (2 bullets), from the notes.
2. **Numbers**: average mood, sleep hours, study minutes and gaming minutes from the properties, as a small table. Then one honest observation about the trend.
3. **Open loops**: unchecked to-dos and things I said I would do.
4. **Ideas worth a permanent note** (up to 3).
5. **Suggested top 3 for next week.**

Be kind but honest. No lecture.
```
