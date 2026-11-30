# Roadmap

Rough order, not promises. The house rules (AI never turns on by itself, nothing at sign-in, gaming first,
127.0.0.1 only, no accounts) apply to every item.

## Next

- **Hook up to existing Ollama / ComfyUI**: `-UseExisting` and `config.json` landed in 0.1.0. Next: read the model
  list from the running Ollama (`/api/tags`) and offer to map slots to models already there; detect ComfyUI custom
  model folders from its `extra_model_paths.yaml`.
- **Tests**: Pester tests for the installers (`-WhatIf` plans, config parsing, `-UseExisting` detection), pytest for
  the life importers (bank CSV detection, Apple Health, Spotify, health push, note writer), a phone-server function
  test from `health-shortcut\qa`. Run them in CI on a Windows runner.
- **Auto-update from GitHub Releases**: check the latest release only when the user asks (no background polling),
  show the changelog, verify the release hash, keep a backup and a one-click rollback.
- **Faster page loading**: cache the vault index, lazy-load the Life cards, prebuild the chat page.

## Features

- **Wake word "Hey Hari"** (`wakeWord` in config): an opt-in, fully local keyword spotter that runs only while the
  user has the orb page open and never while gaming. Push to talk stays the default.
- **Quick modes**: "Bad day" (gentle, no roasting, short check-in, suggests one small thing) and "Car warning light"
  (asks which light and colour, explains urgency in plain words, says when to stop driving).
- **"Export my brain"**: one zip of the vault, standing facts and memory with a plain-language summary, for backup
  or moving to a new PC. Nothing leaves the PC unless the user moves the file.
- **Encrypted phone link**: replace the plain HTTP home-Wi-Fi phone server with an end-to-end encrypted pairing
  (keys made on the PC, shown once as a QR code).
- **Tailscale option**: opt-in, off by default, so the phone page works away from home over the user's own tailnet.
  No keys in the repo; the user signs in to Tailscale themselves.
- **Phone task on demand**: start the phone server when phone access is switched on instead of at sign-in
  (PC Manager's `Pair-Phone.ps1` still uses a logon trigger today).
- Health Shortcut: more metrics (resting heart rate, HRV, workouts), morning sleep-only push, backfill from an
  Apple Health export; fix the open items in `health-shortcut\qa\health-push-security.md`.
- Optional, verified download of the Smart Second Brain Obsidian plugin (pinned release + hash) instead of manual install.
