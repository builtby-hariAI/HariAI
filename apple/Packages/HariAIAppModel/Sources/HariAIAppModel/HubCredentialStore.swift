// Built by Hari - MIT License
import Foundation
import HariAICore

/// Keeps each paired hub's control endpoint and bearer token. Production uses the Keychain through `SecretStore`.
public protocol HubCredentialStore: HubCredentials {
    func save(peerID: String, endpoint: HubEndpoint)
    func remove(peerID: String)
}

/// Stored as one small JSON secret per hub, so the token never touches settings.json or the notes folder.
public final class SecretHubCredentials: HubCredentialStore, @unchecked Sendable {
    private let secrets: SecretStore
    public init(secrets: SecretStore) { self.secrets = secrets }

    private func key(_ id: String) -> String { "hubctl:" + id }

    public func save(peerID: String, endpoint: HubEndpoint) {
        let v = JSONValue.object(["base": .string(endpoint.base.absoluteString), "token": .string(endpoint.token)])
        if let data = try? v.serialized(), let s = String(data: data, encoding: .utf8) { try? secrets.set(key(peerID), value: s) }
    }

    public func remove(peerID: String) { try? secrets.delete(key(peerID)) }

    public func endpoint(peerID: String) -> HubEndpoint? {
        guard let s = (try? secrets.get(key(peerID))) ?? nil, let v = try? JSONValue.parse(Data(s.utf8)),
              case .object(let o) = v, let base = o["base"]?.string.flatMap(URL.init(string:)), let token = o["token"]?.string,
              !token.isEmpty else { return nil }
        return HubEndpoint(base: base, token: token)
    }
}

/// Where the hub's bearer token comes from. The kit spec is adding the token to the pairing exchange, so the real
/// source is not wired yet: `NoTokenSource` returns nil and hub control then says "needs a newer HariAI".
public protocol HubTokenSource: Sendable {
    /// Called right after a successful pairing with the peer's name and the host the phone typed.
    func endpoint(afterPairingWith peer: PeerRecord, host: String) async -> HubEndpoint?
}

public struct NoTokenSource: HubTokenSource {
    public init() {}
    public func endpoint(afterPairingWith peer: PeerRecord, host: String) async -> HubEndpoint? { nil }
}
