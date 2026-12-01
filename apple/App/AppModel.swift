// Built by Hari - MIT License
import SwiftUI
import HariAICore
#if canImport(UserNotifications)
import UserNotifications
#endif

struct DisplayMessage: Identifiable, Equatable {
    let id = UUID()
    var role: ChatMessage.Role
    var text: String
    var route: RouteTarget?
    var isError = false
}

struct PairApproval: Equatable { var code: String; var peerName: String }

/// Asks the person through the UI. Risky tool actions wait here for a yes.
struct ModelConfirmer: ActionConfirmer {
    let ask: @Sendable (String) async -> Bool
    func confirm(_ message: String) async -> Bool { await ask(message) }
}

@MainActor
final class AppModel: ObservableObject {
    let paths: AppPaths
    let settings: SettingsStore
    let memory: MemoryStore
    let notes: NotesStore
    let actionLog: ActionLog
    let secrets: SecretStore
    let widgets = WidgetStore()

    @Published var messages: [DisplayMessage] = []
    @Published var draft = ""
    @Published var faceState: FaceState = .idle
    /// Mic or speaker loudness 0...1 from the voice layer (Voice -> Face), via VoiceFaceLink.
    @Published var faceLevel: Double = 0
    @Published var activeRoute: RouteTarget?
    @Published var availableBrains: [RouteTarget] = []
    @Published var notice: String?
    @Published var toolChip: String?
    @Published var cards: [WidgetStore.Widget] = []
    @Published var pendingConfirm: String?
    @Published var dockMode: Bool = UserDefaults.standard.bool(forKey: "dockMode") {
        didSet { UserDefaults.standard.set(dockMode, forKey: "dockMode") }
    }

    // Devices
    @Published var peers: [PeerRecord] = []
    @Published var syncStatus: String = ""
    @Published var pairingCode: String?
    @Published var askingForCode = false
    @Published var pairApproval: PairApproval?
    /// PC stats shown per paired device id (StatsFormat.dockLine), filled by the stats subscription.
    @Published var statsLines: [String: String] = [:]

    private(set) var router = BrainRouter(brains: [:])
    private(set) var toolRunner: ToolRunner!
    private var sendTask: Task<Void, Never>?
    private var confirmContinuation: CheckedContinuation<Bool, Never>?
    private var codeContinuation: CheckedContinuation<String, Never>?
    private var approvalContinuation: CheckedContinuation<String?, Never>?
    private(set) var sync: SyncService?
    private var statsWiring: StatsWiring?
    private var peerLoop: Task<Void, Never>?
    private var myRole: DeviceRole?

    // Timers, reminders and voice (the Apple adapters only exist on macOS and iOS).
    let timers: TimerScheduler
    let reminders: ReminderStore
    let voiceHub = VoiceEventHub()
    private(set) var voice: VoiceSession?
    private var faceLink: VoiceFaceLink?
    private var voiceBusy = false
    private var keepAlive: [AnyObject] = []

    static var isPhone: Bool {
        #if os(iOS)
        return true
        #else
        return false
        #endif
    }

    /// Demo mode (launch flag --hariai-demo, HARIAI_DEMO=1 or the hariai.demo preference): fake data only. The real
    /// factory is never called, so no real folder, store, keychain, reminders or network client is touched.
    let isDemo: Bool
    private let demoBrain: DemoBrain?

    /// Builds the real stores. Only used when demo mode is off.
    private struct RealFactory: RealServicesFactory {
        func makePaths() -> AppPaths { let p = AppPaths.standard(); try? p.ensure(); return p }
        func makeSettings(paths: AppPaths) -> SettingsStore { SettingsStore(url: paths.settingsFile) }
        func makeMemory(paths: AppPaths) -> MemoryStore { MemoryStore(url: paths.memoryFile) }
        func makeNotes(paths: AppPaths) -> NotesStore { NotesStore(dir: paths.notesDir) }
        func makeActionLog(paths: AppPaths) -> ActionLog { ActionLog(url: paths.actionsLog) }
        func makeTimerPersistence(paths: AppPaths) -> TimerPersistence { FileTimerPersistence(url: paths.timersFile) }
        // Sync, hub and stats are created in configureSync, which returns early in demo mode.
        func makeDevices(settings: SettingsStore, paths: AppPaths) -> AnyObject? { nil }
    }

    init() {
        let services = AppWiring.build(demo: DemoMode.isOn(defaultsFlag: UserDefaults.standard.bool(forKey: "hariai.demo")), factory: RealFactory())
        isDemo = services.isDemo
        demoBrain = services.demo
        paths = services.paths
        settings = services.settings
        memory = services.memory
        notes = services.notes
        actionLog = services.actionLog
        secrets = services.isDemo ? (InMemorySecretStore() as SecretStore)
            : KeychainSecretStore(service: ProcessInfo.processInfo.environment["HARIAI_KEYCHAIN_SERVICE"] ?? "com.builtbyhari.hariai")
        #if os(macOS) || os(iOS)
        if services.isDemo {
            timers = TimerScheduler(alarm: NoTimerAlarm(), notifier: NoTimerNotifier(), persistence: services.timerPersistence)
            reminders = InMemoryReminderStore()
        } else {
            timers = TimerScheduler(alarm: AppleTimerAlarm(), notifier: UNTimerNotifier(), persistence: services.timerPersistence)
            reminders = EventKitReminderStore()
        }
        #else
        timers = TimerScheduler(alarm: NoTimerAlarm(), notifier: NoTimerNotifier(), persistence: services.timerPersistence)
        reminders = InMemoryReminderStore()
        #endif
        widgets.onChange = { [weak self] list in Task { @MainActor in self?.cards = list } }
        rebuild()
        startTimersAndVoice()
        Task { await self.configureSync() }
    }

    var assistantName: String { settings.assistantName }

    // MARK: brains and tools

    /// Build the brains this device can use right now. Missing parts are not errors: the chat shows an "add this" card.
    func rebuild() {
        let v = settings.values
        if let demo = demoBrain {
            // Demo mode: the demo brain is the only brain. No CLI, API, local model, hub or peer lookup.
            let old = router
            Task { await old.stopMonitoring() }
            router = BrainRouter(brains: [.local: demo], order: [.local], mode: v.routeMode)
            availableBrains = [.local]
            let ctx = ToolContext(memory: memory, notes: notes, trasher: FileManagerTrasher(), host: UnsupportedHostActions(), widgets: widgets,
                                  allowedShortcuts: { [] })
            let confirmer = ModelConfirmer { [weak self] message in await self?.requestConfirmation(message) ?? false }
            toolRunner = ToolRunner(tools: BuiltinTools.all(timers: timers, reminders: reminders), context: ctx, log: actionLog, confirmer: confirmer,
                                    dryRun: { true }, undoHandlers: [:])
            return
        }
        var brains: [RouteTarget: Brain] = [:]
        #if os(macOS)
        let ollamaURL = URL(string: v.ollamaURL) ?? OllamaConfig().baseURL
        if v.useLocalModel { brains[.local] = OllamaBrain(config: OllamaConfig(baseURL: ollamaURL, model: v.ollamaModel)) }
        if v.useClaudeCLI {
            let cli = ClaudeCLIBrain()
            if cli.executable != nil { brains[.cloud] = cli }
        }
        #endif
        if brains[.cloud] == nil && v.useClaudeAPI {
            let api = ClaudeAPIBrain(secrets: secrets)
            if api.hasKey { brains[.cloud] = api }
        }
        #if canImport(FoundationModels)
        if brains[.local] == nil, #available(macOS 26.0, iOS 26.0, *), OnDeviceBrain.isAvailable {
            brains[.local] = OnDeviceBrain()
        }
        #endif
        let old = router
        Task { await old.stopMonitoring() }
        // Mac: this Mac's Claude CLI first (a satellite asks its hub first); a local model only when enabled. Phone keeps its on-device brain.
        let order = MacLive.brainOrder(role: myRole, localEnabled: v.useLocalModel || Self.isPhone, phone: Self.isPhone)
        let fresh = BrainRouter(brains: brains, order: order, mode: v.routeMode)
        router = fresh
        availableBrains = order.filter { brains[$0] != nil }
        Task { await fresh.startMonitoring() }
        Task { await self.refreshPeers() }

        let ctx = ToolContext(memory: memory, notes: notes, trasher: FileManagerTrasher(), host: Self.makeHost(), widgets: widgets,
                              allowedShortcuts: { [settings] in settings.values.allowedShortcuts })
        let confirmer = ModelConfirmer { [weak self] message in await self?.requestConfirmation(message) ?? false }
        toolRunner = ToolRunner(tools: BuiltinTools.all(timers: timers, reminders: reminders), context: ctx, log: actionLog, confirmer: confirmer,
                                dryRun: { [settings] in settings.values.dryRun },
                                undoHandlers: TimerTools.undoHandlers(scheduler: timers).merging(ReminderTools.undoHandlers(store: reminders)) { a, _ in a })
    }

    private static func makeHost() -> HostActions {
        #if os(macOS)
        return MacHostActions()
        #else
        return UnsupportedHostActions()
        #endif
    }

    func settingsChanged() { rebuild() }

    // MARK: timers and voice

    private func startTimersAndVoice() {
        let timers = self.timers
        Task { await timers.restore() }
        #if os(macOS) || os(iOS)
        keepAlive.append(TimerWakeObserver(scheduler: timers))
        let presenter = HariNotificationPresenter()
        UNUserNotificationCenter.current().delegate = presenter
        keepAlive.append(presenter)
        let voiceSettings: @Sendable () -> VoiceSettings = { VoiceSettings() }
        let session = VoiceSession(transcriber: AppleSpeechTranscriber(), speaker: AppleSpeechSynthesizer(settings: voiceSettings),
                                   cues: AppleCuePlayer(settings: voiceSettings), events: voiceHub) { [weak self] text in
            try await self?.askByVoice(text) ?? ""
        }
        voice = session
        #endif
        // Voice -> Face: mic level while listening, speaker level while speaking.
        faceLink = VoiceFaceLink(hub: voiceHub) { [weak self] out in
            Task { @MainActor in
                guard let self else { return }
                self.voiceBusy = out.state != .idle
                self.faceLevel = out.level
                if self.voiceBusy || self.sendTask == nil { self.faceState = out.state }
            }
        }
    }

    /// One spoken question: same brains and tools as the chat, answer returned as text for the speaker.
    private func askByVoice(_ text: String) async throws -> String {
        let system = PromptBuilder.system(settings: settings.values, memory: memory.promptSection())
            + "\n\nThis answer will be read aloud: keep it to one or two short sentences."
        let agent = AgentLoop(router: router, tools: toolRunner)
        var answer = ""
        for try await event in agent.run(system: system, history: [ChatMessage(role: .user, content: text)], tier: TierClassifier.tier(for: text)) {
            if case .finished(let t) = event { answer = t }
        }
        return answer
    }

    func talkDown() { Task { await voice?.pressDown() } }
    func talkUp() { Task { await voice?.pressUp() } }
    func talkCancel() { Task { await voice?.cancel() } }

    /// Face style from the synced `faceStyle` setting.
    var faceStyle: FaceStyle {
        FaceStyle.parse(settings.values.synced["faceStyle"]?.value.string) ?? .minimal
    }

    func saveAPIKey(_ key: String) {
        let clean = key.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { try? secrets.delete(ClaudeAPIBrain.keyAccount) } else { try? secrets.set(ClaudeAPIBrain.keyAccount, value: clean) }
        rebuild()
    }

    var hasAPIKey: Bool { ((try? secrets.get(ClaudeAPIBrain.keyAccount)) ?? nil)?.isEmpty == false }

    // MARK: chat

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, sendTask == nil else { return }
        draft = ""
        notice = nil
        messages.append(DisplayMessage(role: .user, text: text))
        let history = messages.suffix(20).filter { !$0.isError && !$0.text.isEmpty }.map { ChatMessage(role: $0.role, content: $0.text) }
        messages.append(DisplayMessage(role: .assistant, text: ""))
        let index = messages.count - 1
        faceState = .thinking
        let system = PromptBuilder.system(settings: settings.values, memory: memory.promptSection())
        let agent = AgentLoop(router: router, tools: toolRunner)
        let tier = TierClassifier.tier(for: text)
        sendTask = Task { [weak self] in
            do {
                for try await event in agent.run(system: system, history: history, tier: tier) {
                    guard let self else { return }
                    self.handle(event, at: index)
                }
            } catch {
                self?.fail(error, at: index)
            }
            self?.finishSend()
        }
    }

    func stop() { sendTask?.cancel() }

    private func handle(_ event: AgentLoop.Event, at i: Int) {
        guard messages.indices.contains(i) else { return }
        switch event {
        case .route(let target, _):
            activeRoute = target
            messages[i].route = target
        case .token(let s):
            faceState = .speaking
            messages[i].text += s
        case .failover:
            messages[i].text = ""
            notice = "That brain failed, so I switched to another one."
        case .toolStarted(let name):
            messages[i].text = ""
            toolChip = "Running \(name)..."
        case .toolFinished:
            toolChip = nil
            faceState = .thinking
        case .finished(let text):
            messages[i].text = text
        }
    }

    private func fail(_ error: Error, at i: Int) {
        guard messages.indices.contains(i) else { return }
        if error is CancellationError { return }
        messages[i].text = Self.friendly(error)
        messages[i].isError = true
    }

    private func finishSend() {
        sendTask = nil
        toolChip = nil
        if !voiceBusy { faceState = .idle }
    }

    static func friendly(_ error: Error) -> String {
        if let b = error as? BrainError {
            switch b {
            case .unavailable(let s), .notConfigured(let s): return s
            case .refused(let why):
                switch why {
                case "game_mode": return "The other computer is busy with a game, so it cannot answer right now."
                case "no_model": return "The other computer has no AI model installed yet."
                case "busy": return "The other computer is answering someone else. Try again in a moment."
                case "app_closed", "not_open": return "Open HariAI on the other computer first."
                case "model_unavailable": return "The other computer does not have that model."
                case "too_large": return "That conversation is too long to send to the other computer."
                case "internal": return "The other computer could not answer. Try again."
                default: return "The other computer said no (\(why))."
                }
            case .http(let status, _): return status == 401 ? "The Claude key was not accepted. Check it in Settings." : "The AI service answered with an error (\(status))."
            case .timeout: return "That took too long. Try again."
            case .emptyReply: return "The AI sent back an empty answer."
            case .process(_, let s): return s.isEmpty ? "Claude Code stopped with an error. Is it logged in?" : "Claude Code: \(s)"
            case .provider(let s), .badResponse(let s): return s
            }
        }
        if error is URLError { return "I could not reach the AI service. Check the connection." }
        return "Something went wrong. Try again."
    }

    // MARK: confirmations

    /// Every prompt below resolves its continuation exactly once: when the person answers, when the task is cancelled
    /// (Stop), or when a newer prompt replaces it. Otherwise the chat would stay locked on a lost continuation.
    func requestConfirmation(_ message: String) async -> Bool {
        confirmContinuation?.resume(returning: false)
        confirmContinuation = nil
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
                if Task.isCancelled { cont.resume(returning: false); return }
                pendingConfirm = message
                confirmContinuation = cont
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.answerConfirmation(false) }
        }
    }

    func answerConfirmation(_ yes: Bool) {
        pendingConfirm = nil
        confirmContinuation?.resume(returning: yes)
        confirmContinuation = nil
    }

    func undoLast() {
        let result = toolRunner.undoLast()   // the last trash; timers and reminders undo through undoAction(id:)
        notice = result.text
    }

    // MARK: devices (off by default)

    func configureSync() async {
        if isDemo { peers = []; syncStatus = ""; return }   // demo mode: no sync, hub or stats client is ever created
        let on = settings.values.devicesEnabled
        guard on else {
            if let s = sync { await s.disable() }
            peerLoop?.cancel(); peerLoop = nil
            await statsWiring?.stopAll(); statsWiring = nil; statsLines = [:]
            sync = nil
            peers = []
            syncStatus = ""
            return
        }
        if sync == nil {
            let store = SyncStore(dir: paths.syncDir, deviceName: nil, secrets: secrets)
            #if os(macOS)
            let cli = ClaudeCLIBrain()
            let provider: Brain? = MacLive.servingBrain(
                cloud: settings.values.useClaudeCLI && cli.executable != nil ? cli : nil,
                local: OllamaBrain(config: OllamaConfig(baseURL: URL(string: settings.values.ollamaURL) ?? OllamaConfig().baseURL,
                                                        model: settings.values.ollamaModel)),
                localEnabled: settings.values.useLocalModel)
            let caps: @Sendable () -> [String] = { ["model"] }
            #else
            let provider: Brain? = nil
            let caps: @Sendable () -> [String] = { [] }
            #endif
            let config = SyncService.Config(memory: memory, notes: notes, settings: SettingsStoreSyncAdapter(store: settings),
                                            hubNames: settings.values.hubDeviceNames, provider: provider, advertisedCaps: caps,
                                            extensions: MacLive.syncExtensions(MacLive.helloRole(devicesEnabled: true, role: .hub)),   // on unless standalone
                                            confirmWipe: { [weak self] in
                                                await self?.requestConfirmation("The other device asked to remove the synced notes and memory from this one. They go to the Trash. Allow it?") ?? false
                                            },
                                            onListener: { [weak self] state in
                                                Task { @MainActor in
                                                    switch state {
                                                    case .ready: self?.syncStatus = "Listening for your paired devices."
                                                    case .waiting, .failed: self?.syncStatus = "Devices are on, but the network address went away. Trying again."
                                                    }
                                                }
                                            })
            let svc = SyncService(store: store, config: config, enabled: true)
            sync = svc
            let wiring = StatsWiring { id in try await svc.statsSession(peerID: id) }
            wiring.store.onChange = { [weak self] in
                Task { @MainActor in
                    guard let self else { return }
                    self.statsLines = Dictionary(uniqueKeysWithValues: wiring.store.devices.keys.map { ($0, StatsFormat.dockLine(wiring.store.device($0))) })
                }
            }
            statsWiring = wiring
            peerLoop?.cancel()
            peerLoop = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 30_000_000_000)
                    await self?.refreshPeers()   // also retries a dead stats link
                }
            }
        }
        #if os(macOS)
        do {
            try await sync?.startListening(mode: settings.values.lanMode ? .lan : .tailscale)
            syncStatus = "Listening for your paired devices."
        } catch {
            syncStatus = "Devices are on, but I cannot listen yet: start Tailscale (or turn on LAN mode for a home network)."
        }
        #else
        syncStatus = "Devices are on. Pair with your hub to use its model."
        #endif
        await refreshPeers()
    }

    func refreshPeers() async {
        guard let sync else { peers = []; await router.setBrain(nil, for: .home); return }
        let list = await sync.peers()
        peers = list
        let role = await sync.deviceRole
        await statsWiring?.reconcile(peers: list, myRole: role)
        if myRole != role { myRole = role; rebuild() }
        if role == .satellite, let hub = list.first(where: { $0.role == .hub }) {
            let hubID = hub.id
            let brain = HomeBrain(client: SyncHomeBrainClient(service: sync, peerID: { hubID }))
            await router.setBrain(brain, for: .home)
            if !availableBrains.contains(.home) { availableBrains.append(.home) }
        } else {
            await router.setBrain(nil, for: .home)
            availableBrains.removeAll { $0 == .home }
        }
    }

    /// What the hub HTTP listener (HubCore) needs from the app. `/api/hello` reports this Mac's real role and display name.
    func makeHubHost() -> AppHubHost {
        AppHubHost(appVersion: "0.1.0", hello: { [weak self] in
            guard let self else { return HubHelloInfo() }
            let (on, svc) = await MainActor.run { (self.settings.values.devicesEnabled, self.sync) }
            guard on, let svc else { return HubHelloInfo(role: .standalone, name: await MainActor.run { self.settings.assistantName }) }
            return HubHelloInfo(role: MacLive.helloRole(devicesEnabled: true, role: await svc.deviceRole), name: await svc.deviceName)
        }, audit: { [weak self] action, target, result, device in
            await MainActor.run { self?.actionLog.append(ActionRecord(action: action, target: device + ":" + target, brain: "hub", result: result)) }
        })
    }

    func setDevices(enabled: Bool) {
        settings.update { $0.devicesEnabled = enabled }
        Task { await configureSync() }
    }

    func setRole(_ setting: RoleSetting) {
        let sync = sync
        Task {
            // SyncService is an actor, so its store is read with await from the main actor.
            await sync?.store.setRoleSetting(setting)
            await refreshPeers()
        }
    }

    /// Show a code on this device so another device can join it.
    func startPairingAsHost(peerRole: DeviceRole) {
        guard let sync else { return }
        pairingCode = nil
        Task {
            do {
                try await sync.openPairing(peerRole: peerRole, onCode: { [weak self] code in Task { @MainActor in self?.pairingCode = code } },
                                           enterCode: { [weak self] name in await self?.approvePairing(code: "", name: name) })
                syncStatus = "Waiting for another device. Enter the code it shows."
            } catch { syncStatus = "Turn on Devices first." }
        }
    }

    private func approvePairing(code: String, name: String) async -> String? {
        approvalContinuation?.resume(returning: nil)
        approvalContinuation = nil
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<String?, Never>) in
                if Task.isCancelled { cont.resume(returning: nil); return }
                pairApproval = PairApproval(code: code, peerName: name)
                approvalContinuation = cont
                // The pairing window lasts two minutes; an unanswered prompt is a "no" and must not stay on screen.
                Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: 125_000_000_000)
                    if self?.pairApproval?.peerName == name { self?.answerPairApproval(nil) }
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.answerPairApproval(nil) }
        }
    }

    /// `typed` is the code the person typed, or nil for cancel. The service compares it; a wrong code is asked again (3 tries).
    func answerPairApproval(_ typed: String?) {
        pairApproval = nil
        if typed == nil { pairingCode = nil }
        approvalContinuation?.resume(returning: typed)
        approvalContinuation = nil
        Task { await refreshPeers() }
    }

    /// Join a device that is showing a code. The person types the code when asked.
    func pair(with host: String, peerRole: DeviceRole) {
        guard let sync else { return }
        Task {
            do {
                _ = try await sync.pair(host: host.trimmingCharacters(in: .whitespaces), peerRole: peerRole, promptCode: { [weak self] in
                    await self?.askForCode() ?? ""
                })
                syncStatus = "Paired."
                await refreshPeers()
            } catch {
                askingForCode = false
                syncStatus = (error as? SyncError) == .codeMismatch ? "The code did not match, so nothing was paired." : "Pairing did not finish. Check the name and try again."
            }
        }
    }

    private func askForCode() async -> String {
        codeContinuation?.resume(returning: "")
        codeContinuation = nil
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
                if Task.isCancelled { cont.resume(returning: ""); return }
                askingForCode = true
                codeContinuation = cont
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.submitCode("") }
        }
    }

    func submitCode(_ code: String) {
        askingForCode = false
        codeContinuation?.resume(returning: code.trimmingCharacters(in: .whitespaces))
        codeContinuation = nil
    }

    func syncNow(with peer: PeerRecord) {
        guard let sync else { return }
        Task {
            do {
                let s = try await sync.sync(with: peer.id)
                syncStatus = "Synced. Notes updated: \(s.notesUpdated). Conflicts: \(s.conflicts)."
            } catch { syncStatus = "Could not sync with \(peer.name). Is it on and open?" }
            await refreshPeers()
        }
    }

    func unpair(_ peer: PeerRecord) {
        guard let sync else { return }
        Task { _ = await sync.unpair(peer.id); await refreshPeers() }
    }
}
