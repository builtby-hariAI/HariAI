// Built by Hari - MIT License
import Foundation
import HariAICore

public enum FaceStyleChoice: String, CaseIterable, Identifiable, Sendable {
    // Same names as hari-app-kit packages/face (face-core.js STYLES). Minimal is the default.
    case minimal, metallic, pixel, hologram
    public var id: String { rawValue }
    public var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
    public static let settingKey = "faceStyle"
    public static let `default`: FaceStyleChoice = .minimal
}

/// Binds the Settings screen to `SettingsStore` (assistant name, face style, personality, brain order) and to the app lock.
@MainActor
public final class SettingsViewModel: ViewModel {
    private let store: SettingsStore
    private let secrets: SecretStore
    public let lock: AppLockModel
    private let onChange: @MainActor () -> Void

    /// Editable text; only `commitName()` writes it, so half-typed names never reach the prompt or the sync.
    public var nameDraft: String { willSet { changed() } }
    public private(set) var lockMessage: String? { willSet { changed() } }
    public private(set) var keyMessage: String? { willSet { changed() } }

    public init(store: SettingsStore, secrets: SecretStore, lock: AppLockModel, onChange: @escaping @MainActor () -> Void = {}) {
        self.store = store; self.secrets = secrets; self.lock = lock; self.onChange = onChange
        nameDraft = store.assistantName
        super.init()
    }

    // MARK: assistant name

    public var assistantName: String { store.assistantName }

    public func commitName() {
        store.setAssistantName(nameDraft)
        nameDraft = store.assistantName      // shows the cleaned name (trimmed, 24 characters, default if empty)
        changed(); onChange()
    }

    // MARK: face

    public var faceStyle: FaceStyleChoice {
        get { store.values.synced[FaceStyleChoice.settingKey]?.value.string.flatMap(FaceStyleChoice.init(rawValue:)) ?? .default }
        set { store.setSynced(FaceStyleChoice.settingKey, .string(newValue.rawValue)); changed(); onChange() }
    }

    // MARK: personality and brains

    public var personality: Personality {
        get { store.values.personality }
        set { store.update { $0.personality = newValue }; changed(); onChange() }
    }

    public var routeMode: RouteMode {
        get { store.values.routeMode }
        set { store.update { $0.routeMode = newValue }; changed(); onChange() }
    }

    public var devicesEnabled: Bool { store.values.devicesEnabled }
    public var useClaudeAPI: Bool { store.values.useClaudeAPI }

    public var hasClaudeKey: Bool { ((try? secrets.get(ClaudeAPIBrain.keyAccount)) ?? nil)?.isEmpty == false }

    /// The key lives only in the Keychain. An empty value removes it.
    public func saveClaudeKey(_ raw: String) {
        let key = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if key.isEmpty {
            try? secrets.delete(ClaudeAPIBrain.keyAccount)
            store.update { $0.useClaudeAPI = false }
            keyMessage = "Claude key removed."
        } else if key.count < 20 || key.contains(" ") {
            keyMessage = "That does not look like a Claude key."
            return
        } else {
            do {
                try secrets.set(ClaudeAPIBrain.keyAccount, value: key)
                store.update { $0.useClaudeAPI = true }
                keyMessage = "Claude key saved in the Keychain. It is used only when your computer cannot answer."
            } catch { keyMessage = "The key could not be saved."; return }
        }
        changed(); onChange()
    }

    // MARK: app lock

    public var lockEnabled: Bool { lock.isEnabled }

    public func setLock(_ on: Bool) async {
        if on {
            switch await lock.enable() {
            case .enabled: lockMessage = "Face ID or your passcode now opens HariAI."
            case .noPasscode: lockMessage = "Set a passcode on this iPhone first (iOS Settings > Face ID & Passcode)."
            case .cancelled: lockMessage = "The lock was not turned on."
            }
        } else {
            lockMessage = await lock.disable() ? "App lock is off." : "The lock stays on."
        }
        changed()
    }
}
