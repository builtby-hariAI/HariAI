<!-- Built by Hari - MIT License -->
# personality.md format (HariAI persona builder)

Private by design: LOCAL only, never committed, never synced unless the user ticks "sync this profile".

## Location
- Windows: `%APPDATA%\HariAI\personality.md`
- Mac: `~/Library/Application Support/HariAI/personality.md`
- Linux: `$XDG_DATA_HOME/HariAI/` (default `~/.local/share/HariAI/`)
- Next to it: `personality.meta.json` (`{"sync": false, "updated": "..."}`) and a `.gitignore` listing both. Sync code must call `isSyncEnabled(dir)` and skip the profile unless it returns true. File mode 0600, atomic write.

## File layout
```
# Personality profile (private)
<!-- hariai-persona v1; generated YYYY-MM-DD; ... -->
Built from: notes vault, exported chat, interview

## How I talk          (tone, phrases, humour, emoji habits; first bullets are computed locally from own messages)
## What I care about
## Facts               (one memory.md line each, see below)
## Do's and don'ts     (### Do / ### Don't bullet lists)
```
Only sections the user approved or edited appear; rejected sections are omitted.

## Facts lines
Exactly the memory.md format from `win/ai/core` (CONVENTIONS.md):
`- <fact> (source: local|owner, date: YYYY-MM-DD)`
- `owner`: from the user's interview answers or their own edits. `local`: derived by the local model from notes/chats. Date = newest source date for that chunk, else the day of the run.
- Lines that look like secrets (password, token, card, ...) are dropped.

## Sources
| Source | Notes |
|---|---|
| Vault (Obsidian/Markdown folder) | `.md`/`.markdown`/`.txt`, frontmatter stripped; skips dot-folders, `.obsidian`, `.git`, `.trash`, symlinks, files over 1 MB. Exclude any folder/file by relative path (either slash style, case-insensitive). |
| WhatsApp `.txt` | Android (`12/03/2024, 10:15 - Name: text`) and iOS (`[12/03/2024, 10:15:30] Name: text`) exports; multi-line messages; media/system lines skipped. |
| iMessage CSV | Header-detected columns: text/body/message, date, sender, is_from_me or type/direction. |
| iMessage HTML | `sent`/`received` blocks with `timestamp`, `sender`, `bubble` classes (imessage-exporter style). |
| Discord JSON | DiscordChatExporter (`messages[]`, bots skipped) or the official data package (`Timestamp`/`Contents`, all treated as the owner's). |
| Plain text | One document. |
| Interview | 15 questions asked 5 at a time; any can be skipped. |

For chats only the owner's own messages are used (pick which author is "me"; iMessage/Discord package are detected). Other people's messages are dropped before anything else happens.

## Pipeline and guarantees
1. User picks sources; `preview()` shows counts, folders, authors and date range (never text); folders/files can be excluded.
2. Text is read and **redacted immediately** (emails, phone numbers, card numbers, street addresses and postcodes, IBANs become `[email]`, `[phone]`, `[card]`, `[address]`, `[iban]`), then chunked (default 6000 chars, max 30 chunks, evenly sampled).
3. An injected provider summarises each chunk per section. Built-in provider is local Ollama on a loopback host; a non-loopback host or `local:false` provider is refused unless `allowCloud: true` (explicit user opt-in).
4. Each section is a draft with status `pending`; the user approves, edits (redacted again; Facts lines normalised to memory.md format) or rejects it.
5. `save()` refuses while any section is pending; writes only approved/edited sections.
