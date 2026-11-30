// Built by Hari - MIT License
import Foundation

/// Rules for note paths, the same as the Node side: relative, forward slashes, .md or .txt, no dot-folders.
public enum NoteRules {
    public static let maxBytes = 2 * 1024 * 1024
    public static let maxNotes = 5000
    private static let extensions: Set<String> = ["md", "txt"]

    /// Returns the normalised relative path, or nil if it is unsafe or not a note.
    public static func safeRelPath(_ rel: String) -> String? {
        if rel.isEmpty || rel.count > 300 || rel.contains("\0") || rel.contains("\\") || rel.hasPrefix("/") { return nil }
        let chars = Array(rel)
        if chars.count >= 2, chars[0].isLetter, chars[1] == ":" { return nil }
        let parts = rel.components(separatedBy: "/")
        if parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." || $0.hasPrefix(".") }) { return nil }
        let ext = (rel as NSString).pathExtension.lowercased()
        guard extensions.contains(ext) else { return nil }
        return parts.joined(separator: "/")
    }
}

public struct NoteInfo: Equatable, Sendable {
    public var path: String
    public var size: Int
    public var mtimeMs: Double
}

/// The notes folder. Plain .md / .txt files, so they open anywhere.
public final class NotesStore: @unchecked Sendable {
    public let dir: URL

    public init(dir: URL) { self.dir = dir }

    public func url(for rel: String) -> URL? {
        guard let safe = NoteRules.safeRelPath(rel) else { return nil }
        var u = dir
        for p in safe.components(separatedBy: "/") { u.appendPathComponent(p) }
        return u
    }

    public func list() -> [NoteInfo] {
        var out: [NoteInfo] = []
        let fm = FileManager.default
        guard let en = fm.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey],
                                     options: [.skipsHiddenFiles]) else { return [] }
        let basePath = dir.standardizedFileURL.path
        for case let file as URL in en {
            guard out.count < NoteRules.maxNotes else { break }
            guard let v = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]),
                  v.isRegularFile == true, let size = v.fileSize, size <= NoteRules.maxBytes else { continue }
            var rel = file.standardizedFileURL.path
            guard rel.hasPrefix(basePath + "/") else { continue }
            rel = String(rel.dropFirst(basePath.count + 1))
            guard let safe = NoteRules.safeRelPath(rel) else { continue }
            let ms = ((v.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000).rounded(.down)
            out.append(NoteInfo(path: safe, size: size, mtimeMs: ms))
        }
        return out.sorted { $0.path.jsLess(than: $1.path) }
    }

    public func read(_ rel: String) -> String? {
        guard let u = url(for: rel) else { return nil }
        return try? String(contentsOf: u, encoding: .utf8)
    }

    /// Add text to a note, creating it if needed. Returns the relative path.
    @discardableResult
    public func add(text: String, title: String?, date: String = TimeStamp.localDay()) throws -> String {
        let cleanTitle = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let stem = Self.fileStem(cleanTitle.isEmpty ? "Quick note \(date)" : cleanTitle)
        let rel = "\(stem).md"
        guard let u = url(for: rel) else { throw ToolError.invalid("That note name is not allowed.") }
        try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        let existing = (try? String(contentsOf: u, encoding: .utf8)) ?? ""
        let sep = existing.isEmpty ? "" : (existing.hasSuffix("\n") ? "\n" : "\n\n")
        let combined = existing + sep + text + "\n"
        guard combined.utf8.count <= NoteRules.maxBytes else { throw ToolError.invalid("That note is too big.") }
        try combined.write(to: u, atomically: true, encoding: .utf8)
        return rel
    }

    /// Notes whose name or text contains the query (case-insensitive), with the first matching line.
    public func search(_ query: String, limit: Int = 8) -> [(path: String, line: String)] {
        let q = query.lowercased()
        var hits: [(path: String, line: String)] = []
        for n in list() {
            guard hits.count < limit else { break }
            let body = read(n.path) ?? ""
            if n.path.lowercased().contains(q) {
                hits.append((n.path, body.components(separatedBy: "\n").first ?? ""))
            } else if let line = body.components(separatedBy: "\n").first(where: { $0.lowercased().contains(q) }) {
                hits.append((n.path, String(line.prefix(160))))
            }
        }
        return hits
    }

    static func fileStem(_ s: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " -_()"))
        let cleaned = String(s.unicodeScalars.map { allowed.contains($0) ? Character($0) : "-" })
        let trimmed = cleaned.trimmingCharacters(in: CharacterSet(charactersIn: " .-"))
        return String((trimmed.isEmpty ? "note" : trimmed).prefix(80))
    }
}
