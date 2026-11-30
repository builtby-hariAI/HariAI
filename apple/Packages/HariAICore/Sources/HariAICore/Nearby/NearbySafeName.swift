// Built by Hari - MIT License
import Foundation

public enum NearbySafeName {
    static let reserved: Set<String> = Set(["con", "prn", "aux", "nul"] + (0...9).flatMap { ["com\($0)", "lpt\($0)"] })

    static func isJSSpace(_ u: UInt16) -> Bool {
        if u == 0xFEFF { return true }
        if let s = Unicode.Scalar(u) { return CharacterSet.whitespacesAndNewlines.contains(s) }
        return false
    }

    /// Turn a sender-supplied file name into one safe name: basename only (folders flattened), no control or reserved
    /// characters, no Windows device names, no leading/trailing dots or spaces, at most 180 UTF-16 units.
    public static func sanitize(_ input: String?, fallback: String = "file") -> String {
        let normalized = (input ?? "").precomposedStringWithCanonicalMapping
        let parts = normalized.split(whereSeparator: { $0 == "/" || $0 == "\\" }).map(String.init).filter { $0 != "." && $0 != ".." }
        var u: [UInt16] = Array((parts.last ?? "").utf16)
        let bad: Set<UInt16> = [0x3C, 0x3E, 0x3A, 0x22, 0x7C, 0x3F, 0x2A] // < > : " | ? *
        u = u.map { ($0 <= 0x1F || $0 == 0x7F || bad.contains($0)) ? 0x5F : $0 }
        while let f = u.first, isJSSpace(f) || f == 0x2E { u.removeFirst() }
        while let l = u.last, isJSSpace(l) || l == 0x2E { u.removeLast() }
        if u.isEmpty { return fallback }
        var stem: [UInt16] = u, ext: [UInt16] = []
        if let dot = u.lastIndex(of: 0x2E), dot > 0 { stem = Array(u[0..<dot]); ext = Array(u[dot...]) }
        if ext.count > 16 { stem = u; ext = [] }
        if reserved.contains(String(decoding: stem, as: UTF16.self).lowercased()) { stem.insert(0x5F, at: 0) }
        if stem.count + ext.count > 180 { stem = Array(stem[0..<max(0, 180 - ext.count)]) }
        let out = String(decoding: stem + ext, as: UTF16.self)
        return out.isEmpty ? fallback : out
    }

    public enum PathError: Error, Equatable { case unsafePath, noFreeName }

    /// Pick a name that does not exist in `dir` ("a.txt" -> "a (1).txt"); never overwrites, always inside `dir`.
    public static func uniqueURL(in dir: URL, name: String, exists: (URL) -> Bool = { FileManager.default.fileExists(atPath: $0.path) }) throws -> URL {
        let safe = sanitize(name)
        var stem = safe, ext = ""
        if let d = safe.range(of: ".", options: .backwards), d.lowerBound != safe.startIndex {
            stem = String(safe[..<d.lowerBound]); ext = String(safe[d.lowerBound...])
        }
        let root = dir.standardizedFileURL
        for i in 0..<10000 {
            let candidate = root.appendingPathComponent(i == 0 ? safe : "\(stem) (\(i))\(ext)").standardizedFileURL
            if candidate.deletingLastPathComponent().standardizedFileURL.path != root.path { throw PathError.unsafePath }
            if !exists(candidate) { return candidate }
        }
        throw PathError.noFreeName
    }
}
