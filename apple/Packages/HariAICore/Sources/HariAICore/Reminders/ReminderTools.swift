// Built by Hari - MIT License
import Foundation

/// add_reminder follows hari-app-kit spec/tools.json. list_reminders and complete_reminder are the same family.
public enum ReminderTools {
    public static func all(store: ReminderStore) -> [HariTool] {
        [AddReminderTool(store: store), ListRemindersTool(store: store), CompleteReminderTool(store: store)]
    }

    static func toolError(_ e: Error) -> ToolError {
        if let r = e as? ReminderError {
            switch r {
            case .accessDenied, .unavailable: return .unsupported(r.message)
            default: return .invalid(r.message)
            }
        }
        return .failed("Reminders failed.")
    }
}

struct AddReminderTool: HariTool {
    let store: ReminderStore
    let name = "add_reminder"
    let summary = "Add a reminder or list item (for example milk to the shopping list). Optional due date."
    let argumentsHint = #"{"text": "buy milk", "list": "optional list name", "due": "optional 2026-12-01 or 2026-12-01T09:30"}"#
    func describe(_ input: [String: JSONValue]) -> String { "add a reminder" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        do {
            let draft = try ReminderDraft.validated(text: input["text"]?.string, list: input["list"]?.string, due: input["due"]?.string)
            let item = try await store.add(draft)
            var text = "Added \(item.text)"
            if draft.list != nil { text += " to \(item.list)" }
            if let due = draft.due { text += ", due \(due.text)" }
            return ToolOutput(text: text + ".", target: item.list)
        } catch { throw ReminderTools.toolError(error) }
    }
}

struct ListRemindersTool: HariTool {
    let store: ReminderStore
    let name = "list_reminders"
    let summary = "List open reminders, optionally from one list."
    let argumentsHint = #"{"list": "optional", "include_completed": false}"#
    func describe(_ input: [String: JSONValue]) -> String { "list reminders" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        do {
            let items = try await store.list(inList: input.optionalString("list"),
                                             includeCompleted: input["include_completed"]?.bool ?? false, limit: 25)
            if items.isEmpty { return ToolOutput(text: "No open reminders.", target: "reminders") }
            let lines = items.map { i -> String in
                var l = "\(i.text) [\(i.list)]"
                if let d = i.due { l += " due \(d.text)" }
                if i.completed { l += " (done)" }
                return l
            }
            return ToolOutput(text: lines.joined(separator: "\n"), target: "reminders")
        } catch { throw ReminderTools.toolError(error) }
    }
}

struct CompleteReminderTool: HariTool {
    let store: ReminderStore
    let name = "complete_reminder"
    let summary = "Tick off a reminder by its text (or id)."
    let argumentsHint = #"{"text": "buy milk"}"#
    func describe(_ input: [String: JSONValue]) -> String { "complete a reminder" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        do {
            if let id = input.optionalString("id") {
                let item = try await store.complete(id: id)
                return ToolOutput(text: "Done: \(item.text).", target: item.list)
            }
            let q = try input.requiredString("text", max: ReminderDraft.maxText)
            let open = try await store.list(inList: input.optionalString("list"), includeCompleted: false, limit: 200)
            let item = try ReminderMatcher.find(q, in: open)
            let done = try await store.complete(id: item.id)
            return ToolOutput(text: "Done: \(done.text).", target: done.list)
        } catch { throw ReminderTools.toolError(error) }
    }
}
