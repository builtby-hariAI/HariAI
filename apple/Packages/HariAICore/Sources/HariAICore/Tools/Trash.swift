// Built by Hari - MIT License
import Foundation

/// Moving things to the Trash. Nothing in HariAI deletes permanently.
public protocol Trasher: Sendable {
    /// Moves the item to the Trash and returns where it ended up.
    func trash(_ url: URL) throws -> URL
    /// Puts a trashed item back at its original place.
    func restore(from trashed: URL, to original: URL) throws
}

public final class FileManagerTrasher: Trasher, @unchecked Sendable {
    public init() {}

    public func trash(_ url: URL) throws -> URL {
        #if canImport(Darwin)
        var result: NSURL?
        try FileManager.default.trashItem(at: url, resultingItemURL: &result)
        guard let out = result as URL? else { throw ToolError.failed("The system did not say where the item went.") }
        return out
        #else
        // swift-corelibs-foundation has no trashItem. Refuse rather than delete permanently.
        throw ToolError.failed("Moving to the Trash is not supported on this platform.")
        #endif
    }

    public func restore(from trashed: URL, to original: URL) throws {
        let fm = FileManager.default
        guard fm.fileExists(atPath: trashed.path) else { throw ToolError.failed("The item is no longer in the Trash.") }
        guard !fm.fileExists(atPath: original.path) else { throw ToolError.failed("Something already exists at the original place.") }
        try fm.createDirectory(at: original.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.moveItem(at: trashed, to: original)
    }
}

/// Which paths the agent may move to the Trash. The same allowlist as the Windows side (win/ai/core/src/safepath.js):
/// only INSIDE Documents, Downloads, Desktop and the media folders (Pictures, Music, Movies/Videos) of the home folder,
/// never the folder itself, never ~/Library, other users' homes or system folders, never credential or app-data folders.
public enum PathPolicy {
    public static let defaultRootNames = ["Documents", "Downloads", "Desktop", "Pictures", "Music", "Movies", "Videos"]
    /// A path part with one of these names is refused wherever it appears below a root.
    static let sensitiveNames: Set<String> = [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config", "library", ".git",
                                              "node_modules", ".trash", "appdata"]

    /// Pure helper (no file system): the parts of `path` below `root`, or nil when it is not strictly inside it.
    static func partsBelow(root: [String], path: [String]) -> [String]? {
        guard path.count > root.count, Array(path.prefix(root.count)) == root else { return nil }
        return Array(path.dropFirst(root.count))
    }

    private static func parts(_ url: URL) -> [String] { url.standardizedFileURL.pathComponents.filter { $0 != "/" } }

    public static func checkTrashable(_ path: String, home: String = NSHomeDirectory(), roots: [String]? = nil) throws -> URL {
        guard path.hasPrefix("/") else { throw ToolError.invalid("Give the full path, starting with /.") }
        guard path.count <= 400, !path.contains("\0"), !path.contains("\n"), !path.contains("\r") else { throw ToolError.invalid("That path is not valid.") }
        let fm = FileManager.default
        let wanted = URL(fileURLWithPath: path).standardizedFileURL          // collapses "." and ".." without touching links
        let rootPaths = roots ?? defaultRootNames.map { (home as NSString).appendingPathComponent($0) }
        // Which allowed folder is it in? Compare the real folder with the real parent of the item, so a symlinked
        // folder cannot lead outside.
        let wantedParts = parts(wanted)
        for r in rootPaths {
            let rootURL = URL(fileURLWithPath: r).standardizedFileURL
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: rootURL.path, isDirectory: &isDir), isDir.boolValue else { continue }
            guard let below = partsBelow(root: parts(rootURL), path: wantedParts) else { continue }
            if below.contains(where: { sensitiveNames.contains($0.lowercased()) }) {
                throw ToolError.denied("That folder holds app or credential data and is protected.")
            }
            guard fm.fileExists(atPath: wanted.path) || (try? fm.destinationOfSymbolicLink(atPath: wanted.path)) != nil else {
                throw ToolError.invalid("That file or folder does not exist.")
            }
            // The PARENT is always resolved and checked, for symlink leaves too. A symlink leaf is trashed as the LINK itself
            // (realParent + its name), never as its target, but its parent folder must still be inside the allowed root.
            let realRoot = rootURL.resolvingSymlinksInPath()
            let realParent = wanted.deletingLastPathComponent().resolvingSymlinksInPath()
            guard let realBelow = partsBelow(root: parts(realRoot), path: parts(realParent) + [wanted.lastPathComponent]) else {
                throw ToolError.denied("That path leads outside the allowed folders.")
            }
            if realBelow.contains(where: { sensitiveNames.contains($0.lowercased()) }) {
                throw ToolError.denied("That folder holds app or credential data and is protected.")
            }
            return realParent.appendingPathComponent(wanted.lastPathComponent)
        }
        throw ToolError.denied("I can only move things out of Documents, Downloads, Desktop, Pictures, Music or Movies.")
    }
}
