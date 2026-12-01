Built by Hari

# Setup wizard

The setup wizard runs the first time you open HariAI on Windows. It takes a few minutes. Every choice can be changed later in Settings. Nothing is saved until you press **Finish setup**.

## The screens, in order

Some screens are skipped depending on your earlier choices. Each screen below says when.

### 1. What is this device for?

Two shortcut cards sit at the top.
- **Use the simple setup** (under **This PC does everything**) keeps chat on this PC with a local model and shares nothing. It is the safe choice for most people.
- **Use Hari's setup** is for the builder's own setup. Only use it if you were asked to.

Below the shortcuts, pick a role:

- **This is my main device.** Other devices connect to this one. It keeps the shared memory and notes.
- **Connect to my main device.** Uses the memory and chat of a main device you already set up.
- **Just this device.** Nothing is shared. Pick this if you are unsure.

If you pick a role other than **Just this device**, you also choose how devices find each other.
- **Tailscale** works from anywhere, but Tailscale must be signed in on both devices.
- **Home network only** works only while both devices are on the same Wi-Fi or cable.

Keep at least one of them on.

### 2. Find your main device

This screen only appears for **Connect to my main device**. Press **Look for my main device**, then pick the main device from the list. Both devices show 6 digits. Type the digits shown on the main device here, then press **Confirm digits**.

Only pair devices you own. If the digits do not match, press **Cancel** and start again. If the main device is off, press **Pair later**. This PC works on its own and sends changes when the main device is back. Press **Look again** to search again.

### 3. What should be shared?

This screen is skipped for **Just this device**. Switch on only what you want kept in step across devices: **Memory**, **Notes**, **Settings**, or **Chats**. Chats need encryption on. **Personality** has its own switch and stays off unless you turn it on. Leave anything you are unsure about off.

### 4. Which AI should answer?

Pick a **Main AI** and an optional **Back-up AI**. The choices are the main device, Claude, a local model, or **Decide later**.

HariAI needs either a connected main device or Claude. A local model is optional and can be added later in Settings. If you use your own Claude key, it is kept in the Windows credential store, never in the setup file.

**When a game is running** sets what happens to the local AI. The default, pause, turns the local AI off while you play. Chat through Claude or the main device keeps working.

### 5. Privacy

**Keep logs for (days)** sets how long logs stay, from 0 (none) to 365. The default is 30.

**Encrypt shared data** is on by default. Keep it on if you share chats or personality.

### 6. Updates

Choose **Stable** (tested releases only) or **Beta** (newer, may have rough edges). Stable is the safe default. A Beta build gets Beta updates.

**Check for updates every day** is on by default. Updates are automatic.

### 7. Check your setup

This is a summary of every choice. Nothing is saved yet. Read it, press **Back** to change anything, then press **Finish setup**. A short note appears if this PC is not paired with its main device yet. That is fine.

The final screen, **You are set up**, can make setup text with **Create setup text**. Paste it into the wizard on another device to copy your choices. It holds no keys or passwords.

## If something goes wrong

If a step fails, the wizard shows **Something went wrong**. Press **Get help from Claude Code**. See [Get help from Claude Code](get-help-claude-code.md).

## Changing your mind later

Everything here is in Settings. You can pair later, add or remove a local model, change what is shared, or switch the update channel at any time. If a setup conflict appears in Settings, follow its one-click fix or read its message.
