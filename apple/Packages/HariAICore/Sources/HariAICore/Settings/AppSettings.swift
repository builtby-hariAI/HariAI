// Built by Hari - MIT License
import Foundation
#if canImport(Combine)
import Combine
#endif

public enum Personality: String, Codable, CaseIterable, Sendable {
    /// Default for friends: friendly with a light roast. Switchable.
    case friendlyRoast
    /// Direct, no filler.
    case noNonsense
}

public struct SyncedSetting: Codable, Equatable, Sendable {
    public var value: JSONValue
    public var updatedAt: Double   // ms since 1970
    public init(value: JSONValue, updatedAt: Double) { self.value = value; self.updatedAt = updatedAt }
}

/// Everything the user can change. Nothing personal is compiled in: the name, persona and keys come from here
/// and from the Keychain.
public struct SettingsValues: Codable, Equatable, Sendable {
    public static let defaultAssistantName = "HariAI"

    public var assistantName: String = SettingsValues.defaultAssistantName
    public var personality: Personality = .friendlyRoast
    /// Optional extra persona text the owner wrote (a private personality profile lives here or in a file, never in git).
    public var personaNotes: String = ""
    public var routeMode: RouteMode = .auto
    public var ollamaURL: String = "http://127.0.0.1:11434"
    public var ollamaModel: String = "qwen3.5:9b"
    public var useClaudeCLI: Bool = true          // macOS: the logged-in `claude` on the user's own subscription
    public var useLocalModel: Bool = false        // Ollama and friends: off unless the owner turns it on; never the default
    public var useClaudeAPI: Bool = false         // the user's own key (iOS and friends)
    public var dryRun: Bool = false
    public var allowedShortcuts: [String] = []    // run_shortcut only runs these
    public var devicesEnabled: Bool = false       // off by default; the only thing that opens a listener
    public var demoMode: Bool = false             // fake data for filming; never reads or writes real data (see DemoBrain)
    public var lanMode: Bool = false              // off by default; friends without Tailscale
    public var hubDeviceNames: [String] = []      // device names that are always a hub (set by the owner, not compiled in)
    public var synced: [String: SyncedSetting] = [:]

    public init() {}

    /// Tolerant decoding: a settings file from an older version simply lacks the newer keys.
    public init(from decoder: Decoder) throws {
        self.init()
        let c = try decoder.container(keyedBy: CodingKeys.self)
        assistantName = try c.decodeIfPresent(String.self, forKey: .assistantName) ?? assistantName
        personality = try c.decodeIfPresent(Personality.self, forKey: .personality) ?? personality
        personaNotes = try c.decodeIfPresent(String.self, forKey: .personaNotes) ?? personaNotes
        routeMode = try c.decodeIfPresent(RouteMode.self, forKey: .routeMode) ?? routeMode
        ollamaURL = try c.decodeIfPresent(String.self, forKey: .ollamaURL) ?? ollamaURL
        ollamaModel = try c.decodeIfPresent(String.self, forKey: .ollamaModel) ?? ollamaModel
        useClaudeCLI = try c.decodeIfPresent(Bool.self, forKey: .useClaudeCLI) ?? useClaudeCLI
        useLocalModel = try c.decodeIfPresent(Bool.self, forKey: .useLocalModel) ?? useLocalModel
        useClaudeAPI = try c.decodeIfPresent(Bool.self, forKey: .useClaudeAPI) ?? useClaudeAPI
        dryRun = try c.decodeIfPresent(Bool.self, forKey: .dryRun) ?? dryRun
        allowedShortcuts = try c.decodeIfPresent([String].self, forKey: .allowedShortcuts) ?? allowedShortcuts
        devicesEnabled = try c.decodeIfPresent(Bool.self, forKey: .devicesEnabled) ?? devicesEnabled
        lanMode = try c.decodeIfPresent(Bool.self, forKey: .lanMode) ?? lanMode
        demoMode = try c.decodeIfPresent(Bool.self, forKey: .demoMode) ?? demoMode
        hubDeviceNames = try c.decodeIfPresent([String].self, forKey: .hubDeviceNames) ?? hubDeviceNames
        synced = try c.decodeIfPresent([String: SyncedSetting].self, forKey: .synced) ?? synced
    }

    /// Trim, cap the length, and fall back to the default if empty.
    public static func cleanName(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        let capped = String(t.prefix(24))
        return capped.isEmpty ? defaultAssistantName : capped
    }
}

#if canImport(Combine)
typealias ObservableObjectIfAvailable = ObservableObject
#else
protocol ObservableObjectIfAvailable: AnyObject {}
#endif

/// Settings on disk as settings.json (no secrets in it).
public final class SettingsStore: ObservableObjectIfAvailable, @unchecked Sendable {
    #if canImport(Combine)
    @Published public private(set) var values: SettingsValues
    #else
    public private(set) var values: SettingsValues
    #endif
    private let url: URL?

    /// `url` nil keeps settings in memory only (tests, previews).
    public init(url: URL?) {
        self.url = url
        if let url, let data = try? Data(contentsOf: url), let v = try? JSONDecoder().decode(SettingsValues.self, from: data) {
            values = v
        } else {
            values = SettingsValues()
        }
    }

    public var assistantName: String { values.assistantName }

    public func update(_ change: (inout SettingsValues) -> Void) {
        var v = values
        change(&v)
        v.assistantName = SettingsValues.cleanName(v.assistantName)
        guard v != values else { return }
        values = v
        save()
    }

    public func setAssistantName(_ name: String) { update { $0.assistantName = name } }

    /// Set a key that syncs between devices (per-key last writer wins).
    public func setSynced(_ key: String, _ value: JSONValue, at ms: Double = Date().timeIntervalSince1970 * 1000) {
        update { $0.synced[key] = SyncedSetting(value: value, updatedAt: ms) }
    }

    private func save() {
        guard let url else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? enc.encode(values) { try? data.write(to: url, options: .atomic) }
    }
}

/// Builds the system prompt. Short on purpose (about 600 tokens before history) and the same for every brain.
public enum PromptBuilder {
    public static func system(settings: SettingsValues, memory: String, tools: String = "") -> String {
        let name = settings.assistantName
        var parts: [String] = []
        switch settings.personality {
        case .friendlyRoast:
            parts.append("You are \(name), a helpful assistant. Be friendly and brief, with a light, good-natured roast now and then. Never be mean.")
        case .noNonsense:
            parts.append("You are \(name), a helpful assistant. Be direct and brief. No filler, no flattery.")
        }
        parts.append("Answer in plain text without markdown headings. Say so when you are unsure. Never invent facts, links or file paths.")
        if !settings.personaNotes.isEmpty { parts.append(settings.personaNotes) }
        if !memory.isEmpty { parts.append("What you know about the owner:\n\(memory)") }
        if !tools.isEmpty { parts.append(tools) }
        return parts.joined(separator: "\n\n")
    }
}
