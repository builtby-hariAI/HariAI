// Built by Hari - MIT License
import Foundation

/// One open to-do (`- [ ] ...`) found in the vault.
public struct VaultTodo: Equatable, Sendable {
    public let text: String
    /// Path relative to the vault root, with forward slashes.
    public let path: String
    /// An inline date (yyyy-MM-dd) from the line if present, else the file's modified date.
    public let date: Date
    public let hasInlineDate: Bool
}

/// A recent idea from the "00 Inbox" folder.
public struct VaultIdea: Equatable, Sendable {
    public let title: String
    public let firstLine: String
    public let path: String
    public let modified: Date
}

/// The vault's index.md, split into frontmatter and body.
public struct VaultIndex: Equatable, Sendable {
    public let frontmatter: [String: String]
    public let body: String
    public var type: String? { frontmatter["type"] }
    public var source: String? { frontmatter["source"] }
}

/// Read-only view of an Obsidian vault. There is deliberately no write, delete, move or rename API.
public protocol VaultReading: Sendable {
    func readIndex() throws -> VaultIndex?
    /// Open to-dos, oldest first.
    func openTodos() throws -> [VaultTodo]
    /// Newest first.
    func recentIdeas(limit: Int) throws -> [VaultIdea]
}

public enum VaultError: Error, Equatable {
    case rootMissing
}

/// Parsing helpers, kept pure so they are easy to test.
enum VaultParsing {
    /// Splits optional `---` frontmatter off the top. Bad or unterminated YAML yields an empty dictionary and the whole text as body.
    static func splitFrontmatter(_ text: String) -> (fm: [String: String], body: String) {
        var text = text
        if text.hasPrefix("\u{FEFF}") { text.removeFirst() }
        let lines = text.components(separatedBy: "\n").map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 }
        guard let first = lines.first, first.trimmingCharacters(in: .whitespaces) == "---" else { return ([:], text) }
        guard let end = lines.dropFirst().firstIndex(where: {
            let t = $0.trimmingCharacters(in: .whitespaces); return t == "---" || t == "..."
        }) else { return ([:], text) }
        var fm: [String: String] = [:]
        for line in lines[1..<end] {
            if line.hasPrefix(" ") || line.hasPrefix("\t") || line.hasPrefix("#") || line.hasPrefix("-") { continue }
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = line[..<colon].trimmingCharacters(in: .whitespaces)
            guard !key.isEmpty, !key.contains(" ") else { continue }
            var value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if value.count >= 2, let f = value.first, f == value.last, f == "\"" || f == "'" {
                value = String(value.dropFirst().dropLast())
            }
            fm[key.lowercased()] = value
        }
        let body = lines[(end + 1)...].joined(separator: "\n")
        return (fm, body)
    }

    static func isoFormatter() -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }

    /// First yyyy-MM-dd in the string, if it is a real date.
    static func inlineDate(in s: String) -> Date? {
        let c = Array(s.unicodeScalars)
        func digit(_ i: Int) -> Bool { c[i].value >= 48 && c[i].value <= 57 }
        guard c.count >= 10 else { return nil }
        let fmt = isoFormatter()
        for i in 0...(c.count - 10) {
            guard digit(i), digit(i+1), digit(i+2), digit(i+3), c[i+4] == "-", digit(i+5), digit(i+6),
                  c[i+7] == "-", digit(i+8), digit(i+9) else { continue }
            if i > 0, digit(i - 1) { continue }
            if i + 10 < c.count, digit(i + 10) { continue }
            let str = String(String.UnicodeScalarView(c[i..<(i+10)]))
            if let d = fmt.date(from: str), fmt.string(from: d) == str { return d }
        }
        return nil
    }

    static func openTodos(in body: String) -> [(text: String, date: Date?)] {
        var out: [(String, Date?)] = []
        for raw in body.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard line.hasPrefix("- [ ]") else { continue }
            let text = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            guard !text.isEmpty else { continue }
            out.append((text, inlineDate(in: text)))
        }
        return out
    }

    static func firstLine(of body: String) -> String {
        for raw in body.components(separatedBy: "\n") {
            var t = raw.trimmingCharacters(in: .whitespaces)
            if t.isEmpty { continue }
            while t.hasPrefix("#") { t.removeFirst() }
            t = t.trimmingCharacters(in: .whitespaces)
            if !t.isEmpty { return t }
        }
        return ""
    }
}

/// FileManager-backed reader rooted at an injected folder. Only reads; nothing outside the root is ever opened.
public struct FileVaultReader: VaultReading, @unchecked Sendable {
    public static let defaultMaxFileBytes = 1_048_576
    public static let defaultMaxFiles = 5_000

    private let root: URL
    private let maxFileBytes: Int
    private let maxFiles: Int
    private let fm = FileManager.default

    public init(root: URL, maxFileBytes: Int = FileVaultReader.defaultMaxFileBytes, maxFiles: Int = FileVaultReader.defaultMaxFiles) {
        self.root = root.resolvingSymlinksInPath().standardizedFileURL
        self.maxFileBytes = maxFileBytes
        self.maxFiles = maxFiles
    }

    // MARK: VaultReading

    public func readIndex() throws -> VaultIndex? {
        guard let text = try readText(relative: "index.md") else { return nil }
        let (fm, body) = VaultParsing.splitFrontmatter(text)
        return VaultIndex(frontmatter: fm, body: body)
    }

    public func openTodos() throws -> [VaultTodo] {
        try ensureRoot()
        var todos: [VaultTodo] = []
        for rel in try markdownFiles(under: "") {
            guard let text = readFile(relative: rel) else { continue }
            let modified = modifiedDate(relative: rel)
            let body = VaultParsing.splitFrontmatter(text).body
            for t in VaultParsing.openTodos(in: body) {
                todos.append(VaultTodo(text: t.text, path: rel, date: t.date ?? modified, hasInlineDate: t.date != nil))
            }
        }
        return todos.enumerated().sorted {
            if $0.element.date != $1.element.date { return $0.element.date < $1.element.date }
            if $0.element.path != $1.element.path { return $0.element.path < $1.element.path }
            return $0.offset < $1.offset
        }.map { $0.element }
    }

    public func recentIdeas(limit: Int = 10) throws -> [VaultIdea] {
        try ensureRoot()
        var ideas: [VaultIdea] = []
        for rel in try markdownFiles(under: "00 Inbox") {
            guard let text = readFile(relative: rel) else { continue }
            let (front, body) = VaultParsing.splitFrontmatter(text)
            let name = ((rel as NSString).lastPathComponent as NSString).deletingPathExtension
            let title = (front["title"]?.isEmpty == false) ? front["title"]! : name
            ideas.append(VaultIdea(title: title, firstLine: VaultParsing.firstLine(of: body), path: rel, modified: modifiedDate(relative: rel)))
        }
        ideas.sort { $0.modified != $1.modified ? $0.modified > $1.modified : $0.path < $1.path }
        return Array(ideas.prefix(max(0, limit)))
    }

    // MARK: Safe access

    private func ensureRoot() throws {
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: root.path, isDirectory: &isDir), isDir.boolValue else { throw VaultError.rootMissing }
    }

    /// Resolves symlinks and returns the URL only if it stays inside the root.
    private func safeURL(relative: String) -> URL? {
        var url = root
        for part in relative.split(separator: "/") { url.appendPathComponent(String(part)) }
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        let rootPath = root.path.hasSuffix("/") ? root.path : root.path + "/"
        guard resolved.path == root.path || resolved.path.hasPrefix(rootPath) else { return nil }
        return resolved
    }

    private func readText(relative: String) throws -> String? {
        try ensureRoot()
        return readFile(relative: relative)
    }

    private func readFile(relative: String) -> String? {
        guard let url = safeURL(relative: relative),
              let attrs = try? fm.attributesOfItem(atPath: url.path),
              (attrs[.type] as? FileAttributeType) == .typeRegular,
              let size = (attrs[.size] as? NSNumber)?.intValue, size <= maxFileBytes,
              let data = try? Data(contentsOf: url) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    private func modifiedDate(relative: String) -> Date {
        guard let url = safeURL(relative: relative),
              let d = (try? fm.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date else { return Date(timeIntervalSince1970: 0) }
        return d
    }

    /// Relative paths of .md files under a folder, skipping hidden folders/files, wiki/Primus, and anything resolving outside the root.
    private func markdownFiles(under start: String) throws -> [String] {
        var result: [String] = []
        var seen = 0
        var stack: [String] = [start]
        while let dir = stack.popLast() {
            guard let dirURL = safeURL(relative: dir),
                  let names = try? fm.contentsOfDirectory(atPath: dirURL.path) else { continue }
            for name in names.sorted() {
                if name.hasPrefix(".") { continue }
                seen += 1
                if seen > maxFiles { return result }
                let rel = dir.isEmpty ? name : dir + "/" + name
                if rel == "wiki/Primus" || rel.hasPrefix("wiki/Primus/") { continue }
                guard let url = safeURL(relative: rel) else { continue }   // symlink escaping the root
                let primus = root.appendingPathComponent("wiki/Primus").path
                if url.path == primus || url.path.hasPrefix(primus + "/") { continue }   // a link into Primus's folder
                var isDir: ObjCBool = false
                guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { continue }
                if isDir.boolValue { stack.append(rel) }
                else if name.lowercased().hasSuffix(".md") { result.append(rel) }
            }
        }
        return result.sorted()
    }
}

