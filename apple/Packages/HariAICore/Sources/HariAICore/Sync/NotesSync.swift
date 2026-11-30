// Built by Hari - MIT License
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

public struct ManifestEntry: Codable, Equatable, Sendable {
    public var h: String   // sha256 hex
    public var m: Double   // mtime ms
    public var s: Int      // size
    /// Protocol v2 only: the per-note version vector `{deviceId: counter}`. Absent in v1 messages.
    public var vv: [String: Int]? = nil

    public init(h: String, m: Double, s: Int, vv: [String: Int]? = nil) { self.h = h; self.m = m; self.s = s; self.vv = vv }
}

/// Notes folder sync: last writer wins per file; the loser is kept as a conflict copy on both devices.
/// Same rules as services/sync/notes-sync.js.
public enum NotesSync {
    public static func sha(_ d: Data) -> String { SyncCrypto.hex(SyncCrypto.sha256(d)) }

    public static func buildManifest(_ store: NotesStore) -> [String: ManifestEntry] {
        var out: [String: ManifestEntry] = [:]
        for n in store.list() {
            if let u = store.url(for: n.path), let d = try? Data(contentsOf: u) {
                out[n.path] = ManifestEntry(h: sha(d), m: n.mtimeMs, s: n.size)
            }
        }
        return out
    }

    /// Never trust the remote manifest: validate paths, sizes and hash shape.
    public static func cleanManifest(_ v: JSONValue?) -> [String: ManifestEntry] {
        var out: [String: ManifestEntry] = [:]
        for (p, e) in v?.object ?? [:] {
            guard NoteRules.safeRelPath(p) != nil, let h = e["h"]?.string, h.count == 64,
                  h.allSatisfy({ "0123456789abcdef".contains($0) }),
                  let m = e["m"]?.number, m.isFinite, let s = e["s"]?.number, s >= 0, s <= Double(NoteRules.maxBytes) else { continue }
            out[p] = ManifestEntry(h: h, m: m.rounded(.down), s: Int(s))
        }
        return out
    }

    static func localWins(_ l: ManifestEntry, _ r: ManifestEntry) -> Bool { l.m != r.m ? l.m > r.m : l.h > r.h }

    /// Paths this side must fetch. `base` is path -> hash from the last good sync.
    public static func planWants(local: [String: ManifestEntry], remote: [String: ManifestEntry], base: [String: String]) -> [String] {
        var want: [String] = []
        for (p, r) in remote.sorted(by: { $0.key.jsLess(than: $1.key) }) {
            guard let l = local[p] else { want.append(p); continue }
            if l.h == r.h { continue }
            if base[p] == l.h { want.append(p) }        // only the peer changed it
            else if base[p] == r.h { continue }          // only we changed it; the peer will fetch
            else { want.append(p) }                      // both changed: need their copy
        }
        return want
    }

    public static func conflictName(_ rel: String, device: String, ms: Double) -> String {
        let ext = (rel as NSString).pathExtension
        let dot = ext.isEmpty ? "" : "." + ext
        let stem = ext.isEmpty ? rel : String(rel.dropLast(dot.count))
        let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
        // Same as Node: replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30) works per UTF-16 code unit, so an emoji gives two underscores.
        let safeDev = String(String(device.utf16.map { u -> Character in
            if let sc = Unicode.Scalar(u), allowed.contains(Character(sc)) { return Character(sc) }
            return "_"
        }).prefix(30))
        return "\(stem) (conflict \(safeDev) \(TimeStamp.compactUTC(ms: ms)))\(dot)"
    }

    static func writeAtomic(_ store: NotesStore, _ rel: String, _ data: Data, mtimeMs: Double?) throws {
        guard let u = store.url(for: rel) else { throw SyncError.badMessage("bad path") }
        try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: u, options: .atomic)
        if let m = mtimeMs {
            try? FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: m / 1000)], ofItemAtPath: u.path)
        }
    }

    /// `kept` is protocol v2 only: our version is newer than the one received and stays.
    public enum Applied: Equatable { case updated, conflict, rejected, kept }

    /// Apply one received file.
    public static func applyFile(store: NotesStore, rel: String, content: Data, remote: ManifestEntry,
                                 local: [String: ManifestEntry], base: [String: String], localName: String, remoteName: String) -> Applied {
        guard NoteRules.safeRelPath(rel) != nil, content.count <= NoteRules.maxBytes, sha(content) == remote.h else { return .rejected }
        do {
            guard let l = local[rel], base[rel] != l.h else {
                try writeAtomic(store, rel, content, mtimeMs: remote.m)
                return .updated
            }
            // Conflict: both changed since the last sync.
            guard let u = store.url(for: rel), let localBuf = try? Data(contentsOf: u) else { return .rejected }
            if localWins(l, remote) {
                try writeAtomic(store, conflictName(rel, device: remoteName, ms: remote.m), content, mtimeMs: remote.m)
            } else {
                try writeAtomic(store, conflictName(rel, device: localName, ms: l.m), localBuf, mtimeMs: l.m)
                try writeAtomic(store, rel, content, mtimeMs: remote.m)
            }
            return .conflict
        } catch { return .rejected }
    }
}
