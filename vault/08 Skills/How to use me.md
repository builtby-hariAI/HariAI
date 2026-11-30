---
tags: [skill, ai]
type: guide
summary: "How to start {{AI_NAME}}, what to ask it, and its privacy promise."
---
# {{AI_NAME}}: how to use me

Hey {{OWNER_PLAIN}}. I'm **{{AI_NAME}}**, your own AI that lives on this PC. I read your notes, answer like a friend, and cite the notes I used as links. No cloud, no account, no subscription.

Back to [[Skills MOC]] · [[00 Start Here]]

## Wake me (one click)
I never turn on by myself. I wake only when you tap the orb or **Wake**, send me a message, or start me yourself. Nothing starts when you sign in.
1. Double-click **{{AI_NAME}}** (`Developer\AI\Launchers\Start AI.vbs`), tap the orb or **Wake** in {{APP_NAME}}, or use the **{{AI_NAME}}** desktop shortcut (it opens straight to Talk).
   It quietly starts Ollama, opens this vault in Obsidian and in VS Code, and warms up the brain so the first answer is quick. Click it again any time, it won't open doubles.
2. Pick where to chat:
   - **Obsidian:** click the speech bubble icon in the left ribbon (or **Ctrl+P** > "Smart Second Brain: Open chat"). Agent: **{{AI_NAME}}**.
   - **{{APP_NAME}}:** hold the orb and let go to send, or tap once and tap again to send (**Esc** cancels). I only speak out loud (in George's voice) when you spoke first; if you type, I type back.
   - **VS Code:** press **Ctrl+L** (Continue). Model **1 Smart** (after Continue reloads you may need to pick it once). Use **Agent** mode when you want me to search all your notes.
3. First answer can take 10 to 20 seconds while the model loads. After that it's quick.

> [!tip] First time in Obsidian
> Turn on community plugins once: see "{{AI_NAME}} chat panel (first time)" at the bottom of [[00 Start Here]].

## What to ask me
Ask like you'd text a friend. Mention a note with `[[` to point me at it.

**Code and learning**
- "Explain this function like I'm tired" (paste code or select it in VS Code)
- "Why is my Python loop slow? Make it faster and show the Big O"
- "Quiz me on [[Big O notation]], 5 questions, one at a time"
- "Give me a 2 week plan to learn SQL window functions, 30 min a day"

**Career**
- "From my notes, what skills should I list on my resume?"
- "Mock interview me: one behavioral question, then grade my answer"
- "Turn this week's wins into 3 bullet points for my 1:1" (no work secrets, keep it general)

**Life and organizing**
- "What did I say I'd do this week? Check my daily notes"
- "Turn this brain dump into a to do list with priorities"
- "Help me plan Saturday: gym, groceries, 3 hours of gaming"

**PC and gaming**
- "What's in my PC?"
- "My game stutters, what should I check first on my setup?"
- "Best settings for 1440p high FPS on my GPU?"

**Car**
- "What can I safely code or tune on my car, and what's risky?"
- "Make me a maintenance checklist and log template for the car"
- "Explain what an OBD2 adapter can read from the car"

## Good to know
- **Notes first.** I search your notes before answering and link the ones I used. If your notes don't cover it, I'll say so and answer from general knowledge.
- **Small brain, small bites.** I'm a small model. Point me at a few notes, not the whole vault at once. If an answer looks off, open the note I cited.
- **My style:** a chill friend: casual and short, never mean.
- **Game Mode:** I stay off until you turn Game Mode off. Tapping the orb still works.
- **I won't touch your notes** unless you ask. In Obsidian, edits show up as proposals you accept or reject.
- **My setup:** chats are saved in `09 AI/Chats`, my rules in `09 AI/Agents/{{AI_NAME}}/AGENT.md` (you can edit it to change how I talk).

## Offline and privacy promise
- Everything runs on this PC through Ollama (127.0.0.1). Your notes and chats never leave it.
- No account, no sign-in, no telemetry. Web search and web fetch are switched off.
- **Never put work-confidential stuff here** (internal info from your job, client data, work code). Not in notes, not in chats. Keep this for your own life, learning and projects.
- No passwords, account numbers or IDs in notes either.
