// Built by Hari - MIT License
import Foundation

/// One line of actions.log (CONVENTIONS): time, action, target, brain, dry_run, result.
/// `undo_info` is an optional extra field: where a trashed item went, so Undo can put it back.
/// Never holds file contents, prompts or transcripts.
public struct ActionRecord: Codable, Equatable, Sendable {
    public var time: String
    public var action: String
    public var target: String
    public var brain: String        // "cloud" | "local"
    public var dryRun: Bool
    public var result: String       // "ok" | "error" | "denied"
    public var undoInfo: String?

    enum CodingKeys: String, CodingKey {
        case time, action, target, brain
        case dryRun = "dry_run"
        case result
        case undoInfo = "undo_info"
    }

    public init(time: String = TimeStamp.now(), action: String, target: String, brain: String,
                dryRun: Bool = false, result: String, undoInfo: String? = nil) {
        self.time = time; self.action = action; self.target = target; self.brain = brain
        self.dryRun = dryRun; self.result = result; self.undoInfo = undoInfo
    }
}

/// Append-only JSON Lines log. Undo reads it.
public final class ActionLog: @unchecked Sendable {
    public static let trashAction = "move_to_trash"
    public static let undoAction = "undo_move_to_trash"

    public let url: URL
    private let lock = NSLock()

    public init(url: URL) { self.url = url }

    public func append(_ record: ActionRecord) {
        lock.lock(); defer { lock.unlock() }
        let enc = JSONEncoder()
        enc.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        guard var line = try? enc.encode(record) else { return }
        line.append(10)
        let fm = FileManager.default
        try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !fm.fileExists(atPath: url.path) { fm.createFile(atPath: url.path, contents: nil) }
        if let handle = try? FileHandle(forWritingTo: url) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: line)
        }
    }

    public func records() -> [ActionRecord] {
        lock.lock(); defer { lock.unlock() }
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
        let dec = JSONDecoder()
        return text.split(separator: "\n").compactMap { try? dec.decode(ActionRecord.self, from: Data($0.utf8)) }
    }

    /// The most recent successful trash that has not been undone yet.
    public func lastUndoable() -> ActionRecord? {
        var undone: [String: Int] = [:]
        for r in records().reversed() {
            if r.action == Self.undoAction && r.result == "ok" { undone[r.target, default: 0] += 1; continue }
            if r.action == Self.trashAction && r.result == "ok" && !r.dryRun && r.undoInfo != nil {
                if let n = undone[r.target], n > 0 { undone[r.target] = n - 1; continue }
                return r
            }
        }
        return nil
    }
}
