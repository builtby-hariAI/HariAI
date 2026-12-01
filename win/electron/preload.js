// Built by Hari - MIT License
'use strict';
// Sandboxed preload: only electron is available here. The channel names mirror electron/routes.js (a test checks they match).
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const listen = (ch) => (cb) => {
  const fn = (_e, p) => cb(p);
  ipcRenderer.on(ch, fn);
  return () => ipcRenderer.removeListener(ch, fn);
};

contextBridge.exposeInMainWorld('hari', {
  win: { state: call('window:state'), minimize: call('window:minimize'), toggleMaximize: call('window:toggleMaximize'), close: call('window:close'), onChange: listen('window:changed') },
  app: { info: call('app:info'), openExternal: call('app:openExternal'), copyText: call('app:copyText'), licenses: call('app:licenses'), suggestName: call('app:suggestName') },
  settings: { get: call('settings:get'), set: call('settings:set'), onChange: listen('settings:changed') },
  updates: { getState: call('updates:getState'), check: call('updates:check'), onChange: listen('updates:changed') },
  report: { collect: call('report:collect') },
  diagnostics: { save: call('diagnostics:save') },
  gamemode: { status: call('gamemode:status') },
  power: { state: call('power:state'), wake: call('power:wake'), sleep: call('power:sleep'), onState: listen('ai:state') },
  ai: {
    checkSystem: call('ai:checkSystem'), catalog: call('ai:catalog'), recommend: call('ai:recommend'),
    download: call('ai:download'), cancel: call('ai:cancel'), onProgress: listen('ai:progress'),
    installed: call('ai:installed'), pending: call('ai:pending'), uninstall: call('ai:uninstall'),
    quickTest: call('ai:quickTest'), voiceTest: call('ai:voiceTest'), models: call('ai:models'),
  },
  nearby: { state: call('nearby:state'), setEnabled: call('nearby:setEnabled'), refresh: call('nearby:refresh'), addAddress: call('nearby:addAddress'), answer: call('nearby:answer'), cancel: call('nearby:cancel'), pickFiles: call('nearby:pickFiles'), send: call('nearby:send'), onEvent: listen('nearby:event') },
  setup: {
    profile: call('setup:profile'), applyPreset: call('setup:applyPreset'), needed: call('setup:needed'), onChange: listen('setup:changed'),
    view: call('setup:view'),
    next: call('setup:next'),
    back: call('setup:back'),
    scan: call('setup:scan'),
    reset: call('setup:reset'),
    chooseRole: call('setup:chooseRole'),
    chooseSimple: call('setup:chooseSimple'),
    chooseHari: call('setup:chooseHari'),
    setTransports: call('setup:setTransports'),
    setSync: call('setup:setSync'),
    setPersonality: call('setup:setPersonality'),
    setBrain: call('setup:setBrain'),
    setKey: call('setup:setKey'),
    setPrivacy: call('setup:setPrivacy'),
    setUpdates: call('setup:setUpdates'),
    selectHub: call('setup:selectHub'),
    addHubAddress: call('setup:addHubAddress'),
    startPairing: call('setup:startPairing'),
    submitCode: call('setup:submitCode'),
    cancelPairing: call('setup:cancelPairing'),
    pairLater: call('setup:pairLater'),
    applyFix: call('setup:applyFix'),
    exportBundle: call('setup:exportBundle'),
    importBundle: call('setup:importBundle'),
  },
  claude: { status: call('claude:status'), setKey: call('claude:setKey'), clearKey: call('claude:clearKey') },
  actions: { list: call('actions:list'), undo: call('actions:undo'), getDryRun: call('actions:getDryRun'), setDryRun: call('actions:setDryRun') },
  memory: { answer: call('memory:answer'), onAsk: listen('memory:ask'), list: call('memory:list'), edit: call('memory:edit'), forget: call('memory:forget'), clear: call('memory:clear'), onChange: listen('memory:changed') },
  pairing: { state: call('pairing:state'), host: call('pairing:host'), join: call('pairing:join'), confirm: call('pairing:confirm'), cancel: call('pairing:cancel'), onState: listen('pairing:state') },
  send: { answer: call('send:answer'), onAsk: listen('send:ask'), answerTool: call('tool:answer'), onToolAsk: listen('tool:ask') },
  handoff: { enabled: call('handoff:enabled'), setEnabled: call('handoff:setEnabled'), continueList: call('handoff:continueList'), thread: call('handoff:thread'), onChange: listen('handoff:changed') },
  learned: { list: call('learned:list'), keep: call('learned:keep'), forget: call('learned:forget'), onChange: listen('learned:changed') },
  devices: { status: call('devices:status'), setHomeBrain: call('devices:setHomeBrain'), setLan: call('devices:setLan'), unpair: call('devices:unpair') },
  persona: {
    status: call('persona:status'), addSource: call('persona:addSource'), startInterview: call('persona:startInterview'), answerInterview: call('persona:answerInterview'),
    exclude: call('persona:exclude'), setMe: call('persona:setMe'), run: call('persona:run'), decide: call('persona:decide'), save: call('persona:save'),
    preview: call('persona:preview'), remove: call('persona:remove'), discard: call('persona:discard'), onProgress: listen('persona:progress'),
  },
  voiceSetup: { status: call('voice:setupStatus'), install: call('voice:setupInstall'), installNatural: call('voice:installNatural'), onProgress: listen('voice:install') },
  events: { onAutoUnloaded: listen('ai:autoUnloaded'), onHotkey: listen('hotkey:toggle'), onHotkeyDown: listen('hotkey:down'), onHotkeyUp: listen('hotkey:up'), onAsk: listen('ask:prefill') },
  chat: { send: call('chat:send'), cancel: call('chat:cancel'), history: call('chat:history'), clear: call('chat:clear'), undo: call('chat:undo'), onEvent: listen('chat:event') },
});
