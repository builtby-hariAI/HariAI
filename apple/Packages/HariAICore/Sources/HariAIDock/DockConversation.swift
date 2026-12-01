// Built by Hari - MIT License
import Foundation
import HariAICore

/// What the voice view shows besides the face: the live transcript, the streaming reply and a short caption.
public struct DockConversation: Equatable, Sendable {
    public static let failoverCaptionSeconds: TimeInterval = 2
    public static let noticeCaptionSeconds: TimeInterval = 4

    public private(set) var transcript = ""
    public private(set) var reply = ""
    private var caption: String?
    private var captionUntil: Date?
    public init() {}

    public func visibleCaption(_ now: Date) -> String? {
        guard let c = caption, let until = captionUntil, now < until else { return nil }
        return c
    }

    public mutating func setCaption(_ text: String, for seconds: TimeInterval, now: Date) {
        caption = text; captionUntil = now.addingTimeInterval(seconds)
    }

    public mutating func apply(_ event: VoiceEvent, now: Date) {
        switch event {
        case .phase(let p):
            // A new turn clears the old words; the last reply stays readable until then.
            if p == .listening { transcript = ""; reply = ""; caption = nil; captionUntil = nil }
        case .partialText(let t), .heard(let t): transcript = t
        case .problem(let p): setCaption(Self.message(p), for: Self.noticeCaptionSeconds, now: now)
        case .notice(let text): setCaption(text, for: Self.noticeCaptionSeconds, now: now)
        case .micLevel, .outputLevel, .paused: break
        }
    }

    public mutating func apply(_ event: RouterEvent, now: Date) {
        switch event {
        case .route: reply = ""
        case .token(let s): reply += s
        case .failover(_, let to):
            reply = ""
            setCaption("\(DockStrings.switchedTo) \(DockFormat.brainBadge(DockBrain(to)))", for: Self.failoverCaptionSeconds, now: now)
        case .done: break
        }
    }

    public mutating func fail(_ error: Error, now: Date) {
        setCaption(Self.message(error), for: Self.noticeCaptionSeconds, now: now)
    }

    public static func message(_ p: VoiceProblem) -> String {
        switch p {
        case .noMicrophone: return DockStrings.noMicrophone
        case .permissionDenied: return DockStrings.micPermissionOff
        case .other: return DockStrings.micOther
        }
    }

    public static func message(_ error: Error) -> String {
        guard let e = error as? BrainError else { return DockStrings.somethingWrong }
        switch e {
        case .refused(let why): return why == "game_mode" ? DockStrings.gameModeBusy : DockStrings.brainRefused
        case .unavailable, .notConfigured: return DockStrings.noBrain
        case .timeout: return DockStrings.brainTimeout
        default: return DockStrings.somethingWrong
        }
    }
}
