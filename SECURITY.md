# Security policy

HariAI is a public repo. Please report security problems
**privately**, not in a public issue or PR.

## How to report

1. Go to the repo's **Security** tab and click
   **Report a vulnerability**
   ([link](https://github.com/builtby-hariAI/HariAI/security/advisories/new)).
2. If that button is not there, open a short issue
   that says only "Security contact needed".
   Do **not** include any details. The owner will
   reach out to set up a private channel.

Please include:

- Which part (`win/`, `apple/`, `legacy/`) and which file.
- Steps to reproduce, and what an attacker could do.
- Commit or version you tested.

Never include real personal data, tokens or keys.

## What to expect

There is no fixed response time. Reports are read and
answered as soon as possible. Please give a reasonable time to fix before
you share details publicly.

## Supported versions

| Version | Supported |
|---|---|
| `main` branch | ✅ |
| Older commits | ⬜ |

There are no tagged releases yet.

## In scope

- Anything that makes a HariAI server listen beyond
  `127.0.0.1` without the user turning it on.
- Local API (`win/services/local-api`): token or
  `Host` / `Origin` checks bypass, reads outside
  the notes folder.
- Device sync (`win/services/sync`): pairing,
  encryption, replay, or syncing data it must not
  (logs, `actions.log`, tokens, models).
- Agent tools (`win/ai/core`): acting outside the
  allowed folders, permanent delete, running programs.
- Voice (`win/ai/voice`): mic open outside push to talk;
  download hash checks.
- Legacy phone server and Health Shortcut
  (`legacy/health-shortcut/`).
- Secrets or personal data committed to the repo.

## Out of scope

- Third-party components (Ollama, ComfyUI, whisper.cpp,
  Kokoro, Tailscale, model weights). Report those to
  their own projects; see [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).
- What a chosen model says, including Uncensored models.
- Problems that need someone already in control of
  the user's computer account.
- Items already listed as open in
  [docs/CLEANUP-NOTES.md](docs/CLEANUP-NOTES.md)
  (new details on them are welcome).
