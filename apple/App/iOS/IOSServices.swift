// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import Combine
import HariAICore
import HariAIAppModel

/// Composition root for the phone: builds every view model from the shared `AppModel` and the adapters.
@MainActor
final class IOSServices: ObservableObject {
    let app: AppModel
    let nav = NavigationState()
    let lock: AppLockModel
    let chat: ChatViewModel
    let devices: DevicesViewModel
    let capture: QuickCaptureViewModel
    let send: SendFileViewModel
    let settings: SettingsViewModel
    private var bag = Set<AnyCancellable>()

    init(app: AppModel) {
        self.app = app
        lock = AppLockModel(authenticator: LocalAuthenticator(), store: DefaultsStore())

        let runner = AgentChatRunner(
            makeLoop: { await MainActor.run { AgentLoop(router: app.router, tools: app.toolRunner) } },
            system: { await MainActor.run { PromptBuilder.system(settings: app.settings.values, memory: app.memory.promptSection()) } })
        chat = ChatViewModel(runner: runner)

        let credentials = SecretHubCredentials(secrets: app.secrets)
        // Hub bearer token: a separate 6-digit pairing with the hub's HTTP API (Devices > Set up control), stored in the Keychain.
        let service = SyncDeviceService(app: app, credentials: credentials)
        let pairer = HubControlPairer(credentials: credentials, deviceName: UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone") { [weak app] id in
            await MainActor.run { app?.peers.first { $0.id == id }?.host }
        }
        devices = DevicesViewModel(service: service, control: HTTPHubControl(credentials: credentials), controlPairing: pairer,
                                 allowLAN: { [weak app] in app?.settings.values.lanMode ?? false })

        capture = QuickCaptureViewModel(notes: NotesStoreSink(store: app.notes), reminders: NotificationReminders())
        // Nearby/Taildrop arrives with the Nearby module; the stub keeps the screen honest until then.
        send = SendFileViewModel(sender: StubNearbySender())
        settings = SettingsViewModel(store: app.settings, secrets: app.secrets, lock: lock, onChange: { [weak app] in app?.settingsChanged() })

        // Mirror what the shared model knows into the chat view model (brains available, hub paired, key present).
        app.objectWillChange
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.syncChatFlags() }
            .store(in: &bag)
        syncChatFlags()
    }

    private func syncChatFlags() {
        chat.availableBrains = app.availableBrains
        chat.hasPairedHub = app.availableBrains.contains(.home)
        chat.hasClaudeKey = app.hasAPIKey
    }
}

/// Owns the services for the life of the scene.
struct IOSHost: View {
    @StateObject private var services: IOSServices
    init(model: AppModel) { _services = StateObject(wrappedValue: IOSServices(app: model)) }
    var body: some View { IOSRootView().environmentObject(services) }
}
#endif
