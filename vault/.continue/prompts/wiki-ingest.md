---
name: Wiki ingest
description: Add one raw source to the AI wiki (Karpathy style). Attach the raw file with @.
invokable: true
---

Follow the rules in `10 Wiki/AGENTS.md`, Workflow 1: Ingest. Read that file first if you have not yet in this chat.

Source to ingest: the file I attached (it lives in `10 Wiki/raw/`). Never edit it.

Work in small steps:
1. Read `10 Wiki/index.md`.
2. Read the source. Tell me 3 to 5 key takeaways and the concept pages you will create or update (max 5).
3. Create the summary page in `10 Wiki/wiki/sources/`.
4. Create or update the concept pages in `10 Wiki/wiki/concepts/`. Every fact gets a citation like ([[raw file name]]).
5. Update `10 Wiki/index.md`.
6. Append one entry to the bottom of `10 Wiki/log.md`: `## [today's date] ingest | raw file name`.
7. End with a short list of what changed.
