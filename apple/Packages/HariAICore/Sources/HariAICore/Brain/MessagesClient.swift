// Built by Hari - MIT License
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One client for every Anthropic-format brain: Claude's API and Ollama's /v1/messages.
/// Only the base URL, model and key change. No tool_choice and no cache fields are ever sent,
/// because Ollama does not support them.
public struct MessagesClient: Sendable {
    public static let anthropicVersion = "2023-06-01"

    public var baseURL: URL
    public var transport: HTTPTransport
    /// Returns the API key to send, or nil for none. Evaluated per request so a key change applies at once.
    public var apiKey: @Sendable () -> String?
    /// Seconds without any bytes before the request fails (URLSession idle timeout).
    public var idleTimeout: TimeInterval
    /// Ask the server to skip reasoning (Qwen-style models think by default; that kills time to first token).
    public var thinkingOff: Bool

    public init(baseURL: URL, transport: HTTPTransport = URLSessionTransport(), idleTimeout: TimeInterval = 15,
                thinkingOff: Bool = false, apiKey: @escaping @Sendable () -> String?) {
        self.baseURL = baseURL; self.transport = transport; self.idleTimeout = idleTimeout
        self.thinkingOff = thinkingOff; self.apiKey = apiKey
    }

    /// Anthropic wants `system` at the top level and strictly alternating user/assistant turns.
    static func normalize(system: String?, messages: [ChatMessage]) -> (system: String?, turns: [ChatMessage]) {
        var systemParts: [String] = []
        if let s = system, !s.isEmpty { systemParts.append(s) }
        var turns: [ChatMessage] = []
        for m in messages {
            if m.role == .system { systemParts.append(m.content); continue }
            if var last = turns.last, last.role == m.role {
                last.content += "\n\n" + m.content
                turns[turns.count - 1] = last
            } else {
                turns.append(m)
            }
        }
        if turns.first?.role == .assistant { turns.insert(.user("(start)"), at: 0) }
        return (systemParts.isEmpty ? nil : systemParts.joined(separator: "\n\n"), turns)
    }

    func buildRequest(model: String, request: BrainRequest) throws -> URLRequest {
        let norm = Self.normalize(system: request.system, messages: request.messages)
        var body: [String: JSONValue] = [
            "model": .string(model),
            "max_tokens": .number(Double(request.maxTokens)),
            "stream": .bool(true),
            "messages": .array(norm.turns.map { .object(["role": .string($0.role.rawValue), "content": .string($0.content)]) }),
        ]
        if let s = norm.system { body["system"] = .string(s) }
        if thinkingOff { body["thinking"] = .object(["type": .string("disabled")]) }

        var req = URLRequest(url: baseURL.appendingPathComponent("v1/messages"))
        req.httpMethod = "POST"
        req.timeoutInterval = idleTimeout
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.setValue(Self.anthropicVersion, forHTTPHeaderField: "anthropic-version")
        if let key = apiKey() { req.setValue(key, forHTTPHeaderField: "x-api-key") }
        req.httpBody = try JSONValue.object(body).serialized()
        return req
    }

    public func stream(model: String, request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        let client = self
        return makeStream { continuation in
            let req = try client.buildRequest(model: model, request: request)
            let response = try await client.transport.stream(req)
            guard response.status == 200 else {
                var body = ""
                for try await line in response.lines { body += line; if body.count > 400 { break } }
                throw BrainError.http(response.status, String(body.prefix(400)))
            }
            var parser = SSEParser()
            var decoder = MessagesEventDecoder()
            var produced = false
            for try await line in response.lines {
                if let event = parser.feed(line: line) {
                    for chunk in try decoder.decode(event) { produced = true; continuation.yield(chunk) }
                    if decoder.finished { break }
                }
            }
            if !decoder.finished, let event = parser.flush() {
                for chunk in try decoder.decode(event) { produced = true; continuation.yield(chunk) }
            }
            if !produced { throw BrainError.emptyReply }
        }
    }
}
