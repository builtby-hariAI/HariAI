// Built by Hari - MIT License
import Foundation

#if canImport(FoundationModels)
import FoundationModels

/// Apple's on-device model (Apple Intelligence), where the device has it. Free, nothing to download, but it follows
/// Apple's own content rules. Only exists on macOS 26 / iOS 26 and newer; older systems simply have no local brain
/// on a phone (they use the home brain or Claude) and the app shows an "add this" card instead of an error.
@available(macOS 26.0, iOS 26.0, *)
public struct OnDeviceBrain: Brain {
    public let id = "on-device"
    public let kind: BrainKind = .local

    public init() {}

    public static var isAvailable: Bool {
        if case .available = SystemLanguageModel.default.availability { return true }
        return false
    }

    public func probe() async -> Bool { Self.isAvailable }

    public func stream(_ request: BrainRequest) -> AsyncThrowingStream<String, Error> {
        makeStream { continuation in
            guard Self.isAvailable else { throw BrainError.unavailable("Apple Intelligence is not available on this device.") }
            let session = LanguageModelSession(instructions: request.system ?? "")
            let turns = request.messages.filter { $0.role != .system }
            let prompt: String
            if turns.count <= 1 { prompt = turns.first?.content ?? "" }
            else { prompt = turns.map { ($0.role == .user ? "User: " : "Assistant: ") + $0.content }.joined(separator: "\n") + "\nAssistant:" }
            // The stream gives the whole text so far each time; send only the new part.
            var sent = ""
            for try await snapshot in session.streamResponse(to: prompt) {
                let full = snapshot.content
                if full.hasPrefix(sent), full.count > sent.count {
                    continuation.yield(String(full.dropFirst(sent.count)))
                    sent = full
                }
            }
        }
    }
}
#endif
