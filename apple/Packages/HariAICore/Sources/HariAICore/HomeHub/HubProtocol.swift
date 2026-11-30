// Built by Hari - MIT License
import Foundation

/// Wire rules of the home-brain HTTP transport, shared with the Node server in HariAI `win/services/brain`
/// (spec: hari-app-kit `home-brain.md`). Everything here is portable and tested on Windows.
public enum HubLimits {
    public static let defaultPort: UInt16 = 47822
    public static let maxBody = 64 * 1024
    public static let maxHeaderBytes = 8 * 1024
    public static let maxMessages = 40
    public static let maxText = 8000
    public static let chatPerMinute = 20
    public static let pairPerMinute = 10
    public static let controlPerMinute = 30
    public static let windowMs = 60_000
    public static let maxStreams = 2
    public static let pairingTTLms = 120_000
    public static let pairingMaxTries = 5
}

/// Error names on the wire (`{"error":"<code>"}`). Same names as the Node server, plus the control additions.
public enum HubErrorCode: String, Error, Sendable, CaseIterable {
    case appClosed = "app_closed", gameMode = "game_mode", notPaired = "not_paired", badCode = "bad_code"
    case rateLimited = "rate_limited", busy, badMessages = "bad_messages", tooLarge = "too_large", badJSON = "bad_json"
    case badHost = "bad_host", notFound = "not_found", method, serverError = "server_error", modelError = "model_error"
    case httpsRequired = "https_required", peerMismatch = "peer_mismatch", pairingClosed = "pairing_closed"
    // Hub control (spec proposal)
    case badRequest = "bad_request", unknownTarget = "unknown_target", targetUnreachable = "target_unreachable"
    case unsupported, refused, appNotAllowed = "app_not_allowed"
}

public enum HubJSON {
    public static func error(_ code: HubErrorCode) -> JSONValue { .object(["error": .string(code.rawValue)]) }
}

/// NDJSON framing for `/api/chat`: zero or more `{"token":..}` lines, then exactly one `{"done":true}` or `{"error":..}`.
public enum HubFraming {
    public static func line(_ v: JSONValue) -> String {
        let data = (try? v.serialized()) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self) + "\n"
    }
    public static func token(_ t: String) -> String { line(.object(["token": .string(t)])) }
    public static let done = line(.object(["done": .bool(true)]))
    public static func error(_ c: HubErrorCode) -> String { line(HubJSON.error(c)) }

    /// Split an NDJSON body into its objects (tests and clients).
    public static func parse(_ text: String) -> [JSONValue] {
        text.split(separator: "\n").compactMap { try? JSONValue.parse(Data($0.utf8)) }
    }
}

/// Request validation for `/api/chat` (same rules as the Node server: 1 to 40 messages, role user or assistant,
/// string content of at most 8000 UTF-16 units, the last one from the user).
public enum HubValidation {
    public static func messages(_ value: JSONValue?) -> [ChatMessage]? {
        guard let arr = value?.array, !arr.isEmpty, arr.count <= HubLimits.maxMessages else { return nil }
        var out: [ChatMessage] = []
        for m in arr {
            guard let roleName = m["role"]?.string, let role = ChatMessage.Role(rawValue: roleName), role != .system,
                  let content = m["content"]?.string, content.utf16.count <= HubLimits.maxText else { return nil }
            out.append(ChatMessage(role: role, content: content))
        }
        return out.last?.role == .user ? out : nil
    }

    /// Control ids and app names: short, plain ASCII.
    public static func isSimpleName(_ s: String) -> Bool {
        !s.isEmpty && s.utf8.count <= 40 && s.unicodeScalars.allSatisfy {
            $0.value < 128 && (CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-")
        }
    }
}
