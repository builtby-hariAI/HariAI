---
tags: [skill]
mode: Agent
summary: Checks the whole vault for contradictions, stale claims, thin notes, missing summaries, orphans and broken links, then fixes only what you pick.
type: skill
---
# Vault health check

**What it does:** Checks the whole vault for contradictions, stale claims, thin notes, missing summaries, orphans and broken links, then fixes only what you pick.

**How to use:** open VS Code with the {{AI_NAME}} folder, Ctrl+L, model **1 Smart**, mode **Agent**. Then type `/Vault health check` in the Continue chat.

Back to [[Skills MOC]]

## Prompt
````text
Do a health check of my whole vault (not just `10 Wiki`). You have about 32K tokens, so work in small batches and never read more than 5 notes at once.

1. If `10 Wiki/lint-report.md` exists, read it first (broken links, orphans, pages missing from the index). Don't redo that work.
2. Read `10 Wiki/index.md` and `02 Areas/Me/Profile.md` (if it exists). Then list the folders and note names so you know what is there.
3. Look for, one folder at a time:
   - **Contradictions**: two notes saying different things about me or my stuff (dates, numbers, decisions). Quote both lines.
   - **Stale claims**: things that say "currently", "next week", "plan to" with a date that has passed.
   - **Thin notes**: notes with almost nothing in them (the "Thin notes" view in [[Brain Health]] lists them).
   - **Missing summary**: wiki pages without a one-line `summary:` property.
   - **Orphans**: notes nothing links to, and notes that link to nothing.
   - **Broken links**: `[[links]]` to notes that don't exist.
   - **Missing pages**: a person, tool, project or idea mentioned in 3 or more notes that has no page of its own.
   - **UNKNOWN lines**: anything marked UNKNOWN that a quick question to me could fix.
4. Give me one short report, grouped by the headings above, max 5 items each, most useful first. For each item: the note(s) as [[links]] and a one-line suggested fix. Mark fixes that are safe (adding a summary, fixing a link typo) vs ones that need me (which of two facts is true).
5. End with up to 3 questions for me that would fill the biggest gaps.
6. Change nothing until I say which fixes to do. Never touch `10 Wiki/raw/`, never delete a note (suggest `04 Archive` instead), and never edit inside the `<!-- auto-profile -->` block of my Profile.
7. After you fix things, append one line to the bottom of `10 Wiki/log.md`: `## [today's date] lint | Vault health check` with 1 to 3 bullets of what changed.

Keep it short and chill. No long dashes.
````
