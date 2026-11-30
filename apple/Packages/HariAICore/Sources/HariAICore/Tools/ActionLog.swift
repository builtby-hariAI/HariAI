// Built by Hari - MIT License
import Foundation

/// `undo` on an action line: how to reverse it (spec: memory-and-actions.md). `id` is 8 hex characters and is what `undo_action` takes.
public struct UndoRef: Codable, Equatable, Sendable {
    public static let restoreFromTrash = "restore_from_trash"
    public var kind: String
    public var id: String
    public init(kind: String = UndoRef.restoreFromTrash, id: String) { self.kind = kind; self.id = id }
}

/// `undo_info` on an ok `undo_action` line: where the item went back to. A path, never contents.
public struct UndoInfo: Codable, Equatable, Sendable {
    public var restoredTo: String
    enum CodingKeys: String, CodingKey { case restoredTo = "restored_to" }
    public init(restoredTo: String) { self.restoredTo = String(restoredTo.prefix(500)) }
}

/// One line of actions.log, exactly the spec fields: time, action, target, brain, dry_run, result, and optionally `undo`
/// (on the original line) or `undo_info` (only on an ok `undo_action` line). Never holds file contents, prompts or transcripts.
public struct ActionRecord: Codable, Equatable, Sendable {
    public var time: String
    public var action: String
    public var target: String
    public var brain: String        // "cloud" | "local"
    public var dryRun: Bool
    public var result: String       // "ok" | "error" | "denied"
    public var undo: UndoRef?
    public var undoInfo: UndoInfo?

    enum CodingKeys: String, CodingKey {
        case time, action, target, brain
        case dryRun = "dry_run"
        case result, undo
        case undoInfo = "undo_info"
    }

    public init(time: String = TimeStamp.now(), action: String, target: String, brain: String,
                dryRun: Bool = false, result: String, undo: UndoRef? = nil, undoInfo: UndoInfo? = nil) {
        self.time = time; self.action = action; self.target = target; self.brain = brain
        self.dryRun = dryRun; self.result = result; self.undo = undo; self.undoInfo = undoInfo
    }
}

/// Append-only JSON Lines log. Undo reads it. Rotates at 5 MB (actions.log.1 to .3).
/// Where a trashed item actually is lives in a separate local file, actions.undo.json, keyed by the 8-hex undo id
/// (the log stays spec-clean and the file is never synced).
public final class ActionLog: @unchecked Sendable {
    public static let trashAction = "move_to_trash"
    public static let undoAction = "undo_action"
    public static let rotateBytes = 5 * 1024 * 1024
    static let keepRotated = 3
    static let maxJournal = 200

    public let url: URL
    private let lock = NSLock()
    private var journalURL: URL { url.deletingLastPathComponent().appendingPathComponent("actions.undo.json") }

    public init(url: URL) { self.url = url }

    public static func newUndoID() -> String {
        (0..<8).map { _ in String("0123456789abcdef".randomElement()!) }.joined()
    }

    public func append(_ record: ActionRecord) {
        lock.lock(); defer { lock.unlock() }
        let enc = JSONEncoder()
        enc.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        guard var line = try? enc.encode(record) else { return }
        line.append(10)
        let fm = FileManager.default
        try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        rotateIfNeeded()
        if !fm.fileExists(atPath: url.path) { fm.createFile(atPath: url.path, contents: nil) }
        if let handle = try? FileHandle(forWritingTo: url) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: line)
        }
    }

    /// Rename to actions.log.1 (shifting .1 to .2 and .2 to .3); the oldest rotated file falls off. Called with the lock held.
    private func rotateIfNeeded(limit: Int = ActionLog.rotateBytes) {
        let fm = FileManager.default
        guard let size = (try? fm.attributesOfItem(atPath: url.path))?[.size] as? Int, size >= limit else { return }
        func rotated(_ n: Int) -> URL { URL(fileURLWithPath: url.path + ".\(n)") }
        try? fm.removeItem(at: rotated(Self.keepRotated))   // a rotated log older than three generations
        for n in stride(from: Self.keepRotated - 1, through: 1, by: -1) where fm.fileExists(atPath: rotated(n).path) {
            try? fm.moveItem(at: rotated(n), to: rotated(n + 1))
        }
        try? fm.moveItem(at: url, to: rotated(1))
    }

    /// Test hook: rotate with a small limit.
    func rotateNowForTests(limit: Int) { lock.lock(); defer { lock.unlock() }; rotateIfNeeded(limit: limit) }

    public func records() -> [ActionRecord] {
        lock.lock(); defer { lock.unlock() }
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
        let dec = JSONDecoder()
        return text.split(separator: "\n").compactMap { try? dec.decode(ActionRecord.self, from: Data($0.utf8)) }
    }

    /// Ids already undone: the target of an ok `undo_action` line.
    public func undoneIDs() -> Set<String> {
        Set(records().filter { $0.action == Self.undoAction && $0.result == "ok" }.map(\.target))
    }

    /// The most recent successful trash that has not been undone yet.
    public func lastUndoable() -> ActionRecord? {
        let undone = undoneIDs()
        for r in records().reversed() where r.action == Self.trashAction && r.result == "ok" && !r.dryRun {
            if let u = r.undo, u.kind == UndoRef.restoreFromTrash, !undone.contains(u.id) { return r }
        }
        return nil
    }

    // MARK: where trashed items went (local only)

    struct JournalEntry: Codable, Equatable { var trashed: String; var original: String; var at: Double = Date().timeIntervalSince1970 }

    func saveUndo(id: String, trashed: String, original: String) {
        lock.lock(); defer { lock.unlock() }
        var all = loadJournal()
        all[id] = JournalEntry(trashed: trashed, original: original)
        if all.count > Self.maxJournal { for k in all.sorted(by: { $0.value.at < $1.value.at }).prefix(all.count - Self.maxJournal).map(\.key) { all[k] = nil } }
        if let d = try? JSONEncoder().encode(all) { try? d.write(to: journalURL, options: .atomic) }
    }

    func undoTarget(id: String) -> JournalEntry? {
        lock.lock(); defer { lock.unlock() }
        return loadJournal()[id]
    }

    private func loadJournal() -> [String: JournalEntry] {
        guard let d = try? Data(contentsOf: journalURL) else { return [:] }
        return (try? JSONDecoder().decode([String: JournalEntry].self, from: d)) ?? [:]
    }
}
