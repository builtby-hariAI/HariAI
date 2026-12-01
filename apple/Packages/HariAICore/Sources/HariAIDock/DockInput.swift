// Built by Hari - MIT License
import Foundation
import HariAICore

/// Hari's rule, written down so a test can hold it: no wake word and no always-on listening.
/// The microphone opens only after a press, a tap or the push-to-talk key, and closes on release or after `DockInputController.maxToggleListen`.
public enum DockPolicy {
    public static let wakeWordEnabled = false
    public static let alwaysListening = false
}

/// The slice of `VoiceSession` the dock needs. `VoiceSession` already has all of it.
public protocol DockVoiceControlling: Sendable {
    func pressDown() async
    func pressUp() async
    func cancel() async
    var phase: VoicePhase { get async }
}
extension VoiceSession: DockVoiceControlling {}

public enum DockInput: Equatable, Sendable {
    /// Finger or mouse goes down / up on the face.
    case faceDown, faceUp
    /// Any other tap. Wakes the screen at night, dismisses an alert; never opens the microphone.
    case touchElsewhere
    /// Push-to-talk key (default Right Option). Key repeat is ignored.
    case hotkeyDown, hotkeyUp
}

/// Touch and hotkey handling.
///  - Hold the face (or the key) to talk, release to send.
///  - A quick tap on the face toggles: the first tap starts listening, the next tap sends. A toggle never stays open longer than `maxToggleListen`.
///  - A tap while Hari is speaking stops the speech. A tap while thinking starts a new turn (the old one is cancelled).
///  - At night a touch only wakes the screen. A ringing alert is dismissed by any tap or key; nothing else happens.
public actor DockInputController {
    public static let maxToggleListen: TimeInterval = 20
    public static let defaultHoldThreshold: TimeInterval = 0.4

    private let voice: DockVoiceControlling
    private let screen: @Sendable () -> DockScreen
    private let send: @Sendable (DockEvent) -> Void
    private let dismissAlert: @Sendable () -> Void
    private let clock: @Sendable () -> Date
    private let holdThreshold: TimeInterval

    private var pressStart: Date?
    private var swallowNextUp = false
    private var toggleStart: Date?
    private var hotkeyHeld = false

    public init(voice: DockVoiceControlling,
                screen: @escaping @Sendable () -> DockScreen,
                send: @escaping @Sendable (DockEvent) -> Void,
                dismissAlert: @escaping @Sendable () -> Void = {},
                holdThreshold: TimeInterval = DockInputController.defaultHoldThreshold,
                clock: @escaping @Sendable () -> Date = { Date() }) {
        self.voice = voice; self.screen = screen; self.send = send
        self.dismissAlert = dismissAlert; self.holdThreshold = holdThreshold; self.clock = clock
    }

    public func handle(_ input: DockInput) async {
        let now = clock()
        let isUp = input == .faceUp || input == .hotkeyUp
        if !isUp { send(.userTouch) }
        let current = screen()

        if current == .alert {
            if !isUp { dismissAlert() }
            swallowNextUp = (input == .faceDown)
            return
        }

        switch input {
        case .touchElsewhere:
            return
        case .faceDown:
            if current == .night { swallowNextUp = true; return }   // first touch only wakes
            let phase = await voice.phase
            if phase == .speaking {
                await voice.cancel(); swallowNextUp = true
            } else if phase == .listening, toggleStart != nil {
                toggleStart = nil; swallowNextUp = true
                await voice.pressUp()
            } else {
                pressStart = now; swallowNextUp = false
                await voice.pressDown()
            }
        case .faceUp:
            if swallowNextUp { swallowNextUp = false; return }
            guard let start = pressStart else { return }
            pressStart = nil
            if now.timeIntervalSince(start) >= holdThreshold { await voice.pressUp() }
            else { toggleStart = now }                                // quick tap: stay listening until the next tap
        case .hotkeyDown:
            guard !hotkeyHeld else { return }                         // key repeat
            hotkeyHeld = true; toggleStart = nil
            if await voice.phase == .listening { return }
            await voice.pressDown()
        case .hotkeyUp:
            guard hotkeyHeld else { return }
            hotkeyHeld = false
            await voice.pressUp()
        }
    }

    /// Call about once a second: a tap-to-toggle turn that was never finished is closed so the microphone cannot stay open.
    public func tick() async {
        guard let start = toggleStart else { return }
        if await voice.phase != .listening { toggleStart = nil; return }
        if clock().timeIntervalSince(start) >= Self.maxToggleListen {
            toggleStart = nil
            await voice.pressUp()
        }
    }
}
