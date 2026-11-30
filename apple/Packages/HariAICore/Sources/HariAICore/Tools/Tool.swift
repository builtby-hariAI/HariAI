// Built by Hari - MIT License
import Foundation

public enum ToolError: Error, Equatable, Sendable {
    case invalid(String)      // bad input from the model
    case denied(String)       // policy said no
    case failed(String)
    case unsupported(String)  // not available on this platform
    var message: String {
        switch self {
        case .invalid(let s), .denied(let s), .failed(let s), .unsupported(let s): return s
        }
    }
}

public enum ToolRisk: Sendable { case safe, risky }

public struct ToolOutput: Sendable, Equatable {
    public var text: String
    /// What the action touched (a path, a note name). Goes in actions.log as `target`.
    public var target: String
    /// For move_to_trash: where the item went in the Trash. The runner turns it into an 8-hex undo id (the log line carries only the id).
    public var trashedAt: String?
    public init(text: String, target: String = "", trashedAt: String? = nil) { self.text = text; self.target = target; self.trashedAt = trashedAt }
}

/// Everything a tool may touch. Built once by the app.
public struct ToolContext: Sendable {
    public var memory: MemoryStore
    public var notes: NotesStore
    public var trasher: Trasher
    public var host: HostActions
    public var stats: StatsProvider
    public var widgets: WidgetStore
    public var allowedShortcuts: @Sendable () -> [String]
    /// Folders the agent may move things out of (nil = Documents, Downloads, Desktop, Pictures, Music, Movies under the home folder).
    public var trashRoots: [String]?

    public init(memory: MemoryStore, notes: NotesStore, trasher: Trasher = FileManagerTrasher(), host: HostActions,
                stats: StatsProvider = BasicStatsProvider(), widgets: WidgetStore = WidgetStore(),
                allowedShortcuts: @escaping @Sendable () -> [String] = { [] }, trashRoots: [String]? = nil) {
        self.memory = memory; self.notes = notes; self.trasher = trasher; self.host = host
        self.stats = stats; self.widgets = widgets; self.allowedShortcuts = allowedShortcuts; self.trashRoots = trashRoots
    }
}

/// A tool the agent can call. Names follow hari-app-kit docs/CONVENTIONS.md.
public protocol HariTool: Sendable {
    var name: String { get }
    var summary: String { get }
    /// One line describing the arguments, e.g. `{"path": "/full/path"}`.
    var argumentsHint: String { get }
    var risk: ToolRisk { get }
    /// What the tool would do, for dry runs and confirmations. Never includes file contents.
    func describe(_ input: [String: JSONValue]) -> String
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput
}

extension HariTool {
    public var risk: ToolRisk { .safe }
    public func describe(_ input: [String: JSONValue]) -> String { "\(name) \(input["path"]?.string ?? input["name"]?.string ?? "")" }
}

/// Asks the person to approve a risky action (on screen, and spoken on the dock).
public protocol ActionConfirmer: Sendable {
    func confirm(_ message: String) async -> Bool
}

/// The safe default: nothing risky runs without a real confirmer.
public struct DenyAllConfirmer: ActionConfirmer {
    public init() {}
    public func confirm(_ message: String) async -> Bool { false }
}

public struct ToolResult: Sendable, Equatable {
    public enum Status: String, Sendable { case ok, error, denied, dryRun }
    public var status: Status
    public var text: String
}

/// Runs tools: validates the name, honours dry-run, asks before risky actions, and logs every action.
public final class ToolRunner: @unchecked Sendable {
    private let tools: [String: HariTool]
    private let context: ToolContext
    private let log: ActionLog
    private let confirmer: ActionConfirmer
    private let dryRun: @Sendable () -> Bool

    public init(tools: [HariTool], context: ToolContext, log: ActionLog, confirmer: ActionConfirmer = DenyAllConfirmer(),
                dryRun: @escaping @Sendable () -> Bool = { false }) {
        var map: [String: HariTool] = [:]
        for t in tools { map[t.name] = t }
        self.tools = map; self.context = context; self.log = log; self.confirmer = confirmer; self.dryRun = dryRun
    }

    public var toolNames: [String] { tools.keys.sorted() }

    /// Text for the system prompt that tells a model how to call tools.
    public func promptSection() -> String {
        let list = tools.values.sorted { $0.name < $1.name }.map { "- \($0.name) \($0.argumentsHint): \($0.summary)" }.joined(separator: "\n")
        return """
        You can use tools. To use one, reply with ONLY a line like:
        <tool_call>{"name":"add_note","input":{"text":"buy milk"}}</tool_call>
        Then wait for the result. Use at most one tool per turn. Tools:
        \(list)
        """
    }

    public func execute(name: String, input: [String: JSONValue], brain: BrainKind) async -> ToolResult {
        let brainName = brain.logName
        guard let tool = tools[name] else {
            log.append(ActionRecord(action: name, target: "", brain: brainName, result: "error"))
            return ToolResult(status: .error, text: "Unknown tool \(name).")
        }
        let isDry = dryRun()
        let description = tool.describe(input)
        if isDry {
            log.append(ActionRecord(action: name, target: description, brain: brainName, dryRun: true, result: "ok"))
            return ToolResult(status: .dryRun, text: "Dry run: would \(description).")
        }
        if tool.risk == .risky {
            let approved = await confirmer.confirm("Allow: \(description)?")
            if !approved {
                log.append(ActionRecord(action: name, target: description, brain: brainName, result: "denied"))
                return ToolResult(status: .denied, text: "Not allowed. The owner said no.")
            }
        }
        do {
            let out = try await tool.run(input, context: context)
            var undo: UndoRef?
            if let trashed = out.trashedAt {
                let id = ActionLog.newUndoID()
                log.saveUndo(id: id, trashed: trashed, original: out.target)
                undo = UndoRef(id: id)
            }
            log.append(ActionRecord(action: name, target: out.target, brain: brainName, result: "ok", undo: undo))
            return ToolResult(status: .ok, text: out.text)
        } catch let e as ToolError {
            let denied: Bool = { if case .denied = e { return true } else { return false } }()
            log.append(ActionRecord(action: name, target: description, brain: brainName, result: denied ? "denied" : "error"))
            return ToolResult(status: denied ? .denied : .error, text: e.message)
        } catch {
            log.append(ActionRecord(action: name, target: description, brain: brainName, result: "error"))
            return ToolResult(status: .error, text: "The action failed.")
        }
    }

    /// Put the last trashed item back. Logged as its own action so it is never undone twice.
    public func undoLast() -> ToolResult {
        guard let rec = log.lastUndoable(), let id = rec.undo?.id else { return ToolResult(status: .error, text: "Nothing to undo.") }
        return undo(actionID: id, brain: rec.brain)
    }

    /// `undo_action {action_id}`: restore the item that the line with `undo.id == actionID` moved to the Trash, then append an
    /// `undo_action` line whose target is that id (the original line is never edited).
    public func undo(actionID id: String, brain: String = "local") -> ToolResult {
        guard !log.undoneIDs().contains(id), let entry = log.undoTarget(id: id) else {
            return ToolResult(status: .error, text: "Nothing to undo.")
        }
        do {
            try context.trasher.restore(from: URL(fileURLWithPath: entry.trashed), to: URL(fileURLWithPath: entry.original))
            log.append(ActionRecord(action: ActionLog.undoAction, target: id, brain: brain, result: "ok",
                                    undoInfo: UndoInfo(restoredTo: entry.original)))
            return ToolResult(status: .ok, text: "Restored \(URL(fileURLWithPath: entry.original).lastPathComponent).")
        } catch {
            log.append(ActionRecord(action: ActionLog.undoAction, target: id, brain: brain, result: "error"))
            return ToolResult(status: .error, text: (error as? ToolError)?.message ?? "Could not restore it. It may have left the Trash.")
        }
    }
}

// MARK: input helpers

extension Dictionary where Key == String, Value == JSONValue {
    func requiredString(_ key: String, max: Int = 4000) throws -> String {
        guard let s = self[key]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
            throw ToolError.invalid("Missing \(key).")
        }
        guard s.count <= max else { throw ToolError.invalid("\(key) is too long.") }
        return s
    }
    func optionalString(_ key: String) -> String? {
        guard let s = self[key]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        return s
    }
}

/// Reads `<tool_call>{...}</tool_call>` out of a model reply.
public enum ToolCallParser {
    public struct Call: Equatable, Sendable {
        public var name: String
        public var input: [String: JSONValue]
    }

    public static func parse(_ reply: String) -> Call? {
        guard let start = reply.range(of: "<tool_call>"), let end = reply.range(of: "</tool_call>", range: start.upperBound..<reply.endIndex) else { return nil }
        let body = String(reply[start.upperBound..<end.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let obj = try? JSONValue.parse(Data(body.utf8)), let name = obj["name"]?.string else { return nil }
        return Call(name: name, input: obj["input"]?.object ?? [:])
    }

    /// The reply with any tool call removed, for showing to the person.
    public static func visibleText(_ reply: String) -> String {
        guard let start = reply.range(of: "<tool_call>") else { return reply }
        if let end = reply.range(of: "</tool_call>", range: start.upperBound..<reply.endIndex) {
            return (reply[reply.startIndex..<start.lowerBound] + reply[end.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return String(reply[reply.startIndex..<start.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
