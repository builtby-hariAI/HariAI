// Built by Hari - MIT License
#if canImport(AVFoundation)
import Foundation
import AVFoundation
#if canImport(UserNotifications)
import UserNotifications
#endif
#if os(macOS)
import AppKit
#endif
#if canImport(UIKit)
import UIKit
#endif

/// Rings with a looping AVAudioPlayer until every ringing timer is dismissed. It rings at night, so it is not
/// muted by the cue switch. On macOS it follows the pinned output device.
public final class AppleTimerAlarm: TimerAlarm, @unchecked Sendable {
    private let lock = NSLock()
    private var ringing: Set<String> = []
    private var player: AVAudioPlayer?
    private let outputDeviceUID: @Sendable () -> String?

    public init(outputDeviceUID: @escaping @Sendable () -> String? = { nil }) { self.outputDeviceUID = outputDeviceUID }

    public func startRinging(_ timer: HariTimer) {
        lock.lock(); ringing.insert(timer.id); lock.unlock()
        DispatchQueue.main.async { [self] in
            lock.lock(); defer { lock.unlock() }
            guard player == nil else { return }
            #if os(iOS)
            try? AVAudioSession.sharedInstance().setCategory(.playback, options: [])
            try? AVAudioSession.sharedInstance().setActive(true)
            #endif
            guard let p = try? AVAudioPlayer(data: AlarmTone.wavData()) else { return }
            p.numberOfLoops = -1
            p.volume = 1
            #if os(macOS)
            // A saved UID may belong to a dock or monitor that is unplugged now: use it only if it still exists.
            let present = AudioOutputDevices.all()
            let saved = outputDeviceUID().flatMap { uid in present.contains(where: { $0.id == uid }) ? uid : nil }
            if let uid = saved ?? AudioOutputDevices.builtInSpeaker()?.id { p.currentDevice = uid }
            #endif
            p.prepareToPlay()
            if !p.play() {
                // The pinned device refused: fall back to the system default output so the alarm is never silent.
                #if os(macOS)
                p.currentDevice = nil
                #endif
                p.prepareToPlay(); _ = p.play()
            }
            player = p
        }
    }

    public func stopRinging(id: String) {
        lock.lock(); ringing.remove(id); let empty = ringing.isEmpty; lock.unlock()
        guard empty else { return }
        DispatchQueue.main.async { [self] in
            lock.lock(); defer { lock.unlock() }
            guard ringing.isEmpty else { return }
            player?.stop(); player = nil
        }
    }
}

#if canImport(UserNotifications)
/// Backup: a system notification at the end time, for when the app is not running (or the phone is locked).
/// Uses a calendar trigger (a wall-clock moment), not a countdown.
public final class UNTimerNotifier: TimerBackupNotifier, @unchecked Sendable {
    public static let idPrefix = "hariai.timer."
    public init() {}

    public static func requestPermission() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    public func schedule(_ timer: HariTimer) {
        let content = UNMutableNotificationContent()
        content.title = timer.label
        content.body = "Time is up."
        content.sound = .default
        content.interruptionLevel = .timeSensitive
        let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: timer.endsAt)
        let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.idPrefix + timer.id, content: content, trigger: trigger))
    }

    public func cancel(id: String) {
        let c = UNUserNotificationCenter.current()
        c.removePendingNotificationRequests(withIdentifiers: [Self.idPrefix + id])
        c.removeDeliveredNotifications(withIdentifiers: [Self.idPrefix + id])
    }
}

/// While the app is in front the alarm already rings, so the timer backup banner is hidden; other notifications show.
public final class HariNotificationPresenter: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    public func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                       withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        if notification.request.identifier.hasPrefix(UNTimerNotifier.idPrefix) { completionHandler([]) }
        else { completionHandler([.banner, .sound]) }
    }
}
#endif

/// Checks the wall clock the moment the Mac wakes or the app comes back to the front.
public final class TimerWakeObserver: @unchecked Sendable {
    private var tokens: [NSObjectProtocol] = []
    public init(scheduler: TimerScheduler) {
        #if os(macOS)
        tokens.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { _ in
            Task { await scheduler.wake() }
        })
        #elseif canImport(UIKit) && !os(watchOS)
        tokens.append(NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { _ in
            Task { await scheduler.wake() }
        })
        #endif
    }
    deinit {
        #if os(macOS)
        for t in tokens { NSWorkspace.shared.notificationCenter.removeObserver(t) }
        #else
        for t in tokens { NotificationCenter.default.removeObserver(t) }
        #endif
    }
}
#endif
