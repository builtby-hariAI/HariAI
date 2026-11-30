// Built by Hari - MIT License
import Foundation

/// The tools every Built by Hari assistant shares (names from CONVENTIONS.md).
/// `game_mode` is PC Manager's, so it does not exist here. There is no shell tool and no permanent delete.
public enum BuiltinTools {
    /// Timers and reminders are added when the app supplies them (set_timer, cancel_timer, list_timers,
    /// add_reminder, list_reminders, complete_reminder). `set_timer` and `add_reminder` are the spec names.
    public static func all(timers: TimerScheduler? = nil, reminders: ReminderStore? = nil) -> [HariTool] {
        var tools = core()
        if let timers { tools += TimerTools.all(scheduler: timers) }
        if let reminders { tools += ReminderTools.all(store: reminders) }
        return tools
    }

    static func core() -> [HariTool] {
        [SystemStatsTool(), AddNoteTool(), ReadNotesTool(), RememberTool(), OpenAppTool(), OpenFileTool(),
         FindFilesTool(), MoveToTrashTool(), FrontmostAppTool(), RunShortcutTool(),
         ShowWidgetTool(), UpdateWidgetTool(), RemoveWidgetTool(), ListWidgetsTool()]
    }
}

struct SystemStatsTool: HariTool {
    let name = "system_stats"
    let summary = "CPU cores, memory, disk, battery and thermal state of this device."
    let argumentsHint = "{}"
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let snap = await context.stats.snapshot()
        let text = String(decoding: (try? snap.serialized()) ?? Data(), as: UTF8.self)
        return ToolOutput(text: text, target: "this device")
    }
}

struct AddNoteTool: HariTool {
    let name = "add_note"
    let summary = "Save a note. Optional title groups notes into one file."
    let argumentsHint = #"{"text": "...", "title": "optional"}"#
    func describe(_ input: [String: JSONValue]) -> String { "add a note" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let text = try input.requiredString("text", max: 20000)
        let rel = try context.notes.add(text: text, title: input.optionalString("title"))
        return ToolOutput(text: "Saved to \(rel).", target: rel)
    }
}

struct ReadNotesTool: HariTool {
    let name = "read_notes"
    let summary = "List notes, search them with a query, or read one by path."
    let argumentsHint = #"{"query": "optional", "path": "optional"}"#
    func describe(_ input: [String: JSONValue]) -> String { "read notes" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        if let path = input.optionalString("path") {
            guard let body = context.notes.read(path) else { throw ToolError.invalid("No such note.") }
            return ToolOutput(text: String(body.prefix(4000)), target: path)
        }
        if let q = input.optionalString("query") {
            let hits = context.notes.search(q)
            let text = hits.isEmpty ? "No notes match." : hits.map { "\($0.path): \($0.line)" }.joined(separator: "\n")
            return ToolOutput(text: text, target: "search")
        }
        let all = context.notes.list().prefix(30).map { $0.path }
        return ToolOutput(text: all.isEmpty ? "No notes yet." : all.joined(separator: "\n"), target: "list")
    }
}

struct RememberTool: HariTool {
    let name = "remember"
    let summary = "Remember a short fact about the owner in memory.md. Never passwords, keys or card numbers."
    let argumentsHint = #"{"fact": "one short line", "source": "optional: owner|claude|local"}"#
    func describe(_ input: [String: JSONValue]) -> String { "remember a fact" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let fact = try input.requiredString("fact", max: MemoryFormat.maxFact)
        let source = input.optionalString("source").flatMap(MemorySource.init(rawValue:)) ?? .local
        do { try context.memory.remember(fact, source: source) }
        catch let MemoryError.invalid(why) { throw ToolError.invalid(why) }
        return ToolOutput(text: "Remembered.", target: "memory.md")
    }
}

struct OpenAppTool: HariTool {
    let name = "open_app"
    let summary = "Open an app by name."
    let argumentsHint = #"{"name": "Safari"}"#
    func describe(_ input: [String: JSONValue]) -> String { "open the app \(input["name"]?.string ?? "")" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let n = try input.requiredString("name", max: 80)
        try await context.host.openApp(named: n)
        return ToolOutput(text: "Opened \(n).", target: n)
    }
}

struct OpenFileTool: HariTool {
    let name = "open_file"
    let summary = "Open a file with its default app."
    let argumentsHint = #"{"path": "/full/path"}"#
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let p = try input.requiredString("path", max: 1000)
        try await context.host.openFile(path: p)
        return ToolOutput(text: "Opened it.", target: p)
    }
}

struct FindFilesTool: HariTool {
    let name = "find_files"
    let summary = "Search for files by name (read-only)."
    let argumentsHint = #"{"query": "report"}"#
    func describe(_ input: [String: JSONValue]) -> String { "search for files named \(input["query"]?.string ?? "")" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let q = try input.requiredString("query", max: 200)
        let found = try await context.host.findFiles(matching: q, limit: 10)
        return ToolOutput(text: found.isEmpty ? "Nothing found." : found.joined(separator: "\n"), target: q)
    }
}

/// Risky: asks first. Goes to the Trash, never a permanent delete; Undo reads the log.
struct MoveToTrashTool: HariTool {
    let name = "move_to_trash"
    let summary = "Move a file or folder to the Trash. Can be undone."
    let argumentsHint = #"{"path": "/full/path"}"#
    var risk: ToolRisk { .risky }
    /// The confirmation shows the path that will really be moved (symlinks and ".." resolved), not the model's spelling.
    func describe(_ input: [String: JSONValue]) -> String {
        let raw = input["path"]?.string ?? "an item"
        let shown = (try? PathPolicy.checkTrashable(raw))?.path ?? raw
        return "move \(shown) to the Trash"
    }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let p = try input.requiredString("path", max: 1000)
        let url = try PathPolicy.checkTrashable(p, roots: context.trashRoots)
        let dest = try context.trasher.trash(url)
        return ToolOutput(text: "Moved \(url.lastPathComponent) to the Trash.", target: url.path, trashedAt: dest.path)
    }
}

struct FrontmostAppTool: HariTool {
    let name = "frontmost_app"
    let summary = "Which app is in front."
    let argumentsHint = "{}"
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let n = await context.host.frontmostApp()
        return ToolOutput(text: n ?? "unknown", target: "frontmost")
    }
}

/// Only runs shortcuts the owner listed in Settings.
struct RunShortcutTool: HariTool {
    let name = "run_shortcut"
    let summary = "Run one of the owner's allowed Shortcuts."
    let argumentsHint = #"{"name": "Shortcut name"}"#
    var risk: ToolRisk { .risky }
    func describe(_ input: [String: JSONValue]) -> String { "run the shortcut \(input["name"]?.string ?? "")" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let n = try input.requiredString("name", max: 120)
        guard context.allowedShortcuts().contains(where: { $0.caseInsensitiveCompare(n) == .orderedSame }) else {
            throw ToolError.denied("That shortcut is not on the allowed list in Settings.")
        }
        let out = try await context.host.runShortcut(named: n)
        return ToolOutput(text: out.isEmpty ? "Done." : out, target: n)
    }
}

struct ShowWidgetTool: HariTool {
    let name = "show_widget"
    let summary = "Show a small card on screen."
    let argumentsHint = #"{"title": "Timer", "text": "10:00", "id": "optional"}"#
    func describe(_ input: [String: JSONValue]) -> String { "show a widget" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let title = try input.requiredString("title", max: 80)
        let id = context.widgets.show(id: input.optionalString("id"), title: title, text: input.optionalString("text") ?? "")
        return ToolOutput(text: "Widget \(id) shown.", target: id)
    }
}

struct UpdateWidgetTool: HariTool {
    let name = "update_widget"
    let summary = "Change the text of a card."
    let argumentsHint = #"{"id": "...", "text": "..."}"#
    func describe(_ input: [String: JSONValue]) -> String { "update a widget" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let id = try input.requiredString("id", max: 40)
        guard context.widgets.update(id: id, text: input.optionalString("text") ?? "") else { throw ToolError.invalid("No such widget.") }
        return ToolOutput(text: "Updated.", target: id)
    }
}

struct RemoveWidgetTool: HariTool {
    let name = "remove_widget"
    let summary = "Remove a card."
    let argumentsHint = #"{"id": "..."}"#
    func describe(_ input: [String: JSONValue]) -> String { "remove a widget" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let id = try input.requiredString("id", max: 40)
        guard context.widgets.remove(id: id) else { throw ToolError.invalid("No such widget.") }
        return ToolOutput(text: "Removed.", target: id)
    }
}

struct ListWidgetsTool: HariTool {
    let name = "list_widgets"
    let summary = "List the cards on screen."
    let argumentsHint = "{}"
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let l = context.widgets.list()
        return ToolOutput(text: l.isEmpty ? "No widgets." : l.map { "\($0.id): \($0.title)" }.joined(separator: "\n"), target: "list")
    }
}
