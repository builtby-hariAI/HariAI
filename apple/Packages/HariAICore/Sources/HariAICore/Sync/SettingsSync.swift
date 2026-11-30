// Built by Hari - MIT License
import Foundation

/// Which settings may sync, and how they merge: per key, last writer wins.
/// Names that look like secrets, logs, models or paths are refused even if someone allowlists them.
public enum SettingsSync {
    public static let defaultAllowlist = ["theme", "accent", "showBuiltByHari", "locale", "launchPad"]
    private static let forbidden = try! NSRegularExpression(pattern: "token|secret|password|key|log|model|path|dir|auth", options: [.caseInsensitive])

    public static func allowed(_ allowlist: [String], _ key: String) -> Bool {
        guard allowlist.contains(key) else { return false }
        return forbidden.firstMatch(in: key, range: NSRange(location: 0, length: (key as NSString).length)) == nil
    }

    public static func filterOut(_ s: [String: SyncedSetting], allowlist: [String]) -> [String: SyncedSetting] {
        s.filter { allowed(allowlist, $0.key) && $0.value.updatedAt.isFinite }
    }

    /// The remote values that should replace local ones.
    public static func merge(local: [String: SyncedSetting], remote: [String: SyncedSetting], allowlist: [String]) -> [String: SyncedSetting] {
        var patch: [String: SyncedSetting] = [:]
        for (k, v) in filterOut(remote, allowlist: allowlist) {
            if let l = local[k], v.updatedAt <= l.updatedAt { continue }
            patch[k] = v
        }
        return patch
    }
}

/// Connects the app's settings to sync.
/// Both calls are async because the settings store publishes to SwiftUI: it must be touched on the main actor,
/// while the sync service runs on its own actor.
public protocol SyncSettingsAdapter: Sendable {
    var allowlist: [String] { get }
    func current() async -> [String: SyncedSetting]
    func apply(_ patch: [String: SyncedSetting]) async
}

public struct SettingsStoreSyncAdapter: SyncSettingsAdapter {
    private let store: SettingsStore
    public let allowlist: [String]

    public init(store: SettingsStore, allowlist: [String] = SettingsSync.defaultAllowlist) {
        self.store = store; self.allowlist = allowlist
    }

    public func current() async -> [String: SyncedSetting] {
        let s = store
        return await MainActor.run { s.values.synced }
    }

    public func apply(_ patch: [String: SyncedSetting]) async {
        let s = store
        await MainActor.run { s.update { for (k, v) in patch { $0.synced[k] = v } } }
    }
}
