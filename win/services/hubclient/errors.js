// Built by Hari - MIT License
'use strict';
// One error type for everything that can go wrong talking to the hub. `code` uses the names of the
// home-brain spec (app_closed, game_mode, busy, ...) plus client-side ones: unreachable, timeout,
// stream_cut, cancelled, not_paired, no_model.
const TRANSIENT = new Set(['unreachable', 'timeout', 'server_error']);
// Codes where the router may try the PC's own brain (if the user enabled one) instead.
const FALLBACK = new Set(['unreachable', 'timeout', 'server_error', 'stream_cut', 'app_closed', 'game_mode', 'busy', 'rate_limited',
  'no_model', 'model_error', 'https_required', 'bad_host', 'not_paired']);

class HubError extends Error {
  constructor(code, { status = 0, retryAfterMs = 0, partial = '' } = {}) {
    super(code);
    this.name = 'HubError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.partial = partial;
  }
  get transient() { return TRANSIENT.has(this.code); }
  get fallbackable() { return FALLBACK.has(this.code); }
}

module.exports = { HubError, TRANSIENT, FALLBACK };
