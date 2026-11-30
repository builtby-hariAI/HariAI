# Changelog

## Unreleased

- Cleanup pass (`docs/CLEANUP-NOTES.md`): fixes in the phone page, weekly note, pending-AI runner, importers and phone server.
- `Built by Hari - MIT License` header in every source file.
- Local tests: `tests\Run-Tests.ps1` (Python unittest, PowerShell parse, PSScriptAnalyzer, phone-server functions, secrets scan).
- `docs/LEGACY-NAMES.md`: the old `HarisGift-*` names that stay, and the `HariAI-Memory` task note for the PC Manager port.

## 0.1.0 - 2026-11-30

First public layout of HariAI (split out of a private, personalised build).

- Product renamed to **HariAI**; the dashboard app it plugs into is **PC Manager**.
- `config.json` / `config.example.json`: owner name, AI name, wake word, Ollama URL and model names per slot,
  ComfyUI path/URL, voice folder, AI root, `useExisting` + `existingRoots`.
- `Install-AISuite.ps1 -UseExisting`: reuses an installed Ollama and ComfyUI, skips their downloads and model pulls,
  never stops a running Ollama, keeps an existing `extra_model_paths.yaml` and existing user environment variables.
  Model names come from config (tier defaults unchanged). Ollama models in the default library namespace are now
  detected correctly. The free-space check uses the drive of the AI folder.
- New `Install-HariAI.ps1` (vault, launcher, voice service, importers) and `Uninstall-HariAI.ps1`.
- Launchers read `hariai-config.json` (ComfyUI path/port, voice folder, existing Ollama) and find the AI root from
  their own folder.
- Scheduled tasks renamed: `HarisGift-Weekly` -> `HariAI-Weekly`, `HarisGift-Memory` -> `HariAI-Memory`,
  `HarisGift-Phone` -> `HariAI-Phone`; the old names are cleaned up by the new scripts.
- The weekly task no longer has a logon trigger (nothing runs at sign-in).
- Weekly note: fixed the dash clean-up that turned every hyphen into a comma; persona keeps the "roasts you a
  little, never mean" tone.
- Privacy scrub: personal names, paths, the car model and client-specific notes removed or turned into config.
- The Smart Second Brain Obsidian plugin is no longer bundled; the vault explains how to add it.
