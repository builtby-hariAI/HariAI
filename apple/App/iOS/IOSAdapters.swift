// Built by Hari - MIT License
#if os(iOS)
import Foundation
import LocalAuthentication
import UserNotifications
import HariAICore
import HariAIAppModel

/// Face ID / Touch ID with the device passcode as the fallback (`.deviceOwnerAuthentication`), so a failed face scan
/// never locks Hari out. Needs NSFaceIDUsageDescription (set in project.yml).
struct LocalAuthenticator: Authenticator {
    func canAuthenticate() -> Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
    }

    func authenticate(reason: String) async -> Bool {
        let ctx = LAContext()
        return (try? await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }
}

final class DefaultsStore: KeyValueStore, @unchecked Sendable {
    func bool(_ key: String) -> Bool { UserDefaults.standard.bool(forKey: "ios." + key) }
    func setBool(_ value: Bool, for key: String) { UserDefaults.standard.set(value, forKey: "ios." + key) }
}

/// Local reminders through UNUserNotificationCenter. iOS keeps at most 64 pending, the model stops at 60.
struct NotificationReminders: ReminderScheduler {
    func requestAuthorization() async -> Bool {
        let c = UNUserNotificationCenter.current()
        let s = await c.notificationSettings()
        switch s.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .notDetermined: return (try? await c.requestAuthorization(options: [.alert, .sound])) ?? false
        default: return false
        }
    }

    func pendingCount() async -> Int { await UNUserNotificationCenter.current().pendingNotificationRequests().count }

    func schedule(text: String, at date: Date) async throws {
        let content = UNMutableNotificationContent()
        content.title = "Reminder"
        content.body = text
        content.sound = .default
        let seconds = max(1, date.timeIntervalSinceNow)
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false)
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: trigger))
    }
}

/// Pairing and syncing through the app's `SyncService` (created by `AppModel.configureSync`).
final class SyncDeviceService: DeviceService, @unchecked Sendable {
    private let app: AppModel
    private let credentials: HubCredentialStore
    private let tokens: HubTokenSource

    init(app: AppModel, credentials: HubCredentialStore, tokens: HubTokenSource) {
        self.app = app; self.credentials = credentials; self.tokens = tokens
    }

    var isEnabled: Bool { get async { await MainActor.run { app.settings.values.devicesEnabled } } }

    func setEnabled(_ on: Bool) async {
        await MainActor.run { app.settings.update { $0.devicesEnabled = on } }
        await app.configureSync()
    }

    private func service() async -> SyncService? { await MainActor.run { app.sync } }

    func peers() async -> [PeerRecord] { await service()?.peers() ?? [] }

    func pair(host: String, code: String) async throws -> PeerRecord {
        guard let s = await service() else { throw SyncError.disabled }
        let peer = try await s.pair(host: host, promptCode: { code })
        if let ep = await tokens.endpoint(afterPairingWith: peer, host: host) { credentials.save(peerID: peer.id, endpoint: ep) }
        await app.refreshPeers()
        return peer
    }

    func unpair(_ id: String) async {
        _ = await service()?.unpair(id)
        credentials.remove(peerID: id)
        await app.refreshPeers()
    }

    func sync(peerID: String) async throws -> SyncService.Summary {
        guard let s = await service() else { throw SyncError.disabled }
        return try await s.sync(with: peerID)
    }
}
#endif
