// Built by Hari - MIT License
import Foundation

public enum HubModelError: Error, Equatable, Sendable {
    /// The router failed over after text was already sent, so the answer cannot be continued cleanly.
    case restartedAfterOutput
}

/// The hub's brain is the router. For Hari: Claude through the logged-in `claude -p` first; a local model only when he
/// enables it later. The hub never routes to `.home` (it would ask itself).
public struct RouterHubModel: HubModel {
    public let name: String?
    private let router: BrainRouter
    private let maxTokens: Int

    public init(router: BrainRouter, name: String? = nil, maxTokens: Int = 2048) {
        self.router = router; self.name = name; self.maxTokens = maxTokens
    }

    public func stream(messages: [ChatMessage], deviceID: String) -> AsyncThrowingStream<String, Error> {
        let lastUser = messages.last(where: { $0.role == .user })?.content ?? ""
        let request = BrainRequest(messages: messages, maxTokens: maxTokens, tier: TierClassifier.tier(for: lastUser))
        let events = router.respond(request)
        return makeStream { out in
            var sent = false
            for try await ev in events {
                switch ev {
                case .token(let t): sent = true; out.yield(t)
                // A brain that failed before any text lets the next one answer cleanly; after text it cannot.
                case .failover: if sent { throw HubModelError.restartedAfterOutput }
                case .route, .done: break
                }
            }
        }
    }
}

public enum HubRouterFactory {
    /// A router with no home brain: cloud first, local only when enabled.
    public static func make(cloud: Brain?, local: Brain?, localEnabled: Bool, mode: RouteMode = .auto) -> BrainRouter {
        var brains: [RouteTarget: Brain] = [:]
        if let cloud { brains[.cloud] = cloud }
        if localEnabled, let local { brains[.local] = local }
        return BrainRouter(brains: brains, order: [.cloud, .local], mode: mode)
    }

    #if os(macOS)
    /// Hari's Mac: the logged-in Claude Code CLI, plus Ollama when the local model switch is on.
    public static func macDefault(localEnabled: Bool, ollama: OllamaConfig = OllamaConfig()) -> BrainRouter {
        make(cloud: ClaudeCLIBrain(), local: OllamaBrain(config: ollama), localEnabled: localEnabled)
    }
    #endif
}
