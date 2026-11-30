// Built by Hari - MIT License
import Foundation

/// What this device says about itself on `GET /api/hello`: the one unauthenticated discovery hint a setup wizard on the same
/// tailnet uses to learn "this is a HariAI hub" before any pairing. Nothing else is ever in the reply.
public struct HubHelloInfo: Sendable, Equatable {
    public enum Role: String, Sendable { case hub, satellite, standalone }
    public var role: Role
    /// The device display name, user-set or the hostname. Trimmed and capped at 40 characters when sent.
    public var name: String
    public init(role: Role = .standalone, name: String = "") { self.role = role; self.name = name }
}

public enum HubHello {
    public static let nameMax = 40
    public static let protocols = [1, 2]
    public static let perMinute = 10
    /// Shared vector: Vectors/hub-hello.json (the Node side reads the same file).
    public static func clean(_ raw: String, fallback: String = "HariAI") -> String {
        func tidy(_ s: String) -> String {
            let noControl = String(s.unicodeScalars.map { $0.value < 0x20 || $0.value == 0x7f ? " " : Character($0) })
            return noControl.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        }
        var pick = tidy(raw)
        if pick.isEmpty { pick = tidy(fallback) }
        if pick.isEmpty { pick = "HariAI" }
        return String(pick.prefix(nameMax)).trimmingCharacters(in: .whitespaces)
    }
    /// Exactly {"app","role","name","protocol","pairing"} and nothing else.
    public static func reply(_ info: HubHelloInfo, pairingOpen: Bool, fallbackName: String = "HariAI") -> JSONValue {
        .object(["app": .string("HariAI"), "role": .string(info.role.rawValue), "name": .string(clean(info.name, fallback: fallbackName)),
                 "protocol": .array(protocols.map { .number(Double($0)) }), "pairing": .string(pairingOpen ? "open" : "closed")])
    }
}
