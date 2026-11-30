---
tags: [start]
type: guide
summary: "Your welcome page: what a second brain is, the daily habit, where things go, and how to ask your local AI about your notes."
---
# {{AI_NAME}}: Start Here

Hi {{OWNER_PLAIN}}! This is **{{AI_NAME}}**, your **second brain**: one place on your own PC where everything you learn, plan and think about gets written down, linked together and found again later. It is plain text files, it works offline, and nothing here goes to any cloud.

> [!tip] First time? Open it in Obsidian
> Open Obsidian, choose **Open folder as vault**, and pick the **{{AI_NAME}}** folder (full path `{{PROFILE}}\Developer\{{AI_NAME}}`; Set-Drives has already moved it there). The vault is called {{AI_NAME}}. Then come back to this note.

Your dashboard is [[Home]]. It is bookmarked (star icon on the left).

## What is a second brain?
Your head is great for *having* ideas and bad at *storing* them. A second brain stores them for you:
- **Capture** anything quickly (a lecture idea, a link, a to do).
- **Organize** it later into the right folder.
- **Connect** notes with links like `[[Big O notation]]`, so ideas find each other.
- **Use** it: study, write, plan, and ask your local AI questions about your own notes.

## The daily 5 minute habit
1. Press **Ctrl+P**, type `daily`, choose **Daily notes: Open today's daily note**. (Or click the calendar icon on the left.)
2. Fill in the top: mood, sleep, top 3 for today.
3. During the day, dump anything into it or into `00 Inbox`. Don't sort yet.
4. Before bed, 2 minutes: tick what you did, add the numbers (study minutes, gaming minutes). After a month the [[Home]] dashboard shows your trends.

Once a week (Sunday works), make a note from the **Weekly Review** template and empty the Inbox. 15 minutes.

## Where things go
| Folder | What goes there | Example |
|---|---|---|
| `00 Inbox` | Anything quick, not sorted yet. New notes land here. | "idea for final project" |
| `01 Projects` | Things with a finish line and a deadline | "Build my resume" |
| `02 Areas` | Ongoing parts of life with no end date: Career, Gaming, Health, Money, Car | Lecture notes can live in an area you add here |
| `03 Resources` | Topics you find interesting, reference stuff, cheat sheets | "SQL cheat sheet", "Book notes" |
| `04 Archive` | Finished or paused stuff. Move it here, never delete. | Last year's finished projects |
| `05 Daily` | One note per day (made for you by the button) | `2026-11-30` |
| `06 Zettelkasten` | **Permanent notes**: one idea per note, in your own words | "Hash maps trade memory for speed" |
| `07 MOCs` | **Maps of Content**: hub notes that link many notes on one topic | [[Home]], [[Zettelkasten MOC]] |
| `08 Skills` | Ready made prompts for your local AI | "Make flashcards" |
| `10 Wiki` | Your AI-maintained wiki (Karpathy style, see below) | |
| `Templates` | Note templates. Don't write notes here. | |
| `Attachments` | Images and PDFs you paste in land here automatically | |

The simple rule (PARA): *Is it something I'm finishing?* Projects. *Something I keep up?* Areas. *Something I'm curious about?* Resources. *Done?* Archive.

## Making notes
- **New note:** Ctrl+N. It lands in `00 Inbox`.
- **Use a template:** in an empty note, Ctrl+P, type `template`, choose **Templates: Insert template**, pick one (Daily, Lecture, Project, Book or Article, Permanent, Weekly Review, Meeting).
- **Link notes:** type `[[` and start typing a note name. Links to notes that don't exist yet are fine; click one later to create it.
- **See connections:** the **Backlinks** panel (right side) shows every note that links here. **Graph view** (Ctrl+G in the left icons) shows the whole web.
- **Properties:** the grey box at the top of a note (tags, status, dates). The dashboard reads them.
- **Canvas:** open [[Second Brain Map.canvas|Second Brain Map]] for a visual board you can drag notes onto.

## Ask your local AI about your notes (VS Code)
Your AI runs on your own PC through Ollama. Nothing leaves the computer.
1. Wake the AI first: tap the orb or **Wake** in PC Manager, or use the **{{AI_NAME}}** launcher. It never turns on by itself, and waking it starts Ollama for you.
2. Open **VS Code**, then **File > Open Folder** and pick `Developer\{{AI_NAME}}`.
3. Press **Ctrl+L** to open the Continue chat. Pick **1 Smart** in the model list under the chat box.
4. Ask about one or a few notes: type `@`, choose **Files**, and pick the notes. Then ask: "Quiz me on this", "What did I learn about hash maps?"
5. Ask about **all** your notes: switch the mode picker under the chat box to **Agent**, type `/` and choose **Wiki ask**, then your question. The AI reads `10 Wiki/index.md` first, opens the pages it needs and answers with links to them.
6. Other shortcuts: type `/` to see them all (Lecture to notes, Flashcards, Daily to permanent notes, Weekly review, Wiki ingest, Wiki lint). They are also explained in `08 Skills`.

> [!info] Small model, small bites
> Your local AI can read about 32K tokens at once (about 24,000 words, roughly 50 pages). It still answers best when you give it one source or a handful of notes at a time. If an answer looks wrong, check the note it cites.

## The AI wiki (Karpathy's LLM Wiki idea)
Andrej Karpathy (a well known AI researcher) shared a simple idea: instead of the AI re-reading all your files every time you ask something, let it **build and maintain a wiki** from your sources. You collect sources; the AI writes and updates the wiki pages; you read and ask questions. "Obsidian is the IDE; the LLM is the programmer; the wiki is the codebase."

How to ingest a source:
1. Drop the source into `10 Wiki/raw/` (lecture notes, an article saved as markdown, notes from a PDF). The AI never changes files in `raw`.
2. In VS Code ({{AI_NAME}} folder open, Agent mode, **1 Smart**), type `/Wiki ingest`, then `@` the raw file.
3. It writes a summary page, updates or creates concept pages, updates `index.md` and adds a line to `log.md`. Click **Accept** on each change you like.
4. Look at the result in Obsidian: open `10 Wiki/index.md` and the graph.
5. Every few weeks run `/Wiki lint` for a health check (broken links, orphan pages, contradictions).

Good answers can be saved back: say "file this answer" and it goes to `10 Wiki/wiki/answers/`.

The full rules the AI follows are in `10 Wiki/AGENTS.md`.

## Example notes
A few notes are marked **Example** (purple box at the top). They show the system in action. Delete them when you're ready.

## Optional extras (not installed)
Everything here uses Obsidian's built-in features. If you later want more, see the list at the bottom of [[Home]].

## {{AI_NAME}} chat panel (first time)

Your AI also has a chat panel right here in Obsidian (the **Smart Second Brain** community plugin). It is not bundled with HariAI (it is a separate third-party plugin), so add it once:
1. Open **Settings** (gear icon, bottom left) > **Community plugins**. If Obsidian asks whether you trust the author, choose **Trust author and enable plugins**.
2. Click **Turn on community plugins**, then **Browse**, search for **Smart Second Brain**, click **Install**, then **Enable**.
3. In its settings pick **Ollama** (local) at `http://127.0.0.1:11434` and your chat model. Do not add any cloud provider or API key.
4. Close Settings and click the speech bubble icon on the left to chat.

After that, just use the **{{AI_NAME}}** launcher (it wakes the AI and starts Ollama for you, so you do not need to open Ollama yourself). How to use it and what to ask: [[How to use me]]. Its chats and settings live in `09 AI`.

## Talking to {{AI_NAME}}

The AI never turns on by itself. It wakes only when you tap the orb, press **Wake** or send it a message, and it turns itself off after 30 minutes of no use. Nothing starts when you sign in to Windows.

You can talk to it out loud with the orb. It is **push to talk**: hold the orb and let go to send, or tap once to start and tap again to send. **Esc** cancels. It only answers out loud (in the voice named **George**) when you spoke first. If you type, it types back. The hands-free **wake word is paused** for now, so it will not listen on its own.

It talks like a chill friend: casual and short, with a bit of humor. It roasts you a little, like a good friend would, but never mean.

While **Game Mode** is on, the AI stays off until you turn Game Mode off. Tapping the orb still works if you really want it.

## {{AI_NAME}} remembers
{{AI_NAME}} remembers useful things from your chats so it gets to know you. It all stays on this PC. Anything it deletes goes to the Recycle Bin, and it shows temperatures in both °C and °F. New things show under **Learned today** with Keep, Edit and Forget. To forget everything: Settings > Life and AI > {{AI_NAME}} > Forget everything learned (type FORGET).
