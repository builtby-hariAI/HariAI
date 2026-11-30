// Built by Hari - MIT License
import Foundation
import HariAICore

public enum TempLevel: String, Equatable, Sendable { case ok, warm, hot, unknown }

/// Plain-words formatting shared by every screen. Hand-rolled, so output is the same on every platform.
public enum Format {
    public static func temperature(_ celsius: Double?) -> String {
        guard let c = celsius, c.isFinite else { return "--" }
        return "\(SafeInt.clamped(c, in: -999...9999)) \u{00B0}C"
    }

    /// Below 70 is fine, 70-84 warm, 85 and up hot (the colour goes from `up` to `dn`).
    public static func tempLevel(_ celsius: Double?) -> TempLevel {
        guard let c = celsius, c.isFinite else { return .unknown }
        return c >= 85 ? .hot : (c >= 70 ? .warm : .ok)
    }

    public static func percent(_ value: Double?) -> String {
        guard let v = value, v.isFinite else { return "--" }
        return "\(SafeInt.clamped(v, in: 0...100))%"
    }

    public static func bytes(_ n: Int64) -> String {
        let units = ["B", "KB", "MB", "GB", "TB"]
        var v = Double(max(0, n)), i = 0
        while v >= 1000, i < units.count - 1 { v /= 1000; i += 1 }
        if i == 0 { return "\(SafeInt.clamped(v, in: 0...999, rule: .towardZero)) B" }
        let rounded = (v * 10).rounded() / 10
        if let whole = SafeInt.exact(rounded) { return "\(whole) \(units[i])" }
        return "\(rounded) \(units[i])"
    }

    /// "just now", "5 min ago", "2 h ago", "3 days ago".
    public static func ago(from past: Date?, to now: Date) -> String {
        guard let past else { return "never" }
        let s = SafeInt.clamped(now.timeIntervalSince(past), in: Int(Int32.min)...Int(Int32.max), rule: .towardZero)
        if s < 45 { return "just now" }
        if s < 3600 { return "\(max(1, s / 60)) min ago" }
        if s < 86_400 { return "\(s / 3600) h ago" }
        return s / 86_400 == 1 ? "1 day ago" : "\(s / 86_400) days ago"
    }

    private static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let isoPlain = ISO8601DateFormatter()

    /// The sync records store ISO-8601 text.
    public static func ago(fromISO iso: String?, to now: Date) -> String {
        guard let iso else { return "never" }
        return ago(from: isoFractional.date(from: iso) ?? isoPlain.date(from: iso), to: now)
    }

    /// First line of a note as a short title (40 characters at most).
    public static func shortTitle(_ text: String) -> String {
        let first = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let t = first.trimmingCharacters(in: .whitespaces)
        return t.count <= 40 ? t : String(t.prefix(39)) + "\u{2026}"
    }

    public static func routeLabel(_ route: RouteTarget?) -> String {
        switch route {
        case .home: return "Home brain"
        case .cloud: return "Claude"
        case .local: return "This device"
        case .none: return ""
        }
    }

    /// Plain-language message for a failed chat turn (same wording on every platform, phone flavoured).
    public static func friendly(_ error: Error) -> String {
        if let b = error as? BrainError {
            switch b {
            case .unavailable(let s), .notConfigured(let s): return s
            case .refused(let why):
                switch why {
                case "game_mode": return "Your computer is busy with a game, so it cannot answer right now."
                case "no_model": return "Your computer has no AI model installed yet."
                case "busy": return "Your computer is answering something else. Try again in a moment."
                case "app_closed", "not_open": return "Open HariAI on your Mac or PC first."
                default: return "Your computer said no (\(why))."
                }
            case .http(let status, _): return status == 401 ? "The Claude key was not accepted. Check it in Settings." : "The AI service answered with an error (\(status))."
            case .timeout: return "That took too long. Try again."
            case .emptyReply: return "The AI sent back an empty answer."
            case .process(_, let s): return s.isEmpty ? "The AI stopped with an error." : s
            case .provider(let s), .badResponse(let s): return s
            }
        }
        if error is URLError { return "I could not reach the AI. Check that Tailscale is on." }
        return "Something went wrong. Try again."
    }

    /// Message for a failed pairing or sync step.
    public static func friendly(sync error: Error, peer: String = "the other device") -> String {
        switch error as? SyncError {
        case .codeMismatch?: return "The code did not match, so nothing was paired. Ask \(peer) for a new code."
        case .pairingDeclined?: return "\(peer) said no to pairing."
        case .pairingNotOpen?: return "Open pairing on \(peer) first, then enter the code it shows."
        case .tailscaleNotRunning?: return "Start Tailscale on this phone, then try again."
        case .disabled?: return "Turn on Devices in Settings first."
        case .noAddress?, .refused?, .timeout?, .closed?: return "I could not reach \(peer). Is it on, open, and on Tailscale?"
        default: return "That did not finish. Check the name and try again."
        }
    }
}

/// Answers are short when spoken and detailed when typed (Hari's rule).
public enum SpokenStyle {
    public static let systemHint = "The answer will be read aloud. Reply in one to three short plain sentences. No lists, no markdown."

    /// Strip markdown and cap at three sentences so text-to-speech sounds natural even if the model rambles.
    public static func forSpeech(_ text: String, maxSentences: Int = 3, maxChars: Int = 320) -> String {
        var t = text
        for mark in ["**", "__", "`", "#", ">"] { t = t.replacingOccurrences(of: mark, with: "") }
        t = t.split(whereSeparator: \.isNewline).map { line -> String in
            var l = line.trimmingCharacters(in: .whitespaces)
            if l.hasPrefix("- ") || l.hasPrefix("* ") { l = String(l.dropFirst(2)) }
            return l
        }.filter { !$0.isEmpty }.joined(separator: " ")
        var out = "", count = 0
        for ch in t {
            out.append(ch)
            if ".!?".contains(ch) { count += 1; if count >= maxSentences { break } }
            if out.count >= maxChars { break }
        }
        return out.trimmingCharacters(in: .whitespaces)
    }
}
