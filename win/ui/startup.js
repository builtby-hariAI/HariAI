// Built by Hari - MIT License
// What the window shows first. Pure, so the first-run rules are tested without a window.
//  - never set up this app: the first-run cards (name, theme, tour)
//  - after those, or on any later start, while no setup profile is saved: the setup wizard
//  - otherwise the chat
// "Run setup again" in Settings opens the same wizard at any time.

/** @param {{firstRunDone:boolean, setupNeeded:boolean}} o @returns {'firstrun'|'setup'|'chat'} */
export function startView({ firstRunDone, setupNeeded }) {
  if (!firstRunDone) return 'firstrun';
  return setupNeeded ? 'setup' : 'chat';
}

/** After the first-run cards: the setup wizard if the PC is not set up yet; else the AI wizard when the person asked for it; else chat. */
export function afterFirstRun({ setupNeeded, openAi }) {
  if (setupNeeded) return 'setup';
  return openAi ? 'wizard' : 'chat';
}

/** After the setup wizard saved: the AI wizard if the person asked for it on the first-run cards, else chat. */
export function afterSetup({ openAi }) {
  return openAi ? 'wizard' : 'chat';
}
