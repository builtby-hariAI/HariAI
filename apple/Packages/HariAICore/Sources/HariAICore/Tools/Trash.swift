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

/// Which paths the agent may move to the Trash. Refuses system folders, the home folder itself and anything shallow.
public enum PathPolicy {
    private static let deniedPrefixes = ["/System", "/Library", "/usr", "/bin", "/sbin", "/etc", "/var", "/private", "/Applications", "/Volumes"]

    public static func checkTrashable(_ path: String, home: String = NSHomeDirectory()) throws -> URL {
        guard path.hasPrefix("/") else { throw ToolError.invalid("Give the full path, starting with /.") }
        let url = URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath()
        let p = url.path
        let homePath = URL(fileURLWithPath: home).standardizedFileURL.resolvingSymlinksInPath().path
        if p == "/" || p == homePath { throw ToolError.denied("That folder is protected.") }
        if url.pathComponents.count < 4 { throw ToolError.denied("That path is too close to the top of the disk.") }
        let insideHome = p.hasPrefix(homePath + "/")
        let inTempArea = p.hasPrefix("/private/var/folders/") || p.hasPrefix("/var/folders/")
        if !insideHome && !inTempArea {
            for d in deniedPrefixes where p == d || p.hasPrefix(d + "/") { throw ToolError.denied("System folders are protected.") }
        }
        guard FileManager.default.fileExists(atPath: p) else { throw ToolError.invalid("That file or folder does not exist.") }
        return url
    }
}
