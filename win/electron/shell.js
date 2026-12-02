// Built by Hari - MIT License
'use strict';
/**
 * The HariAI main-process controller. Everything the window can ask for goes through here, and every outside
 * dependency (fetch, spawn, clipboard, safeStorage, PC Manager link...) is injected, so tests run it with mocks.
 *
 * Rule: nothing in this file starts the AI process by itself. ensureUp() is reached only from chat.send,
 * wake and the wizard's download / test, which are all user actions.
 */
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { ActionLog } = require('../ai/core/src/actions');
const { SettingsStore, KeyVault, effectiveChannel } = require('./settings');
const { OllamaRuntime, findOllama } = require('./runtime');
const { makeBrain } = require('./brains');
const aiSetup = require('./aisetup');
const { PcManagerLink } = require('./pcm');
const { Sealer } = require('./atrest');
const { createNearbyService } = require('../services/nearby');
const { OllamaBrain, resolveOllamaHost, friendlyOllamaError } = require('../ai/core/src/ollama');
const adopt = require('./adopt');
const { suggestName } = require('./welcomename');
// Loaded on first use (startup speed): the persona and brain-server modules are only needed once a device is paired or the persona is edited.
const lazyMod = (load) => { let m = null; return () => m || (m = load()); };
const getPersona = lazyMod(() => require('../ai/persona/src'));
const getBrainSvc = lazyMod(() => require('../services/brain'));
const PERSONA_FILE = 'personality.md'; const PERSONA_META = 'personality.meta.json'; // = persona.FILE / persona.META (store.js)
const { createLearned } = require('./learned');
const { createPairing } = require('./pairing');
const { createProfileStore } = require('./setupprofile');
const { buildDeviceList } = require('./devicelist');
const { createSetupHub } = require('./setuphub');
const { createModelManager } = require('../ai/models/src');
const { isChatModel } = require('../ai/models/src/installed');
const { createHubControl } = require('../services/brain/control');
const { createHubClient } = require('../services/hubclient');
const { fileSecrets } = require('../services/hubclient/secrets');
const { claudeFallback } = require('../services/hubclient/claude-fallback');
const { ClaudeCliBrain, ensureEmptyCwd } = require('./brains');
const { createStatsFeed, policyFromProfile } = require('../services/statsfeed');

const REPO = 'builtby-hariAI/HariAI';
const MAX_HISTORY = 40;
const scrub = (s) => String(s || '').split(os.userInfo().username).join('<user>').split(os.homedir()).join('~');

/** "Ollama is missing" / "did not start" in plain words for the friend's chat and Wake. */
function plainStartError(e) {
  const err = (code, message) => Object.assign(new Error(message), { code });
  if (e.code === 'no_runtime') return err('no_runtime', 'The local AI engine (Ollama) is not installed on this PC yet. Press Open setup: it shows where to get it (free), then HariAI does the rest.');
  return err('start_timeout', 'The local AI engine (Ollama) did not start in time. Try again in a moment. If it keeps happening, restart the PC.');
}

function createShell({ dataDir, fetch = globalThis.fetch, spawn, kill, crypt, pcm, exec, send = () => {}, clipboard, openUrl = () => {},
  appVersion = '0.1.0', getUpdater = () => null, ollamaHost, findExe, findClaude, env = process.env, platform = createPlatformLazy, logLines = [],
  pickPath = async () => null, confirmImport = () => false, voice = null, createBrain = (o) => getBrainSvc().createBrainServer(o), nearby = null, pickFiles = async () => [], askTimeoutMs = 60000, now = () => new Date(), applyHotkey = () => true, timersNotifier = null, applyTalkMode = () => {}, syncFactory = null, roots, power = null, hubClientFactory = null } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  // The one Ollama address for chat, downloads, Wake and Game Mode: HARIAI_OLLAMA_HOST, else Ollama's own OLLAMA_HOST, else 127.0.0.1:11434.
  ollamaHost = ollamaHost || resolveOllamaHost(env);
  // Nearby share (LAN + Tailscale file send). Off until the user switches it on; every offer asks; the listener runs only while the app is open.
  nearby = nearby || createNearbyService({ userDataDir: dataDir, deviceName: 'HariAI' });
  if (typeof nearby.on === 'function') nearby.on((e) => send('nearby:event', e));
  const settings = new SettingsStore(path.join(dataDir, 'settings.json'));
  const view = (s) => ({ ...s, channel: effectiveChannel(s.channel, appVersion) });   // Settings shows the channel actually followed
  const vault = new KeyVault(path.join(dataDir, 'claude.key'), crypt || { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' });
  const link = pcm || new PcManagerLink();
  const runtime = new OllamaRuntime({
    host: ollamaHost, fetch, spawn, kill, findExe: findExe || (() => findOllama({ env })),
    idleMs: settings.get().idleMinutes * 60000, onState: (s) => send('ai:state', s),
  });
  const sealer = new Sealer(crypt);
  // The setup profile (@hari/setup) is read once at startup: "friend" by default, "hari" selectable (HARIAI_PRESET=hari or setup.applyPreset).
  const profileStore = createProfileStore({ dataDir, env });
  const profile = () => profileStore.get();
  // Model manager: downloads, uninstall, recommendations. Starts Ollama only inside a button press (download/uninstall).
  const modelMgr = createModelManager({ runtime, gameMode: link, findOllama: () => runtime.findExe(), idleMs: settings.get().idleMinutes * 60000, journalPath: path.join(dataDir, 'model-downloads.json'), fetch,
    activeModel: () => settings.get().aiModelId, hw: { ...(exec ? { exec } : {}), env } });
  modelMgr.onProgress((p) => send('ai:progress', p));
  const historyFile = path.join(dataDir, 'chat-history.json');
  let history = [];
  try { history = JSON.parse(sealer.read(historyFile) || '[]').filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'); } catch { /* none yet */ }
  const saveHistory = () => { try { sealer.write(historyFile, JSON.stringify(history.slice(-MAX_HISTORY))); } catch { /* disk full: keep going */ } };
  const personaDir = path.join(dataDir, 'persona');
  const profileFile = path.join(personaDir, PERSONA_FILE);
  const readProfile = () => sealer.read(profileFile) || '';
  let dryRun = false;
  let brainServer = null; let brainErr = ''; let hubControl = null;
  const asks = new Map(); // memory facts waiting for the user's yes/no
  const toolAsks = new Map(); // changing tools the AI brain asked for, waiting for the user's yes/no
  const sendAsks = new Map(); // files waiting for the user's yes/no before they go to another device
  // Device sync is created only when the user starts pairing (opt-in). Tests inject syncFactory.
  let syncSvc = null;
  const syncExists = () => !!(syncSvc || syncFactory || fs.existsSync(path.join(dataDir, 'sync')));
  const getSync = () => {
    if (syncSvc) return syncSvc;
    if (syncFactory) return (syncSvc = syncFactory());
    const syncMod = require('../services/sync');
    syncSvc = syncMod.createSyncService({ dataDir: path.join(dataDir, 'sync'), deviceName: (os.hostname() || 'This PC').replace(/[^\w .-]/g, '').slice(0, 40) || 'This PC',
      memoryPath: path.join(dataDir, 'memory.md'), notesDir: path.join(dataDir, 'notes'), transport: settings.get().lanMode ? 'lan' : 'tailscale', enabled: false,
      extensions: profile().role !== 'standalone', // tombstoned deletes, wipe and unpair notices: on for the hub/connected setup
      statsFeed: profile().role === 'connected' ? getStatsFeed() : null,
      gameMode: () => link.isOn(), appVersion, onHandoff: () => send('handoff:changed', {}), // a paired device wrote in the shared thread: show text only, never speak
      settings: { allowlist: syncMod.DEFAULT_ALLOWLIST, get: () => settings.get(), apply: (p) => settings.set(p) } });
    return syncSvc;
  };
  // Stats feed: a connected gaming PC sends live stats to its hub over the encrypted sync session. Fails closed unless the profile enables it.
  let statsFeed = null;
  function getStatsFeed() {
    if (!statsFeed) statsFeed = createStatsFeed({ isPaired: (id) => { const p = syncSvc && syncSvc.store.getPeer(id); return !!p && !p.pending; },
      enabled: () => policyFromProfile(profile()).enabled, showGameName: () => policyFromProfile(profile()).showGameName, ...(power ? { power } : {}) });
    return statsFeed;
  }
  // ONE pairing flow for every device kind (see pairing.js): other PCs over sync, phones and iPads through the home brain's pairing
  // window, and this PC joining a hub's home brain. The phone/hub parts are lazy: nothing starts until the person presses a button.
  const pairing = createPairing({
    getSync, send, peerRole: () => (profile().role === 'hub' ? 'satellite' : 'hub'),
    phone: {
      async ensure() {
        if (!settings.get().homeBrain) throw new Error('Turn on Home brain first.');
        if (!brainServer || !brainServer.running) await startBrain();
        if (!brainServer || !brainServer.running) throw new Error(brainErr || 'Home brain could not start.');
        return { address: `${brainServer.hosts[0] || 'this PC'}:${getBrainSvc().DEFAULT_PORT}` };
      },
      open: (o) => brainServer.openPairing(o),
      close: () => { if (brainServer) brainServer.cancelPairing(); },
      list: () => (brainServer ? brainServer.listDevices() : []),
    },
    hub: {
      async pair({ host, port, onCode, promptCode }) {
        // A Tailscale address is matched by the device's name (hubclient checks who it is); a private LAN address is used as typed.
        const hubRec = { port, name: host };
        try {
          const st = await require('../services/sync/tailscale').getStatus({});
          const peer = st.peers.find((x) => x.ip === host || x.dnsName === host || x.name === host);
          if (peer) { hubRec.tailscaleName = peer.dnsName; hubRec.name = peer.name; }
        } catch { /* Tailscale is off: LAN only */ }
        if (!hubRec.tailscaleName) hubRec.lanAddress = host;
        await getHubClient().pair({ hub: hubRec, onCode, promptCode });
        return { name: hubRec.name };
      },
    },
  });
  const learned = createLearned({ dataDir, sealer, getMemory: () => getEngine().memory, now, onChange: () => send('learned:changed', { count: learned.count() }) });
  let askSeq = 0;
  const aborts = new Map();
  let engine = null; let engineKey = '';

  const log = (m) => { logLines.push(`${new Date().toISOString()} ${scrub(m)}`); if (logLines.length > 200) logLines.shift(); };
  const claudeFound = () => (findClaude ? findClaude() : false);

  // S13 timers and reminders: one instance for the whole run (they must keep ticking across engine rebuilds). The toast comes from main.js (electronNotifier);
  // silent and no sound in Game Mode. Without a notifier (tests) nothing is started.
  const timers = require('../ai/timers').createTimers({
    file: path.join(dataDir, 'timers.json'), isGameMode: () => !!link.isOn(),
    notify: (n) => { try { timersNotifier && timersNotifier.notify(n); } catch (e) { log(`timer toast failed: ${e.message}`); } },
    playSound: () => { try { timersNotifier && timersNotifier.playSound && timersNotifier.playSound(); } catch { /* no sound */ } },
    soundOn: () => settings.get().timerSound !== false,
  });
  if (timersNotifier) timers.start();

  // Instant intent layer (ai/instant). Rebuilt whenever the engine is rebuilt; any failure means "not handled" so the brain still answers.
  let instant = null; let instantFor = null;
  async function instantAnswer(text) {
    try {
      const eng = getEngine();
      if (instantFor !== eng) { instant = require('../ai/instant').createInstant({ toolbox: eng.toolbox, log: eng.log, openUrl, timers: timers.timersProvider }); instantFor = eng; }
      return await instant.answer(text);
    } catch (e) { log(`instant skipped: ${e.message}`); return null; }
  }

  // S15: the AI brain's tools = this engine's toolbox (same registry, limits, journal and undo) behind a local MCP server. The engine is read lazily.
  let claudeTools = null;
  function claudeToolsHandle() {
    return { forRequest: (o) => {
      if (!claudeTools) claudeTools = require('../services/claude-tools').createClaudeTools({ toolbox: getEngine().toolbox, confirm: askTool, dir: path.join(dataDir, 'claude-cwd', '.mcp') });
      return claudeTools.forRequest(o);
    } };
  }
  /** Confirm card for a changing tool the AI brain wants to use. No answer in time means no. */
  function askTool({ tool, args, remote }) {
    const id = 't' + (++askSeq);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { toolAsks.delete(id); resolve(false); }, askTimeoutMs);
      if (timer.unref) timer.unref();
      toolAsks.set(id, (yes) => { clearTimeout(timer); toolAsks.delete(id); resolve(yes === true); });
      send('tool:ask', { id, tool: String(tool).slice(0, 40), remote: !!remote, args: Object.entries(args || {}).slice(0, 6).map(([k, v]) => [String(k).slice(0, 30), String(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 200)]) });
    });
  }

  function getEngine() {
    const s = settings.get();
    const key = [s.brain, s.claudeMode, s.claudeModel, s.aiModelId, s.name, s.idleMinutes, vault.has(), sealer.active, s.assistantName, s.roast, s.tone].join('|');
    if (engine && key === engineKey) return engine;
    const brain = makeBrain(s, { ollamaHost, fetch, spawn, claudeTools: claudeToolsHandle(), claudeCwd: path.join(dataDir, 'claude-cwd'), key: s.brain === 'claude' && s.claudeMode === 'key' ? vault.get() : '' });
    engine = require('../ai/core/src/engine').createEngine({ // loaded on the first chat, not at startup
      dataDir, userName: s.name || undefined, model: s.aiModelId, host: ollamaHost, brain,
      gameMode: link, timers, platform: typeof platform === 'function' ? platform() : platform,
      memoryIo: sealer.io(), dryRun, adopted: () => (sealer.active ? adopt.loadAdopted({ dataDir, crypt }) : { notes: [], facts: [] }), nearby: nearby.confirmedAgent || nearby, personality: readProfile,
      confirmMemory: (fact) => askMemory(fact), confirmSend: (info) => askSend(info), roots, assistantName: s.assistantName, roast: s.roast, tone: s.tone,
      stats: { get: async () => (await link.stats()) || { note: 'PC Manager is not running; basic info only.', ram_gb: Math.round(os.totalmem() / 1024 ** 3), cpus: os.cpus().length } },
    });
    engineKey = key;
    return engine;
  }

  /** Hari's rule: ask before saving each fact. The window shows the fact; no answer in time means no. */
  function askMemory(fact) {
    const id = 'm' + (++askSeq);
    return new Promise((resolve) => {
      // No answer in time, or "Later": the fact waits in "Learned today" (never saved without a Keep). "No" drops it.
      const timer = setTimeout(() => { asks.delete(id); learned.add(fact); resolve(false); }, askTimeoutMs);
      if (timer.unref) timer.unref();
      asks.set(id, (yes) => { clearTimeout(timer); asks.delete(id); if (yes === 'later') learned.add(fact); resolve(yes === true); });
      send('memory:ask', { id, fact });
    });
  }

  /** Sending a file to another device always shows a confirm card (names, sizes, device). No answer in time means no. */
  function askSend({ files, device }) {
    const id = 's' + (++askSeq);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { sendAsks.delete(id); resolve(false); }, askTimeoutMs);
      if (timer.unref) timer.unref();
      sendAsks.set(id, (yes) => { clearTimeout(timer); sendAsks.delete(id); resolve(yes === true); });
      send('send:ask', { id, device: String(device).slice(0, 80), files: files.slice(0, 10).map((f) => ({ name: String(f.name).slice(0, 120), size: Number(f.size) || 0 })) });
    });
  }

  // ---- hub client (connected setup profile): the Mac hub first, then the profile's own brains. Built on first use, never started by itself.
  let hubClient = null;
  function getHubClient() {
    if (hubClient) return hubClient;
    const p = profile();
    const localBrain = p.brain.localModelEnabled && settings.get().aiModelId ? brainModel() : null;
    const claudeBrain = findClaude && findClaude() ? claudeFallback(new ClaudeCliBrain({ spawn, bin: findClaude(), cwd: ensureEmptyCwd(path.join(dataDir, 'claude-cwd')), tools: claudeToolsHandle() })) : null;
    const mk = hubClientFactory || createHubClient;
    hubClient = mk({ dataDir, secrets: fileSecrets(dataDir, { crypt }), profile, fetch, localBrain, claudeBrain, gameMode: () => link.isOn(), deviceName: (os.hostname() || 'PC').slice(0, 40) });
    return hubClient;
  }

  // ---- home brain: a paired phone asks THIS machine's local model
  function brainModel() {
    return {
      get name() { return settings.get().aiModelId || null; },
      async *stream({ messages, signal }) {
        const s = settings.get();
        if (!s.aiModelId) throw new Error('no_model');
        await runtime.ensureUp(); runtime.model = s.aiModelId;
        const brain = new OllamaBrain({ host: ollamaHost, model: s.aiModelId, keepAlive: `${s.idleMinutes}m`, fetch });
        const release = runtime.acquire();
        try { for await (const ev of brain.chat({ messages, tools: [], signal })) if (ev.type === 'token') yield ev.text; } finally { release(); }
      },
    };
  }
  async function startBrain() {
    const s = settings.get();
    if (!brainServer) {
      // Hub control (caps, stats, Game Mode, open_app) answers first and shares the ONE device store with the brain. Phones and iPads pair
      // only by commit-then-reveal (6 digits on both screens, as the iOS app does it); the plain-code /api/pair is off and is not offered.
      hubControl = createHubControl({ dataDir, appOpen: () => !closing, gameMode: () => link.isOn(), bound: () => (brainServer ? brainServer.hosts : []),
        actionsLog: path.join(dataDir, 'actions.log'), appVersion, modelName: () => settings.get().aiModelId || null });
      brainServer = createBrain({ dataDir, model: brainModel(), gameMode: () => link.isOn(), appOpen: () => !closing, lanMode: s.lanMode, control: hubControl, log,
        hello: () => ({ role: profile().role === 'hub' ? 'hub' : (profile().role === 'connected' ? 'satellite' : 'standalone'),
          name: (profile().device && profile().device.name) || '', fallbackName: 'HariAI hub', // not the host name: it often holds the owner's name and every tailnet peer can read this
          pairing: !!(hubControl && hubControl.pairing.isOpen) || ['waiting', 'show', 'confirm', 'checking'].includes(pairing.state().stage) }) });
    }
    try { await brainServer.start(); brainErr = ''; } catch (e) { brainErr = String(e.message || e); log('home brain: ' + brainErr); }
  }
  async function stopBrain() { if (brainServer) { await brainServer.stop(); brainServer = null; } }
  const controlDeviceStore = () => (brainServer ? null : new (require('../services/brain/devices').DeviceStore)(dataDir));
  const controlDevices = () => (brainServer ? brainServer.listDevices() : controlDeviceStore().list());
  // Paired sync peers are read only when sync has been used (the service is created on first pairing, never just to look).
  const syncPeers = () => {
    if (!syncSvc && !fs.existsSync(path.join(dataDir, 'sync'))) return [];
    try { return getSync().listPeers(); } catch { return []; }
  };
  const brainStatus = () => ({ homeBrain: settings.get().homeBrain, lanMode: settings.get().lanMode, running: !!(brainServer && brainServer.running),
    hosts: brainServer ? brainServer.hosts : [], error: brainErr,
    devices: buildDeviceList({ peers: syncPeers(), controlDevices: controlDevices(), statsEnabled: policyFromProfile(profile()).enabled }) });
  // ---- setup wizard host: built on first use, after a snapshot of the model list (the manager answers asynchronously, the host reads it directly)
  const SETUP_METHODS = ['view', 'next', 'back', 'scan', 'reset', 'chooseRole', 'chooseSimple', 'chooseHari', 'setTransports', 'setSync', 'setPersonality', 'setBrain', 'setKey',
    'setPrivacy', 'setUpdates', 'selectHub', 'addHubAddress', 'startPairing', 'submitCode', 'cancelPairing', 'pairLater', 'applyFix', 'exportBundle', 'importBundle'];
  let setupHost = null;
  async function getSetupHost() {
    if (setupHost) return setupHost;
    let rows = []; const rec = {};
    try { rows = await modelMgr.catalog(); for (const f of ['standard', 'uncensored']) rec[f] = await modelMgr.recommend(f, 'fast'); } catch (e) { log('setup: models: ' + e.message); }
    const { createSetupHost } = require('../services/setup-host/host');
    setupHost = createSetupHost({
      hubClient: createSetupHub({ getSync, lanFallback: () => !!settings.get().lanMode }),
      models: { catalog: () => rows, recommend: (f) => rec[f] || rec.standard || { modelId: null, reason: '' } },
      credentials: { async set(ref, secret) { if (!vault.set(secret)) throw new Error('This PC has no secure place to keep the key.'); engine = null; } },
      async detect() {
        let sys = {}; try { sys = await modelMgr.checkSystem(); } catch { /* unknown hardware */ }
        let tailscaleUp = false; try { tailscaleUp = !!(await require('../services/sync/tailscale').getStatus({})).running; } catch { /* not installed */ }
        return { os: process.platform, ramGb: sys.ramGb || Math.round(os.totalmem() / 1024 ** 3), gpu: sys.gpu ? { vramGb: sys.gpu.vramGb } : null, tailscaleUp, lanAvailable: true,
          claudeCliLoggedIn: !!claudeFound(), keyPresent: vault.has() };   // "found" stands in for "signed in": the CLI itself says if it is not
      },
      profilePath: profileStore.file,
      device: { id: profile().device.id, name: profile().device.name },
    });
    return setupHost;
  }
  let closing = false;

  const api = {
    app: {
      // flavor: which installer this is. 'friend' (the public build) never shows Hari's own setup or his name on a screen; 'hari' is his private build.
      info: async () => ({ version: appVersion, platform: process.platform, arch: process.arch, ramGb: Math.round(os.totalmem() / 1024 ** 3), flavor: (env.HARIAI_PRESET === 'hari' || profileStore.flavor() === 'hari') ? 'hari' : 'friend' }),
      /** The welcome's "What should I call you?" starting value. */
      suggestName: async () => suggestName({ env }),
      openExternal(url) {
        const u = new URL(String(url));
        const okPath = (r) => u.pathname.toLowerCase() === `/${r}` || u.pathname.toLowerCase().startsWith(`/${r}/`);
        const ollamaPage = u.protocol === 'https:' && u.hostname === 'ollama.com' && u.pathname.toLowerCase().replace(/\/+$/, '') === '/download' && !u.search;   // "Get Ollama" in the setup wizard
        if (!ollamaPage && (u.protocol !== 'https:' || u.hostname !== 'github.com' || !(u.pathname.toLowerCase().startsWith(`/${REPO.toLowerCase()}/`) || okPath('espeak-ng/espeak-ng')))) throw new Error('Link not allowed');
        openUrl(u.href);
      },
      /** Settings > About > Licenses: the notices file generated at build time (scripts/third-party-notices.js). */
      licenses: async () => { try { return fs.readFileSync(path.join(__dirname, '..', 'legal', 'THIRD-PARTY-NOTICES.txt'), 'utf8'); } catch { return ''; } },
      copyText(text) { if (clipboard) clipboard.writeText(String(text)); },
    },
    settings: {
      get: async () => view(settings.get()),
      async set(patch) {
        const before = settings.get();
        const next = settings.set(patch);
        if (next.channel !== before.channel) { const u = getUpdater(); if (u) u.setBeta(effectiveChannel(next.channel, appVersion) === 'beta'); } // Beta opt-in re-checks on the other channel
        if (next.idleMinutes !== before.idleMinutes) runtime.setIdleMs(next.idleMinutes * 60000);
        // The global hotkey only exists while voice is on (it would otherwise take Ctrl+Space from every other app).
        const hk = (v) => (v.voice ? v.hotkey : '');
        if (next.talkMode !== before.talkMode) applyTalkMode(next.talkMode);
        if (hk(next) !== hk(before)) { const ok = applyHotkey(hk(next)) !== false; next.hotkeyOk = hk(next) ? ok : true; }
        if (next.lanMode !== before.lanMode && brainServer) { await stopBrain(); if (next.homeBrain) await startBrain(); }
        const shown = view(next);
        send('settings:changed', shown);
        return shown;
      },
    },
    /** Handoff (opt-in, off by default): one conversation shared with paired devices. The sync service is only touched once sync exists. */
    handoff: {
      enabled: async () => !!(syncExists() && getSync().handoff.enabled),
      // Turning it off wipes the shared conversation kept on this device (the UI asks first). The other devices keep their own copies.
      async setEnabled(on) {
        const h = getSync().handoff;
        if (on !== true) { try { await h.wipe(); } catch (e) { log(`handoff wipe failed: ${e.message}`); } }
        h.setEnabled(on === true); send('handoff:changed', {}); return h.enabled;
      },
      continueList: async () => { try { return syncExists() && getSync().handoff.enabled ? await getSync().handoff.continueList() : []; } catch { return []; } },
      thread: async (id) => { try { return syncExists() && getSync().handoff.enabled ? await getSync().handoff.thread(String(id)) : null; } catch { return null; } },
    },
    gamemode: { status: async () => link.refresh(true) },
    updates: {
      getState: async () => { const u = getUpdater(); return u ? u.state() : { state: 'idle', paused: false }; },
      check: async () => { const u = getUpdater(); if (u) await u.checkNow(); },
      onChange: () => () => {}, // replaced by the preload bridge in the window
    },
    report: {
      collect: async () => ({ version: appVersion, channel: effectiveChannel(settings.get().channel, appVersion), platform: process.platform, arch: process.arch,
        ramGb: Math.round(os.totalmem() / 1024 ** 3), gameMode: link.isOn(), recentLog: logLines.slice(-40).join('\n') }),
    },
    diagnostics: {
      async save(ctx) {
        const file = path.join(dataDir, 'diagnostics.txt');
        const body = [`HariAI diagnostics ${new Date().toISOString()}`, `step: ${ctx.step}`, `error: ${scrub(ctx.error)}`,
          `system: ${JSON.stringify(ctx.system || {})}`, `model: ${ctx.modelId || ''}`, '', ...logLines.slice(-100)].join('\n');
        fs.writeFileSync(file, body);
        return { path: file };
      },
    },

    /** The current AI state for the header: off / starting / awake, which brain, Game Mode. */
    async state() {
      const s = settings.get();
      return { power: runtime.state, brain: s.brain, model: s.brain === 'claude' ? s.claudeModel : s.aiModelId, gameMode: link.status(), claudeEnabled: s.claudeEnabled, hasModel: !!s.aiModelId };
    },
    /** Press "Wake": start Ollama (user action) and load the model. */
    async wake() {
      const s = settings.get();
      if (s.brain === 'claude') return api.state();
      if (!s.aiModelId) { const e = new Error('Choose a model first (Settings > Brain, or the setup wizard).'); e.code = 'no_model'; throw e; }
      await link.refresh(true);
      if (link.isOn()) { const e = new Error('Game Mode is on, so HariAI is staying asleep.'); e.code = 'game_mode'; throw e; }
      log(`wake ${s.aiModelId}`);
      try { await runtime.load(s.aiModelId); } catch (e) { throw ['no_runtime', 'start_timeout'].includes(e.code) ? plainStartError(e) : friendlyOllamaError(e, s.aiModelId); }
      return api.state();
    },
    async sleep() { log('sleep'); await runtime.sleep(); return api.state(); },

    ai: {
      checkSystem: () => modelMgr.checkSystem(),
      catalog: () => modelMgr.catalog(),
      recommend: (flavor, prof) => modelMgr.recommend(flavor === 'uncensored' ? 'uncensored' : 'standard', ['fast', 'bigger', 'battery', 'auto'].includes(prof) ? prof : 'fast'),
      /** Models on this PC: from Ollama when it runs, else read from its model folder (so the list is right while it sleeps). */
      installed: () => modelMgr.installedAny(),
      pending: async () => modelMgr.pending(),
      uninstall: (id, o) => modelMgr.uninstall(String(id), { confirm: !!(o && o.confirm === true) }),
      /** A button press: the manager starts Ollama, waits out Game Mode, resumes missing bytes. Errors reach the window as progress events. */
      async download(modelId, o) {
        log(`download ${modelId}`);
        try { await modelMgr.download(String(modelId), { allowUnverified: !!(o && o.allowUnverified === true) }); } catch (e) { log(`download failed: ${e.message}`); }
      },
      cancel: async (id) => modelMgr.cancel(id ? String(id) : undefined),
      onProgress: () => () => {}, // replaced by the preload bridge in the window
      async quickTest(modelId) {
        try { return await aiSetup.quickTest({ runtime, fetch, modelId }); } catch (e) { return { ok: false, error: e.message }; }
      },
      /** The wizard's voice step: says whether push to talk is ready. Nothing is recorded or played here. */
      async voiceTest() {
        if (!voice || typeof voice.status !== 'function') return { ok: false, error: 'Voice is not available in this build.' };
        let st = {};
        try { st = voice.status() || {}; } catch { st = {}; }
        if (!st.sttInstalled) return { ok: false, code: 'voice_missing', error: 'The voice parts are not downloaded yet. You can add them any time in Settings > Voice.' };
        return { ok: true, natural: !!st.kokoroInstalled };
      },
      /** Models for the chat picker. Never starts the runtime: installed list only when it is already running. */
      async models() {
        const s = settings.get();
        let installed = await runtime.installedIfUp();
        if (!installed) { try { installed = modelMgr.installedOnDisk().map((m) => m.id); } catch { installed = null; } }   // asleep: read the model folder
        if (installed) installed = installed.filter(isChatModel);
        const cat = aiSetup.modelCatalog();
        const ids = new Set([...(installed || []), s.aiModelId].filter(Boolean));
        const local = [...ids].map((id) => ({ id, name: (cat.find((c) => c.id === id) || {}).name || id, installed: installed ? installed.includes(id) : null }));
        return { local, current: s.aiModelId, brain: s.brain, claude: s.claudeEnabled ? { mode: s.claudeMode, model: s.claudeModel } : null };
      },
    },

    claude: {
      status: async () => { const s = settings.get(); return { enabled: s.claudeEnabled, mode: s.claudeMode, model: s.claudeModel, cliFound: !!claudeFound(), keySaved: vault.has(), secureStorage: crypt ? crypt.available() : false }; },
      setKey: async (key) => { const ok = vault.set(key); engine = null; return { saved: ok }; },
      clearKey: async () => { vault.clear(); engine = null; return { saved: false }; },
    },

    chat: {
      history: async () => history.slice(-MAX_HISTORY),
      async clear() { history = []; saveHistory(); },
      async cancel(id) { const c = aborts.get(id); if (c) c.abort(); },
      /** Starts a turn and returns at once; events stream out on 'chat:event' as {id, ev}. */
      async send({ id, text, spoken = false }) {
        const clean = String(text || '').trim().slice(0, 8000);
        if (!clean) return;
        // Voice turn: the brain's text is read aloud sentence by sentence while it is still being written (barge-in cancels it).
        let speech = null; let spokenFed = false;
        const emit = (ev) => {
          send('chat:event', { id, ev });
          if (!speech) return;
          if (ev.type === 'token') { spokenFed = true; speech.feed(ev.text); }
          else if (ev.type === 'done') { if (!spokenFed && ev.text) speech.feed(ev.text); speech.end(); }
          else if (ev.type === 'error') speech.cancel();
        };
        if (spoken === true && voice && voice.engine && voice.engine.speakStream) {
          try { speech = voice.engine.speakStream({}); send('chat:event', { id, ev: { type: 'speech', streaming: true } }); } catch { speech = null; } // not armed / Game Mode: the page falls back to one-shot speech or silence
        }
        const ctrl = new AbortController();
        aborts.set(id, ctrl);
        let answer = '';
        let releaseBusy = () => {};
        try {
          // Instant answers (time, math, timers, open app, stats...) run BEFORE any brain and never call a model. A miss falls through unchanged.
          const quick = await instantAnswer(clean);
          if (quick) {
            emit({ type: 'token', text: quick.text }); emit({ type: 'done', text: quick.text, rounds: 0, via: 'instant' });
            answer = quick.text;
            history.push({ role: 'user', content: clean }, { role: 'assistant', content: answer }); history = history.slice(-MAX_HISTORY); saveHistory();
            return answer;
          }
          const s = settings.get();
          // Connected PC (Hari's setup): hub first, then AI brain, then local only if enabled. Game Mode holds only the local AI.
          if (profile().role === 'connected' && profileStore.brainOrder()[0] === 'hub') {
            await link.refresh(true);
            const h = getHubClient().ask([...history.slice(-MAX_HISTORY), { role: 'user', content: clean }], { userInitiated: true });
            ctrl.signal.addEventListener('abort', () => h.cancel(), { once: true });
            for await (const ev of h.events) {
              if (ev.t === 'route') emit({ type: 'status', status: 'thinking', via: ev.via });
              else if (ev.t === 'token') { answer += ev.text; emit({ type: 'token', text: ev.text }); }
              else if (ev.t === 'done') emit({ type: 'done', via: ev.via });
              else if (ev.t === 'interrupted') { emit({ type: 'error', code: ev.code || 'interrupted', message: 'The answer was cut off.' }); }
              else if (ev.t === 'card') { emit({ type: 'error', code: ev.id, message: ev.message + (ev.hint ? '. ' + ev.hint : '') }); }
            }
            if (answer.trim()) { history.push({ role: 'user', content: clean }, { role: 'assistant', content: answer }); history = history.slice(-MAX_HISTORY); saveHistory(); }
            return answer;
          }
          if (s.brain === 'local' && !s.aiModelId) { emit({ type: 'error', code: 'no_model', message: 'No model yet. Open Settings > Brain to set one up.' }); return; }
          await link.refresh(true);
          if (link.isOn() && s.brain === 'local') { emit({ type: 'error', code: 'game_mode', message: 'Paused: Game Mode is on. HariAI will answer when you finish gaming.' }); return; } // only the local AI is held
          if (s.brain === 'local') {
            // Cold = the process or this model is not loaded yet. Loading a model from disk is the slow part (up to a minute on some PCs),
            // so "Waking" stays on screen until the first words arrive; the brain's own wait allows for it (OllamaBrain firstByteMs).
            const cold = runtime.state !== 'awake' || runtime.model !== s.aiModelId;
            emit({ type: 'status', status: cold ? 'waking' : 'thinking' });
            await runtime.ensureUp(); runtime.model = s.aiModelId; // the one place a chat can start the AI process: the user just sent a message
            if (!cold) emit({ type: 'status', status: 'thinking' });
          }
          const eng = getEngine();
          releaseBusy = s.brain === 'local' ? runtime.acquire() : () => {};
          for await (const ev of eng.chat(clean, history.slice(-MAX_HISTORY), ctrl.signal, { spoken: spoken === true })) {
            if (ev.type === 'token') answer += ev.text;
            if (ev.type === 'done' && !answer) answer = ev.text || '';
            emit(ev);
            if (ev.type === 'error') log(`chat error ${ev.code}: ${ev.message}`);
          }
          if (answer.trim()) { history.push({ role: 'user', content: clean }, { role: 'assistant', content: answer }); history = history.slice(-MAX_HISTORY); saveHistory(); }
          if (s.brain === 'local') runtime.touch();
        } catch (e) {
          log(`chat failed: ${e.message}`);
          if (e.name === 'AbortError') emit({ type: 'error', code: 'brain', message: 'Stopped.' });
          else if (['no_runtime', 'start_timeout'].includes(e.code)) { const p = plainStartError(e); emit({ type: 'error', code: p.code, message: p.message }); }
          else emit({ type: 'error', code: typeof e.code === 'string' && /^[a-z_]{2,30}$/.test(e.code) ? e.code : 'brain', message: e.message });
        } finally { releaseBusy(); aborts.delete(id); if (speech && speech.state === 'open') { if (ctrl.signal.aborted) speech.cancel(); else speech.end(); } }
        if (answer.trim() && syncExists()) { // handoff: record this turn in the shared thread (only when the user turned handoff on)
          try { const h = getSync().handoff; if (h.enabled) { await h.send('main', { role: 'user', text: clean, pressed: spoken === true }); await h.send('main', { role: 'assistant', text: answer.slice(0, 8000) }); } } catch (e) { log(`handoff skipped: ${e.message}`); }
        }
        return answer;
      },
    },
    undo: async (n) => getEngine().undo(n || 1),

    /** Actions panel: what the AI did, undo, practice (dry-run) mode. */
    actions: {
      list: async (limit) => getEngine().actions(Math.min(50, Math.max(1, Number(limit) || 20))),
      undo: async (id) => getEngine().undo(1, [String(id)]),
      getDryRun: async () => dryRun,
      async setDryRun(on) { dryRun = !!on; getEngine().setDryRun(dryRun); return dryRun; },
    },

    memory: {
      /** The window's answer to a "save this fact?" question. */
      answer: async (id, yes) => { const f = asks.get(String(id)); if (f) f(yes === true ? true : yes === 'later' ? 'later' : false); },
      list: async () => getEngine().memory.list(),
    },

    /** Settings > AI > Memory: see, change and forget what HariAI remembers. */
    memoryBook: {
      list: async () => getEngine().memory.list().map((m) => ({ fact: m.fact, date: m.date, source: m.source, imported: !!m.adopted })),
      edit: async (oldFact, newFact) => { const r = getEngine().memory.replace(String(oldFact), String(newFact), now()); send('memory:changed', {}); return r; },
      forget: async (fact) => { const r = getEngine().memory.remove(String(fact)); send('memory:changed', {}); return r; },
      /** "Clear all": memory.md AND the imported old facts. Notes are not touched. */
      async clear() {
        const r = getEngine().memory.clear();
        try { fs.rmSync(path.join(dataDir, 'adopted', 'memory.enc'), { force: true }); } catch { /* none */ }
        engine = null; engineKey = '';                       // the engine caches imported facts: rebuild it
        send('memory:changed', {});
        return r;
      },
    },

    /** Nearby panel. send() is the user's own click, so it counts as the confirmation; incoming offers always ask. */
    nearby: {
      state: async () => nearby.state(), setEnabled: async (on) => nearby.setEnabled(!!on), refresh: async () => nearby.refresh(),
      addAddress: async (t) => nearby.addAddress(String(t)), cancel: async (id) => nearby.cancel(String(id)),
      answer: async (id, v) => nearby.answer(String(id), v), pickFiles: async () => pickFiles(),
      send: async (paths, peerId) => nearby.sendFromUi(Array.isArray(paths) ? paths.map(String) : [], String(peerId)),
    },

    /**
     * The setup profile and the setup wizard. `profile` is read at startup ("friend" until a setup is saved); `needed` is true on first run
     * (no setup profile saved yet). `call(method, args)` runs the wizard host (services/setup-host): the screens only draw, every rule and
     * the real profile save live there. When the wizard finishes, the saved profile is read back and the engine and hub client rebuilt.
     */
    setup: {
      profile: async () => ({ profile: profile(), source: profileStore.source(), brainOrder: profileStore.brainOrder() }),
      needed: async () => ({ needed: profileStore.needsSetup() }),
      async applyPreset(name) {
        if (!['hari', 'friend'].includes(name)) throw new Error('Unknown preset.');
        profileStore.apply(name); engine = null; hubClient = null;
        send('setup:changed', profile());
        return { profile: profile(), brainOrder: profileStore.brainOrder() };
      },
      async call(method, args = []) {
        if (!SETUP_METHODS.includes(method)) throw new Error('Unknown setup action.');
        const host = await getSetupHost();
        let a = Array.isArray(args) ? args : [];
        // L2: the renderer may not choose the profile the diff is computed against, the pair key, or the confirmation. Main supplies
        // those: importBundle takes the bundle only, and the "are you sure" is a native dialog in main (default: deny).
        if (method === 'importBundle') a = [a[0], { confirm: (changes) => { try { return confirmImport(changes) === true; } catch { return false; } } }];
        else a = a.slice(0, 3);
        const out = await host[method](...a);
        if (method === 'next' && out && out.ok && out.result && profileStore.reload()) {
          engine = null; hubClient = null;
          send('setup:changed', profile());
        }
        return out === undefined ? null : out;
      },
    },

    /** Settings > Devices > Pair a device: both screens show the same 6 digits; each person types the other's digits. */
    pairing: {
      state: async () => pairing.state(),
      host: async (kind) => pairing.host(kind === 'phone' ? 'phone' : 'pc'),
      join: async (address, kind) => pairing.join(address, kind === 'hub' ? 'hub' : 'pc'),
      confirm: async (digits) => pairing.confirm(digits),
      cancel: async () => pairing.cancel(),
    },

    send: {
      /** The window's answer to a "send these files?" card. Only an explicit true sends. */
      answer: async (id, yes) => { const f = sendAsks.get(String(id)); if (f) f(yes === true); },
      answerTool: async (id, yes) => { const f = toolAsks.get(String(id)); if (f) f(yes === true); },
    },

    /** "Learned today": facts waiting for Keep / Edit / Forget. */
    learned: {
      list: async () => learned.list(),
      keep: async (id, text) => learned.keep(id, text === undefined ? undefined : String(text)),
      forget: async (id) => learned.forget(id),
    },

    /** Settings > Devices: home brain, pairing, paired list. */
    devices: {
      status: async () => brainStatus(),
      async setHomeBrain(on) {
        settings.set({ homeBrain: !!on });
        if (on) await startBrain(); else await stopBrain();
        send('settings:changed', settings.get());
        return brainStatus();
      },
      async setLan(on) { await api.settings.set({ lanMode: !!on }); return brainStatus(); },
      /** Unpair one device from the list. `source` says which store it is in (the list gives both). */
      async unpair(id, source) {
        id = String(id);
        if (source === 'sync') { await getSync().unpair(id); return brainStatus(); }
        if (source !== 'control') throw new Error('Unknown device.');
        if (brainServer) brainServer.unpair(id); else controlDeviceStore().remove(id);
        return brainStatus();
      },
    },

    /** Settings > Personality: pick sources, preview, review each section, save. Private, sealed at rest. */
    persona: (() => {
      let sess = null; let interview = null;
      const need = () => { if (!sess) throw new Error('Start by choosing a source.'); return sess; };
      const needModel = () => {
        const s = settings.get();
        if (!s.aiModelId) { const e = new Error('Choose a local model first (Settings > Brain). Your text is summarised on this PC only.'); e.code = 'no_model'; throw e; }
        if (!sess) sess = new (getPersona().PersonaSession)({ provider: getPersona().ollamaProvider({ host: ollamaHost, model: s.aiModelId, fetchImpl: fetch }), dataDir: personaDir, now });
      };
      const view = () => ({
        hasProfile: sealer.read(profileFile) !== null,
        updated: (() => { try { return JSON.parse(fs.readFileSync(path.join(personaDir, PERSONA_META), 'utf8')).updated; } catch { return null; } })(),
        sync: getPersona().isSyncEnabled(personaDir), sources: sess ? sess.preview() : [], sections: sess ? sess.sections.map((x) => ({ ...x })) : [],
        pending: sess ? sess.pending : [], sealed: sealer.active,
      });
      return {
        status: async () => view(),
        async addSource(type) {
          if (!['vault', 'chat', 'text'].includes(type)) throw new Error('Unknown source type.');
          const p = await pickPath(type === 'vault' ? 'folder' : 'file');
          if (!p) return view();
          needModel();
          sess.addSource({ type, path: p });
          return view();
        },
        async startInterview() { needModel(); interview = new (getPersona().Interview)({ now }); return { questions: interview.nextBatch() }; },
        async answerInterview(answers) {
          if (!interview) throw new Error('No interview is open.');
          for (const [id, text] of Object.entries(answers || {})) interview.answer(id, text);
          const more = interview.nextBatch();
          if (more.length) return { questions: more };
          needModel();
          sess.addInterview(interview); interview = null;
          return { questions: [], view: view() };
        },
        async exclude(id, rel) { need().exclude(id, rel); return view(); },
        async setMe(id, names) { need().setMe(id, names); return view(); },
        async run() {
          const s = need();
          await link.refresh(true);
          if (link.isOn()) { const e = new Error('Game Mode is on, so HariAI is staying asleep.'); e.code = 'game_mode'; throw e; }
          await runtime.ensureUp(); runtime.model = settings.get().aiModelId;
          const release = runtime.acquire();
          try { await s.run({ onProgress: (p) => send('persona:progress', p) }); } finally { release(); }
          return view();
        },
        async decide(id, action, text) {
          const s = need();
          if (action === 'approve') s.approve(id); else if (action === 'reject') s.reject(id); else if (action === 'edit') s.edit(id, text); else throw new Error('Unknown action.');
          return view();
        },
        async save({ sync = false } = {}) {
          need().save({ syncOptIn: !!sync });
          sealer.seal(profileFile);
          sess = null;
          return { ...view(), saved: true };
        },
        preview: async () => readProfile(),
        async remove() { for (const f of [PERSONA_FILE, PERSONA_META]) fs.rmSync(path.join(personaDir, f), { force: true }); sess = null; return view(); },
        discard: async () => { sess = null; interview = null; return view(); },
      };
    })(),

    voice: voice ? {
      status: async () => voice.status(),
      install: async (o = {}) => voice.install({ withKokoro: !!(o && o.withKokoro), onProgress: (p) => send('voice:install', p) }),
      installNatural: async (o = {}) => voice.installNatural({ acceptedLicence: !!(o && o.acceptedLicence === true), onProgress: (p) => send('voice:install', p) }),
    } : { status: async () => ({ sttInstalled: false }), install: async () => { throw new Error('Voice is not available.'); }, installNatural: async () => { throw new Error('Voice is not available.'); } },

    /**
     * Start-up work that is allowed without a user action: housekeeping and the watch for games. It never starts the AI.
     * - logs older than 30 days are deleted;
     * - PC Manager's game_detect (or full Game Mode) unloads the AI and the voice at once;
     * - the home brain comes back up if the user left it on.
     */
    async init() {
      if (typeof nearby.autoStart === 'function') nearby.autoStart().catch((e) => log('nearby: ' + e.message));
      try { new ActionLog(path.join(dataDir, 'actions.log')).prune(30); } // no engine is built just to prune the log
       catch (e) { log('log cleanup failed: ' + e.message); }
      try { fileSecrets(dataDir, { crypt }).migrate(); } catch { /* next start */ } // hub token: plain file -> DPAPI-sealed, once
      for (const f of [path.join(dataDir, 'memory.md'), historyFile, profileFile]) { try { sealer.seal(f); } catch { /* next start */ } }
      if (typeof link.on === 'function') {
        const unload = async (why) => {
          log('unload: ' + why);
          try { await runtime.sleep({ model: settings.get().aiModelId || undefined }); } catch { /* gone */ }
          if (voice) { try { await voice.engine.shutdown(); } catch { /* idle */ } }
          send('ai:autoUnloaded', { why });
        };
        link.on('game', (on) => { if (on) unload('a game started'); });
        link.on('change', (on) => { if (on) unload('Game Mode on'); });
        if (typeof link.watch === 'function') link.watch();
      }
      if (settings.get().homeBrain) await startBrain();
    },
    /** Called on quit: stop what we started. */
    async shutdown() {
      closing = true;
      try { timers.stop(); } catch { /* not running */ }
      for (const c of aborts.values()) c.abort();
      if (typeof nearby.shutdown === 'function') { try { await nearby.shutdown(); } catch { /* not running */ } }
      try { pairing.cancel(); if (syncSvc) await syncSvc.stop(); } catch { /* not started */ }
      for (const f of [...sendAsks.values(), ...toolAsks.values()]) f(false);
      if (claudeTools) { try { await claudeTools.stop(); } catch { /* not started */ } }
      for (const f of [...asks.values()]) f('later');   // unanswered questions wait in "Learned today" instead of vanishing
      if (typeof link.unwatch === 'function') link.unwatch();
      await stopBrain().catch(() => {});
      if (voice) await voice.engine.shutdown().catch(() => {});
      await runtime.sleep();
    },
  };
  return Object.assign(api, { _runtime: runtime, _settings: settings, _vault: vault, _sealer: sealer, _link: link, _timers: timers, _getSync: getSync, getEngine });
}

function createPlatformLazy() { return require('../ai/core/src/platform').createPlatform(); }
module.exports = { createShell, REPO };
