// Built by Hari - MIT License
import Foundation

/// Input checks for the settings screen. Pure functions so they are tested here, not in the UI.
public enum SettingsValidation {
    public static let maxShortcutNames = 50
    public static let maxShortcutNameLength = 60
    public static let maxPersonaNotesLength = 2000
    public static let pairingCodeLength = 6

    public struct ShortcutNames: Equatable, Sendable {
        public let accepted: [String]
        public let rejected: [String]
    }

    private static func isAllowedShortcutCharacter(_ u: Unicode.Scalar) -> Bool {
        switch u {
        case "A"..."Z", "a"..."z", "0"..."9", " ", "_", "-": return true
        default: return false
        }
    }

    /// Split a comma-separated list into shortcut names. Accepted names are trimmed, unique, at most 60
    /// characters of letters, digits, space, underscore or hyphen, and at most 50 in total.
    /// Everything else is returned in `rejected` so the UI can show it.
    public static func shortcutNames(from text: String) -> ShortcutNames {
        var accepted: [String] = []
        var rejected: [String] = []
        var seen = Set<String>()
        for part in text.split(separator: ",", omittingEmptySubsequences: true) {
            let name = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if name.isEmpty { continue }
            guard name.count <= maxShortcutNameLength, name.unicodeScalars.allSatisfy(isAllowedShortcutCharacter) else {
                rejected.append(name); continue
            }
            if seen.contains(name) { continue }          // duplicate: quietly dropped
            if accepted.count >= maxShortcutNames { rejected.append(name); continue }
            seen.insert(name)
            accepted.append(name)
        }
        return ShortcutNames(accepted: accepted, rejected: rejected)
    }

    /// The trimmed address when it is an http(s) URL with a host, otherwise nil.
    public static func ollamaURL(_ s: String) -> String? {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              let c = URLComponents(string: t), let scheme = c.scheme?.lowercased(),
              scheme == "http" || scheme == "https", let host = c.host, !host.isEmpty else { return nil }
        return t
    }

    /// Persona notes capped at 2000 characters.
    public static func personaNotes(_ s: String) -> String {
        s.count > maxPersonaNotesLength ? String(s.prefix(maxPersonaNotesLength)) : s
    }

    /// The device name or address to pair with, without surrounding spaces.
    public static func pairHost(_ s: String) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Exactly six ASCII digits.
    public static func isValidPairingCode(_ s: String) -> Bool {
        s.count == pairingCodeLength && s.unicodeScalars.allSatisfy { "0"..."9" ~= $0 }
    }

    /// Keep only digits, at most six, as the person types a pairing code.
    public static func pairingCodeInput(_ s: String) -> String {
        String(s.unicodeScalars.filter { "0"..."9" ~= $0 }.prefix(pairingCodeLength).map(Character.init))
    }
}
