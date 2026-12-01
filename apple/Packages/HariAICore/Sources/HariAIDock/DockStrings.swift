// Built by Hari - MIT License
import Foundation
import HariAICore

/// Every word the dock shows that is not formatted data. One place, so wording (or a translation) changes here only.
public enum DockStrings {
    public static let pcOffline = "PC offline"
    public static let pcAsleep = "PC asleep"
    public static let stale = "Stale"
    public static let connecting = "Connecting"
    public static let statsSharingOff = "Stats sharing off"
    public static let gameBadge = "Game"
    public static let pausedPrefix = "Paused"
    public static let brainPrefix = "Brain"
    public static let defaultTimerLabel = "Timer"
    public static let defaultPCName = "PC"
    public static let separator = " · "

    public static let noMicrophone = "No microphone found"
    public static let micPermissionOff = "Microphone permission is off"
    public static let micOther = "Could not start listening"
    public static let switchedTo = "Switched to"
    public static let gameModeBusy = "PC busy (Game Mode)"
    public static let brainRefused = "Brain refused the request"
    public static let noBrain = "No brain available"
    public static let brainTimeout = "Brain timed out"
    public static let somethingWrong = "Something went wrong"
}

/// How a line should look. The skin maps each tone to its own colour; the logic only says what the line means.
public enum DockTone: String, Equatable, Sendable { case primary, muted, accent, warning, dimmed }

/// One text row of the idle screen: final text, tone and the rectangle the layout gave it.
public struct DockLine: Equatable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var tone: DockTone
    public var placement: DockPlacement
}
