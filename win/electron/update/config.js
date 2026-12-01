// Built by Hari - MIT License
'use strict';
// Update settings for HariAI. Hari's answers (30 Nov 2026): check on launch and DAILY, quiet download, install on the next launch,
// never during Game Mode, Beta is an opt-in (settings.channel === 'beta'). Updates come from GitHub Releases of builtby-hariAI/HariAI.
const OWNER = 'builtby-hariAI';
const REPO = 'HariAI';
const DAILY_MS = 24 * 60 * 60 * 1000;
const GAME_MODE_POLL_MS = 15000;
// Ed25519 PUBLIC key that verifies update manifests (kit docs/UPDATE-SIGNING.md). The matching PRIVATE key lives outside every repo
// (never copied, printed or committed); release scripts read it only through $env:HARI_UPDATE_KEY_FILE. If this is ever emptied,
// updates go OFF (the kit updater fails closed and the app does not even start it).
const PUBLIC_KEY = 'Y/rJhgXZYdwZXlD61wkPaMfRUDy1VGqJLb4DP7NfGF4=';

/**
 * Dev-only feed override for the local fake-release test. Honoured only when HARIAI_DEV=1, HARIAI_DEV_UPDATE_URL is plain http
 * and the host is exactly 127.0.0.1 or localhost. Anything else is ignored, so an environment variable can never point a real
 * install at another server. Returns the URL string or null.
 */
function devFeedUrl(env = process.env) {
  if (env.HARIAI_DEV !== '1' || !env.HARIAI_DEV_UPDATE_URL) return null;
  try {
    const u = new URL(env.HARIAI_DEV_UPDATE_URL);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) return null;
    return u.toString().replace(/\/?$/, '/');
  } catch { return null; }
}

/** Dev-only test key for the fake-release test: only with HARIAI_DEV=1 AND a loopback dev feed. Otherwise null. */
function devPublicKey(env = process.env) { return devFeedUrl(env) && env.HARIAI_DEV_PUBLIC_KEY ? String(env.HARIAI_DEV_PUBLIC_KEY) : null; }

module.exports = { OWNER, REPO, DAILY_MS, GAME_MODE_POLL_MS, PUBLIC_KEY, devFeedUrl, devPublicKey };
