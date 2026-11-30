---
tags: [skill]
mode: Agent
type: skill
summary: "Ask a question about all your notes and get an answer with links to the notes used."
---
# Ask my notes

**What it does:** Ask a question about all your notes. The AI reads the wiki index first and cites pages.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Agent**. Then type `/Wiki ask` in the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Answer my question using my notes, following `10 Wiki/AGENTS.md`, Workflow 2: Query.

1. Read `10 Wiki/index.md` and pick the 2 to 4 most relevant pages. Read them.
2. If the index is not enough, search the vault for a keyword from my question.
3. Answer in plain words, short, and cite the notes you used like [[Page Name]].
4. If my notes do not cover it, say so, then give a short general answer marked "Not from your notes".
5. If I reply "file this", save the answer to `10 Wiki/wiki/answers/`, add it to `10 Wiki/index.md` and append a query entry to `10 Wiki/log.md`.

My question:
```
