// Built by Hari - MIT License
'use strict';
/** Every request the window may make to the main process, as channel -> handler. Anything not listed is refused. */
function buildRoutes(s) {
  return {
    'app:info': () => s.app.info(),
    'app:openExternal': (u) => s.app.openExternal(u),
    'app:copyText': (t) => s.app.copyText(t),
    'settings:get': () => s.settings.get(),
    'settings:set': (p) => s.settings.set(p),
    'updates:getState': () => s.updates.getState(),
    'updates:check': () => s.updates.check(),
    'report:collect': () => s.report.collect(),
    'diagnostics:save': (c) => s.diagnostics.save(c),
    'gamemode:status': () => s.gamemode.status(),
    'power:state': () => s.state(),
    'power:wake': () => s.wake(),
    'power:sleep': () => s.sleep(),
    'ai:checkSystem': () => s.ai.checkSystem(),
    'ai:catalog': () => s.ai.catalog(),
    'ai:recommend': (f) => s.ai.recommend(f),
    'ai:download': (id) => s.ai.download(id),
    'ai:cancel': () => s.ai.cancel(),
    'ai:quickTest': (id) => s.ai.quickTest(id),
    'ai:voiceTest': () => s.ai.voiceTest(),
    'ai:models': () => s.ai.models(),
    'claude:status': () => s.claude.status(),
    'claude:setKey': (k) => s.claude.setKey(k),
    'claude:clearKey': () => s.claude.clearKey(),
    'chat:send': (m) => s.chat.send(m),
    'chat:cancel': (id) => s.chat.cancel(id),
    'chat:history': () => s.chat.history(),
    'chat:clear': () => s.chat.clear(),
    'chat:undo': (n) => s.undo(n),
  };
}
const EVENTS = ['chat:event', 'ai:state', 'ai:progress', 'settings:changed', 'updates:changed'];
module.exports = { buildRoutes, EVENTS };
