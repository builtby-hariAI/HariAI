---
tags: [skill]
mode: Chat
type: skill
summary: "Walks through code in small chunks in plain words."
---
# Explain code

**What it does:** Understand code line by line (homework, examples, open source).

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Chat**. Then copy the prompt below into the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Explain the code I attached or selected, for a learner.

1. One sentence: what it does overall.
2. Walk through it in small chunks: quote 1 to 5 lines, then explain them in plain words.
3. Point out the data structures used and the Big O of the main parts.
4. Common mistakes or edge cases this code might miss (empty input, off by one, wrong types).
5. One small change I could make to test my understanding.

Do not rewrite the whole thing unless I ask.
```
