---
tags: [skill]
mode: Agent
type: skill
summary: "Health check for the AI wiki: broken links, orphans and gaps."
---
# Lint the wiki

**What it does:** Health check the AI wiki: broken links, orphans, contradictions, missing pages.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Agent**. Then type `/Wiki lint` in the Continue chat. Attach notes with `@` > Files.

Back to [[Skills MOC]]

## Prompt
```text
Run a wiki health check following `10 Wiki/AGENTS.md`, Workflow 3: Lint.

1. If `10 Wiki/lint-report.md` exists, read it first. (It is made by `10 Wiki/tools/wiki-lint.ps1`; you may run `powershell -ExecutionPolicy Bypass -File "10 Wiki/tools/wiki-lint.ps1"` in the terminal if I allow it.)
2. Read `10 Wiki/index.md`, then the pages one or two at a time.
3. Report: broken links, orphan pages, pages missing from the index, contradictions, facts without a citation, concepts that deserve their own page.
4. Suggest 3 new questions or sources to add.
5. Fix nothing until I say which fixes to do. Then append a lint entry to `10 Wiki/log.md`.
```
