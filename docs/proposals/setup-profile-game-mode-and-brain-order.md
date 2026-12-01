<!-- Built by Hari - MIT License -->
# Proposal: setup profile additions for a connected PC (for the kit spec, not applied here)

Target: `setup-profile.md` (hari-app-kit). Implemented by `win/services/hubclient`.

1. **Game Mode behavior and the hub.** `gameMode.behavior` `pause` and `light` hold only the PC's LOCAL AI and voice processing on the PC. Chat answered by the hub stays allowed because it does not use the PC's GPU; so does a cloud brain (Claude CLI). `ignore` also lets the local model run. (The current text says `pause` stops the assistant; change it to "stops local AI and PC voice processing".)
2. **Brain order on a connected device.** The hub is asked first. After it, the brains come from `brain.primary` then `brain.fallback` (for Hari's preset: `home` then `claude-cli`, the AI brain), then `local` only when `localModelEnabled`. A brain not in the profile is never used; `none` ends the list. A brain that fails before its first word passes to the next one; a stream that breaks after words is never replayed on another brain.
3. **Nothing starts by itself.** A request is routed only when a person caused it; discovery, health checks and fallbacks never poll or warm a model.
