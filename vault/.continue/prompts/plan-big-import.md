---
name: Plan a big import
description: Look at a big export (chats, notes app, Takeout, LinkedIn...) and show a plan first. Nothing gets written until I say go.
invokable: true
---

I want to bring a big export into my vault. Attach it or tell me the folder. **Plan first, write nothing yet.**

1. Look at the structure only: list the files, count them, peek at 2 or 3 to see the format. Don't read everything (you have about 32K tokens).
2. Show me a short plan:
   - what this export is and the date range it covers
   - which notes you'd create or update, and where (for example: summaries in `10 Wiki/raw/` + `10 Wiki/wiki/sources/`, people and projects in `10 Wiki/wiki/concepts/`, old notes into `00 Inbox` to sort)
   - roughly how many notes, and how many batches (one batch = about 5 files or 10 small items)
   - what you'd skip, and why (quick one-off questions, spam, duplicates, anything private)
   - anything you're unsure about, as a question
3. Wait for me to say go (or change the plan).
4. Then work in batches. After each batch: one line saying what you did and how many are left. Stop if I say stop.
5. Every note you make links back to where it came from, and gets a one-line `summary:` property.
6. At the end: update `10 Wiki/index.md` if you touched the wiki, and append to `10 Wiki/log.md`: `## [today's date] ingest | <export name>` with 1 to 3 bullets.

Notes:
- Bank CSVs, Apple Health and Spotify don't need this: drop them in `00 Inbox/Imports/` and {{APP_NAME}} imports them by itself.
- Never copy passwords, account or card numbers, IDs, addresses, other people's contact details or work-confidential info into notes. Skip them and tell me how many you skipped.
- Never edit the original export files.
