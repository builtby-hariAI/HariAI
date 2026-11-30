// Built by Hari - MIT License
import Foundation

/// Timer tools. `set_timer` follows hari-app-kit spec/tools.json; `cancel_timer` and `list_timers` are the same family.
public enum TimerTools {
    public static let undoKind = "cancel_timer"

    /// For `ToolRunner(undoHandlers:)`: undoing `set_timer` cancels the timer.
    public static func undoHandlers(scheduler: TimerScheduler) -> [String: @Sendable (String) async -> Bool] {
        [undoKind: { id in (try? await scheduler.cancel(id: id)) != nil }]
    }

    public static func all(scheduler: TimerScheduler) -> [HariTool] {
        [SetTimerTool(scheduler: scheduler), CancelTimerTool(scheduler: scheduler), ListTimersTool(scheduler: scheduler)]
    }
}

struct SetTimerTool: HariTool {
    let scheduler: TimerScheduler
    let name = "set_timer"
    let summary = "Start a timer that rings until dismissed."
    let argumentsHint = #"{"seconds": 600, "label": "optional"}"#
    func describe(_ input: [String: JSONValue]) -> String {
        let n = SafeInt.exact(input["seconds"]?.number ?? 0, in: 0...TimerScheduler.maxSeconds)
        return n.map { "start a timer for \(DurationText.spoken($0))" } ?? "start a timer"
    }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        guard let n = input["seconds"]?.number, n == n.rounded(), n >= 1, n <= Double(TimerScheduler.maxSeconds) else {
            throw ToolError.invalid("seconds must be a whole number from 1 to 86400.")
        }
        let label = input.optionalString("label")
        if let l = label, l.count > 100 { throw ToolError.invalid("label is too long.") }
        do {
            let t = try await scheduler.start(seconds: Int(n), label: label)
            // spec/tools.json: returns {id} (8 hex), the undo handle and what cancel_timer takes.
            let text = (try? JSONValue.object(["id": .string(t.id)]).serialized()).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
            return ToolOutput(text: text, target: t.label, undo: UndoRef(kind: TimerTools.undoKind, id: t.id))
        } catch let e as TimerError { throw ToolError.failed(e.message) }
    }
}

struct CancelTimerTool: HariTool {
    let scheduler: TimerScheduler
    let name = "cancel_timer"
    let summary = "Cancel a timer, or silence one that is ringing. Say which by label or id; not needed if only one exists."
    let argumentsHint = #"{"id": "8 hex from set_timer or list_timers"}"#
    func describe(_ input: [String: JSONValue]) -> String { "cancel a timer" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        do {
            let t = try await scheduler.cancel(id: input.optionalString("id"), label: input.optionalString("label"))
            return ToolOutput(text: t.state == .ringing ? "Stopped \(t.label)." : "Cancelled \(t.label).", target: t.label)
        } catch let e as TimerError { throw ToolError.invalid(e.message) }
    }
}

struct ListTimersTool: HariTool {
    let scheduler: TimerScheduler
    let name = "list_timers"
    let summary = "List running timers: id, label and seconds_left."
    let argumentsHint = "{}"
    func describe(_ input: [String: JSONValue]) -> String { "list timers" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        // spec/tools.json: {timers:[{id, label, seconds_left}]}, running timers only.
        let running = await scheduler.list().filter { $0.state == .running }
        let now = await scheduler.now()
        let items: [JSONValue] = running.map { t in
            .object(["id": .string(t.id), "label": .string(t.label),
                     "seconds_left": .number(Double(SafeInt.clamped(t.endsAt.timeIntervalSince(now), in: 0...TimerScheduler.maxSeconds, rule: .up)))])
        }
        let text = (try? JSONValue.object(["timers": .array(items)]).serialized()).map { String(decoding: $0, as: UTF8.self) } ?? "{\"timers\":[]}"
        return ToolOutput(text: text, target: "timers")
    }
}
