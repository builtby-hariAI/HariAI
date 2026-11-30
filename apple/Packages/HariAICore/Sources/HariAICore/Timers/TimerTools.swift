// Built by Hari - MIT License
import Foundation

/// Timer tools. `set_timer` follows hari-app-kit spec/tools.json; `cancel_timer` and `list_timers` are the same family.
public enum TimerTools {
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
            let name = t.label == "Timer" ? "" : " for \(t.label)"
            return ToolOutput(text: "Timer set\(name): \(DurationText.spoken(t.seconds)).", target: t.label)
        } catch let e as TimerError { throw ToolError.failed(e.message) }
    }
}

struct CancelTimerTool: HariTool {
    let scheduler: TimerScheduler
    let name = "cancel_timer"
    let summary = "Cancel a timer, or silence one that is ringing. Say which by label or id; not needed if only one exists."
    let argumentsHint = #"{"label": "optional", "id": "optional"}"#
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
    let summary = "List running and ringing timers with time left."
    let argumentsHint = "{}"
    func describe(_ input: [String: JSONValue]) -> String { "list timers" }
    func run(_ input: [String: JSONValue], context: ToolContext) async throws -> ToolOutput {
        let timers = await scheduler.list()
        if timers.isEmpty { return ToolOutput(text: "No timers.", target: "timers") }
        let now = await scheduler.now()
        let lines = timers.map { t -> String in
            if t.state == .ringing { return "\(t.label) (\(t.id)): ringing" }
            let left = SafeInt.clamped(t.endsAt.timeIntervalSince(now), in: 0...TimerScheduler.maxSeconds, rule: .up)
            return "\(t.label) (\(t.id)): \(DurationText.spoken(left)) left"
        }
        return ToolOutput(text: lines.joined(separator: "\n"), target: "timers")
    }
}
