// Built by Hari - MIT License
import Foundation

/// Face ID / Touch ID / passcode, behind a seam. The iOS layer implements it with LocalAuthentication
/// (`.deviceOwnerAuthentication`, so the passcode works when Face ID fails); tests use a fake.
public protocol Authenticator: Sendable {
    /// False when the phone has no passcode set (the app lock cannot be turned on then).
    func canAuthenticate() -> Bool
    func authenticate(reason: String) async -> Bool
}

public enum LockEnableResult: Equatable, Sendable { case enabled, noPasscode, cancelled }

/// App lock for the phone only (Hari's answer: Face ID or passcode on the phone, no lock on PC or Mac).
/// Locks when the app has been in the background longer than the grace period, and hides content in the app switcher.
@MainActor
public final class AppLockModel: ViewModel {
    public static let storageKey = "appLockEnabled"
    private let auth: Authenticator
    private let store: KeyValueStore
    private let now: @Sendable () -> Date
    public let graceSeconds: TimeInterval

    public private(set) var isEnabled: Bool { willSet { changed() } }
    public private(set) var isLocked: Bool { willSet { changed() } }
    public private(set) var failedAttempts = 0 { willSet { changed() } }
    public private(set) var isUnlocking = false { willSet { changed() } }
    /// Set when the lock was on but the phone no longer has a passcode: the lock is switched off instead of locking the owner out.
    public private(set) var warning: String? { willSet { changed() } }
    private var wentToBackground: Date?
    public private(set) var isInactive = false { willSet { changed() } }

    public init(authenticator: Authenticator, store: KeyValueStore, graceSeconds: TimeInterval = 30,
                now: @escaping @Sendable () -> Date = { Date() }) {
        auth = authenticator; self.store = store; self.graceSeconds = graceSeconds; self.now = now
        let on = store.bool(Self.storageKey)
        isEnabled = on
        isLocked = on          // a cold start with the lock on starts locked
        super.init()
        fallBackIfNoPasscode()
    }

    /// True when the screen must show the cover instead of content: locked, or the app switcher snapshot is being taken.
    public var shieldVisible: Bool { isEnabled && (isLocked || isInactive) }
    public var canEnable: Bool { auth.canAuthenticate() }

    /// Turn the lock on. The person proves it works once, so they cannot lock themselves out by mistake.
    public func enable() async -> LockEnableResult {
        guard auth.canAuthenticate() else { return .noPasscode }
        guard await auth.authenticate(reason: "Turn on the HariAI app lock") else { return .cancelled }
        store.setBool(true, for: Self.storageKey)
        isEnabled = true
        isLocked = false
        return .enabled
    }

    /// Turning it off needs the phone owner too.
    @discardableResult
    public func disable() async -> Bool {
        guard await auth.authenticate(reason: "Turn off the HariAI app lock") else { return false }
        store.setBool(false, for: Self.storageKey)
        isEnabled = false
        isLocked = false
        return true
    }

    /// If the passcode was removed after the lock was turned on, nothing can unlock the app. Drop the lock and say so.
    @discardableResult
    func fallBackIfNoPasscode() -> Bool {
        guard isEnabled, !auth.canAuthenticate() else { return false }
        store.setBool(false, for: Self.storageKey)
        isEnabled = false
        isLocked = false
        warning = "The app lock was turned off because this phone no longer has a passcode. Set a passcode, then turn the lock on again in Settings."
        return true
    }

    public func dismissWarning() { warning = nil }

    public func unlock() async {
        guard isEnabled, isLocked, !isUnlocking else { return }
        if fallBackIfNoPasscode() { return }
        isUnlocking = true
        let ok = await auth.authenticate(reason: "Unlock HariAI")
        isUnlocking = false
        if ok { isLocked = false; failedAttempts = 0 } else { failedAttempts += 1 }
    }

    // MARK: scene phases (the iOS layer forwards scenePhase changes here)

    public func sceneBecameInactive() { isInactive = true }

    public func sceneEnteredBackground() {
        isInactive = true
        if wentToBackground == nil { wentToBackground = now() }
    }

    public func sceneBecameActive() {
        isInactive = false
        if fallBackIfNoPasscode() { wentToBackground = nil; return }
        // A clock moved back (negative elapsed time) must not extend the grace period: treat it as "away too long".
        if let since = wentToBackground, isEnabled { let away = now().timeIntervalSince(since); if away < 0 || away >= graceSeconds { isLocked = true } }
        wentToBackground = nil
    }
}
