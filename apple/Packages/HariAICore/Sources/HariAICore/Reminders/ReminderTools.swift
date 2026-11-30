// Built by Hari - MIT License
import Foundation

/// add_reminder follows hari-app-kit spec/tools.json. list_reminders and complete_reminder are the same family.
public enum ReminderTools {
    public static func all(store: ReminderStore) -> [HariTool] {
        [AddReminderTool(store: store), ListRemindersTool(store: store), CompleteReminderTool(store: store)]
    }

    /// The 8-hex handle of spec/tools.json for a store id (EventKit ids are long UUID strings). Stable: the same store id
    /// always gives the same handle, so it survives a restart. Ids that already are 8 hex characters are used as they are.
    public static func handle(for storeID: String) -> String {
        if storeID.utf8.count == 8, storeID.utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }) { return storeID }
        return String(SyncCrypto.hex(SyncCrypto.sha256(Data(storeID.utf8))).prefix(8))
    }

    public static let undoKind = "cancel_reminder"

    /// For `ToolRunner(undoHandlers:)`: undoing `add_reminder` removes it again.
    public static func undoHandlers(store: ReminderStore) -> [String: @Sendable (String) async -> Bool] {
        [undoKind: { short in
            guard let all = try? await store.list(inList: nil, includeCompleted: true, limit: 500),
                  let real = all.first(where: { Self.handle(for: $0.id) == short })?.id else { return false }
            return (try? await store.remove(id: real)) != nil
        }]
    }

    static func json(_ o: JSONValue) -> String { (try? o.serialized()).map { String(decoding: $0, as: UTF8.self) } ?? "{}" }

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
            _ = text
            // spec/tools.json: returns {id} (8 hex), the undo handle and what complete_reminder takes.
            return ToolOutput(text: ReminderTools.json(.object(["id": .string(ReminderTools.handle(for: item.id))])), target: item.list,
                              undo: UndoRef(kind: ReminderTools.undoKind, id: ReminderTools.handle(for: item.id)))
        } catch { throw ReminderTools.toolError(error) }
    }
}

struct ListRemindersTool: HariTool {
    let store: ReminderStore
    let name = "list_reminders"
    let summary = "List open reminders, optionally from one list."
    let argumentsHint = #"{"list": "optional", "include_done": false}"#
    func describe(_ input: [String: JSONValue]) -> String { "list reminders" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        do {
            // spec/tools.json names it include_done; the older include_completed is still accepted.
            let includeDone = input["include_done"]?.bool ?? input["include_completed"]?.bool ?? false
            let items = try await store.list(inList: input.optionalString("list"), includeCompleted: includeDone, limit: 25)
            let rows: [JSONValue] = items.map { i in
                .object(["id": .string(ReminderTools.handle(for: i.id)), "text": .string(i.text), "list": .string(i.list),
                         "due": i.due.map { .string($0.text) } ?? .null, "done": .bool(i.completed)])
            }
            return ToolOutput(text: ReminderTools.json(.object(["reminders": .array(rows)])), target: "reminders")
        } catch { throw ReminderTools.toolError(error) }
    }
}

struct CompleteReminderTool: HariTool {
    let store: ReminderStore
    let name = "complete_reminder"
    let summary = "Tick off a reminder by its id (from add_reminder or list_reminders). Text is accepted as a fallback."
    let argumentsHint = #"{"id": "8 hex"}"#
    func describe(_ input: [String: JSONValue]) -> String { "complete a reminder" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        do {
            if let id = input.optionalString("id") {
                // The 8-hex handle (or a raw store id). Completing an already done reminder is fine and changes nothing.
                let all = try await store.list(inList: nil, includeCompleted: true, limit: 500)
                let real = all.first(where: { ReminderTools.handle(for: $0.id) == id || $0.id == id })?.id ?? id
                let item = try await store.complete(id: real)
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
