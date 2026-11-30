// Built by Hari - MIT License
import Foundation

public struct SSEEvent: Equatable, Sendable {
    public var event: String?
    public var data: String
}

/// Incremental Server-Sent Events parser. Feed it one line at a time; an event is produced on the blank line.
public struct SSEParser: Sendable {
    private var event: String?
    private var dataLines: [String] = []

    public init() {}

    public mutating func feed(line: String) -> SSEEvent? {
        if line.isEmpty { return flush() }
        if line.hasPrefix(":") { return nil } // comment / keep-alive
        let name: String
        var value: String
        if let colon = line.firstIndex(of: ":") {
            name = String(line[line.startIndex..<colon])
            value = String(line[line.index(after: colon)...])
            if value.hasPrefix(" ") { value.removeFirst() }
        } else {
            name = line; value = ""
        }
        switch name {
        case "event": event = value
        case "data": dataLines.append(value)
        default: break
        }
        return nil
    }

    /// Call at end of stream to get a trailing event that had no blank line.
    public mutating func flush() -> SSEEvent? {
        defer { event = nil; dataLines = [] }
        if dataLines.isEmpty && event == nil { return nil }
        return SSEEvent(event: event, data: dataLines.joined(separator: "\n"))
    }
}

/// Turns Anthropic Messages stream events into text chunks. Used for Claude and for Ollama's
/// Anthropic-compatible endpoint. `thinking` blocks are skipped, so a model that thinks by default
/// never leaks its reasoning into the answer.
public struct MessagesEventDecoder: Sendable {
    public private(set) var finished = false

    public init() {}

    public mutating func decode(_ event: SSEEvent) throws -> [String] {
        guard !event.data.isEmpty, event.data != "[DONE]" else { return [] }
        guard let obj = try? JSONValue.parse(Data(event.data.utf8)), let type = obj["type"]?.string ?? event.event else {
            return []
        }
        switch type {
        case "content_block_delta":
            guard let delta = obj["delta"], delta["type"]?.string == "text_delta", let text = delta["text"]?.string else { return [] }
            return text.isEmpty ? [] : [text]
        case "message_stop":
            finished = true
            return []
        case "error":
            let message = obj["error"]?["message"]?.string ?? "model error"
            throw BrainError.provider(message)
        default:
            return []
        }
    }
}

/// Ollama's native /api/chat streams one JSON object per line.
public struct OllamaNativeDecoder: Sendable {
    public private(set) var finished = false

    public init() {}

    public mutating func decode(line: String) throws -> [String] {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, let obj = try? JSONValue.parse(Data(trimmed.utf8)) else { return [] }
        if let err = obj["error"]?.string { throw BrainError.provider(err) }
        if obj["done"]?.bool == true { finished = true }
        if let text = obj["message"]?["content"]?.string, !text.isEmpty { return [text] }
        return []
    }
}
