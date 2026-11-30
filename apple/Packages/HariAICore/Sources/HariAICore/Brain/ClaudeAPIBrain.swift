// Built by Hari - MIT License
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct ClaudeAPIConfig: Sendable, Equatable {
    public var baseURL: URL
    public var fastModel: String
    public var smartModel: String
    public init(baseURL: URL = URL(string: "https://api.anthropic.com")!,
                fastModel: String = "claude-haiku-5-5", smartModel: String = "claude-sonnet-5-5") {
        self.baseURL = baseURL; self.fastModel = fastModel; self.smartModel = smartModel
    }
}

/// Claude through the API with the user's own key. Optional: off unless the user typed a key.
/// The key lives in the Keychain (account `anthropic-api-key`) and is read for every request.
public struct ClaudeAPIBrain: Brain {
    public static let keyAccount = "anthropic-api-key"

    public let id = "claude-api"
    public let kind: BrainKind = .cloud
    public var config: ClaudeAPIConfig
    private let secrets: SecretStore
    private let transport: HTTPTransport
    private let client: MessagesClient

    public init(config: ClaudeAPIConfig = ClaudeAPIConfig(), secrets: SecretStore, transport: HTTPTransport = URLSessionTransport()) {
        self.config = config
        self.secrets = secrets
        self.transport = transport
        let store = secrets
        self.client = MessagesClient(baseURL: config.baseURL, transport: transport, idleTimeout: 15) {
            (try? store.get(ClaudeAPIBrain.keyAccount)) ?? nil
        }
    }

    public var hasKey: Bool {
        if let k = try? secrets.get(Self.keyAccount), !k.isEmpty { return true }
        return false
    }

    public func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        guard hasKey else {
            return AsyncThrowingStream { $0.finish(throwing: BrainError.notConfigured("No Claude API key")) }
        }
        let model = request.tier == .smart ? config.smartModel : config.fastModel
        return client.stream(model: model, request: request)
    }

    /// Authenticated GET /v1/models with a 2 s timeout. 401 means the key is bad, so the brain counts as down.
    public func probe() async -> Bool {
        guard let key = (try? secrets.get(Self.keyAccount)) ?? nil, !key.isEmpty else { return false }
        var req = URLRequest(url: config.baseURL.appendingPathComponent("v1/models"))
        req.timeoutInterval = 2
        req.setValue(key, forHTTPHeaderField: "x-api-key")
        req.setValue(MessagesClient.anthropicVersion, forHTTPHeaderField: "anthropic-version")
        guard let result = try? await transport.data(req) else { return false }
        return result.status == 200
    }
}
