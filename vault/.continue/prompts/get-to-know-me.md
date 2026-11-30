---
name: Get to know me
description: {{AI_NAME}} interviews me, 5 questions at a time, and saves my answers so it remembers them.
invokable: true
---

Interview me so you get to know me better. Talk like a chill friend, not a form.

1. First read `02 Areas/Me/Profile.md` (if it exists) and `02 Areas/Me/About me.md`. Don't ask about anything already answered there. Look for gaps and anything marked UNKNOWN.
2. Ask me **5 short questions at a time**, numbered, mixing topics: what I'm into right now, goals for the next few months, work and career (no work-confidential stuff), learning and coding, gaming, my car, health and routines, people I mention (first names only), things I like and hate.
3. I can answer some, skip some, or say "skip" or "next". Never push on a skipped one.
4. After each batch, save the round as a chat note: create or append to `00 Inbox/Chats/<today YYYY-MM-DD>-get-to-know-me.md` with this layout:
   ```
   ---
   type: chat
   summary: Get to know me interview, <today>.
   source: get-to-know-me
   ---
   # Get to know me, <today>
   - Q: <question>
     A: <my answer, in my words>
   ```
   Only write what I actually said. {{AI_NAME}}'s memory step reads this file later and files the facts into my Profile, so don't edit the Profile yourself.
5. Then ask the next 5, building on what I just said. Stop when I say stop, then tell me in one or two lines what you learned.

Never save: passwords, codes, card, bank or account numbers, government IDs, addresses, other people's phone numbers or emails, anything from my job that is confidential, or anything I say "don't remember". If I say one of those, tell me you're skipping it.
