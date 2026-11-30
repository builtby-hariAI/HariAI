// Built by Hari - MIT License
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct OllamaConfig: Sendable, Equatable {
    public var baseURL: URL
    public var model: String
    /// -1 keeps the model loaded.
    public var keepAlive: Int
    public init(baseURL: URL = URL(string: "http://127.0.0.1:11434")!, model: String = "qwen3.5:9b", keepAlive: Int = -1) {
        self.baseURL = baseURL; self.model = model; self.keepAlive = keepAlive
    }
}

/// Local model through Ollama. Tries the Anthropic-compatible /v1/messages first (same client as Claude)
/// and falls back to the native /api/chat if the server does not offer it or sends only reasoning.
public struct OllamaBrain: Brain {
    public let id = "ollama"
    public let kind: BrainKind
    public var config: OllamaConfig
    private let transport: HTTPTransport
    private let client: MessagesClient

    /// `kind` is `.local` for this device's Ollama and `.home` is never used here (that is HomeBrain).
    public init(config: OllamaConfig = OllamaConfig(), transport: HTTPTransport = URLSessionTransport()) {
        self.config = config
        self.transport = transport
        self.kind = .local
        // Ollama ignores the key but wants the header present; first byte can take a while on a cold model.
        self.client = MessagesClient(baseURL: config.baseURL, transport: transport, idleTimeout: 60, thinkingOff: true) { "ollama" }
    }

    public func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        let me = self
        return makeStream { continuation in
            var needNative = false
            var produced = false
            do {
                for try await chunk in me.client.stream(model: me.config.model, request: request) {
                    produced = true
                    continuation.yield(chunk)
                }
            } catch let error as BrainError {
                if produced { throw error }
                switch error {
                case .http(let status, _) where [400, 404, 405, 501].contains(status): needNative = true
                case .emptyReply: needNative = true
                default: throw error
                }
            }
            if produced || !needNative { return }
            for try await chunk in me.nativeStream(request) { continuation.yield(chunk) }
        }
    }

    /// Native /api/chat, newline-delimited JSON, with thinking switched off.
    func nativeStream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        let me = self
        return makeStream { continuation in
            var msgs: [JSONValue] = []
            if let s = request.system, !s.isEmpty { msgs.append(.object(["role": .string("system"), "content": .string(s)])) }
            for m in request.messages { msgs.append(.object(["role": .string(m.role.rawValue), "content": .string(m.content)])) }
            let body: JSONValue = .object([
                "model": .string(me.config.model),
                "messages": .array(msgs),
                "stream": .bool(true),
                "think": .bool(false),
                "keep_alive": .number(Double(me.config.keepAlive)),
                "options": .object(["num_predict": .number(Double(request.maxTokens))]),
            ])
            var req = URLRequest(url: me.config.baseURL.appendingPathComponent("api/chat"))
            req.httpMethod = "POST"
            req.timeoutInterval = 60
            req.setValue("application/json", forHTTPHeaderField: "content-type")
            req.httpBody = try body.serialized()
            let response = try await me.transport.stream(req)
            guard response.status == 200 else {
                var text = ""
                for try await line in response.lines { text += line; if text.count > 400 { break } }
                throw BrainError.http(response.status, String(text.prefix(400)))
            }
            var decoder = OllamaNativeDecoder()
            var produced = false
            for try await line in response.lines {
                for chunk in try decoder.decode(line: line) { produced = true; continuation.yield(chunk) }
                if decoder.finished { break }
            }
            if !produced { throw BrainError.emptyReply }
        }
    }

    public func probe() async -> Bool {
        var req = URLRequest(url: config.baseURL.appendingPathComponent("api/tags"))
        req.timeoutInterval = 2
        guard let result = try? await transport.data(req) else { return false }
        return result.status == 200
    }

    /// Load the model and keep it resident (replaces `launchctl setenv`, which does not survive a reboot).
    public func warmUp() async {
        var req = URLRequest(url: config.baseURL.appendingPathComponent("api/generate"))
        req.httpMethod = "POST"
        req.timeoutInterval = 120
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        let body: JSONValue = .object(["model": .string(config.model), "keep_alive": .number(Double(config.keepAlive))])
        req.httpBody = try? body.serialized()
        _ = try? await transport.data(req)
    }
}
