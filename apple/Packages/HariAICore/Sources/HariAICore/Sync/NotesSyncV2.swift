// Built by Hari - MIT License
import Foundation

// Protocol v2 notes: a version vector per file, keyed by device id (same rules as services/sync/notes-sync.js).
// A device bumps its own counter when it sees a file's content change; a file written from the peer takes the peer's vector.
// Comparing two vectors says which version is newer, or that they are concurrent, in which case the older one (by mtime, then
// hash) is kept next to the other as a conflict copy on both devices. Equal content just merges the vectors.

/// The vector each note had when we last looked, so a content change can bump OUR counter. Kept in <sync>/notes-vv.json.
public final class NoteVersions {
    public struct Item: Equatable, Sendable { public var h: String; public var vv: VersionVector.VV }

    public let file: URL
    public var m: [String: Item] = [:]

    public init(file: URL) {
        self.file = file
        if let d = try? Data(contentsOf: file), let o = (try? JSONValue.parse(d))?.object {
            for (rel, v) in o {
                guard let h = v["h"]?.string, let vv = NotesSync.cleanVV(v["vv"]) else { continue }
                m[rel] = Item(h: h, vv: vv)
            }
        }
    }

    public func save() {
        var o: [String: JSONValue] = [:]
        for (rel, it) in m { o[rel] = .object(["h": .string(it.h), "vv": NotesSync.vvJSON(it.vv)]) }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let d = try? JSONValue.object(o).serialized() { try? d.write(to: file, options: .atomic) }
    }

    public func set(_ rel: String, _ h: String, _ vv: VersionVector.VV) { m[rel] = Item(h: h, vv: vv) }

    /// The vector for the file as it is now. New content since we last looked is OUR change: bump our own counter. A file never
    /// seen before starts at {self: 1}, or at {} when `baseHash` (the v1 sync base) says it is unchanged since the last sync, so
    /// the first v2 sync after an upgrade does not turn every old note into a conflict.
    public func current(_ rel: String, _ h: String, selfID: String, baseHash: String?) -> VersionVector.VV {
        if let prev = m[rel], prev.h == h { return prev.vv }
        let vv: VersionVector.VV
        if let prev = m[rel] { vv = VersionVector.bump(prev.vv, selfID) } else { vv = baseHash == h ? [:] : [selfID: 1] }
        set(rel, h, vv)
        return vv
    }

    public func clear() { m = [:]; save() }
}

extension NotesSync {
    static let maxVV = 32

    static func vvJSON(_ vv: VersionVector.VV) -> JSONValue { .object(vv.mapValues { .number(Double($0)) }) }

    /// 32-hex device ids, counters 0..2^31, at most 32 entries; anything else makes the whole vector invalid (nil).
    static func cleanVV(_ v: JSONValue?) -> VersionVector.VV? {
        guard let o = v?.object, o.count <= maxVV else { return nil }
        var out: VersionVector.VV = [:]
        for (k, n) in o {
            guard k.utf8.count == 32, k.utf8.allSatisfy({ ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }),
                  let d = n.number, d == d.rounded(), d >= 0, d <= 2147483648 else { return nil }
            out[k] = Int(d)
        }
        return out
    }

    /// Our manifest with vectors. Entries for notes that are gone are dropped from the version table.
    public static func buildManifestV2(_ store: NotesStore, versions: NoteVersions, selfID: String, base: [String: String] = [:]) -> [String: ManifestEntry] {
        var out = buildManifest(store)
        for (p, var e) in out { e.vv = versions.current(p, e.h, selfID: selfID, baseHash: base[p]); out[p] = e }
        for p in Array(versions.m.keys) where out[p] == nil { versions.m[p] = nil }
        versions.save()
        return out
    }

    /// Never trust the remote manifest: paths, sizes, hash shape and a valid vector are all required.
    public static func cleanManifestV2(_ v: JSONValue?) -> [String: ManifestEntry] {
        var out: [String: ManifestEntry] = [:]
        for (p, e) in v?.object ?? [:] {
            guard let vv = cleanVV(e["vv"]), NoteRules.safeRelPath(p) != nil, let h = e["h"]?.string, h.utf8.count == 64,
                  h.utf8.allSatisfy({ ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }),
                  let m = e["m"]?.number, m.isFinite, let s = e["s"]?.number, s >= 0, s <= Double(NoteRules.maxBytes) else { continue }
            out[p] = ManifestEntry(h: h, m: m.rounded(.down), s: Int(s), vv: vv)
        }
        return out
    }

    /// Paths this side must fetch: new files, files the peer has newer, and concurrent ones (a conflict copy is made).
    public static func planWantsV2(local: [String: ManifestEntry], remote: [String: ManifestEntry]) -> [String] {
        var want: [String] = []
        for (p, r) in remote.sorted(by: { $0.key.jsLess(than: $1.key) }) {
            guard let l = local[p] else { want.append(p); continue }
            if l.h == r.h { continue }
            if VersionVector.compare(l.vv ?? [:], r.vv ?? [:]) == .after { continue }   // we are newer; the peer fetches
            want.append(p)
        }
        return want
    }

    /// Files whose content is already identical: merge the two vectors so both sides end with the same one.
    public static func mergeEqualVV(local: inout [String: ManifestEntry], remote: [String: ManifestEntry], versions: NoteVersions) {
        for (p, r) in remote {
            guard var l = local[p], l.h == r.h else { continue }
            let vv = VersionVector.merge(l.vv ?? [:], r.vv ?? [:])
            versions.set(p, l.h, vv)
            l.vv = vv
            local[p] = l
        }
    }

    /// Apply one received file under protocol v2. `kept` = our version is newer and stays.
    public static func applyFileV2(store: NotesStore, rel: String, content: Data, remote: ManifestEntry, local: [String: ManifestEntry],
                                   localName: String, remoteName: String, versions: NoteVersions) -> Applied {
        guard NoteRules.safeRelPath(rel) != nil, content.count <= NoteRules.maxBytes, sha(content) == remote.h else { return .rejected }
        let rvv = remote.vv ?? [:]
        let l = local[rel]
        let order = l.map { VersionVector.compare($0.vv ?? [:], rvv) } ?? .before
        do {
            if order == .after { return .kept }
            guard let l, order != .before else {
                try writeAtomic(store, rel, content, mtimeMs: remote.m)
                versions.set(rel, remote.h, rvv)
                return .updated
            }
            // Concurrent (or equal vectors with different content): keep both. The loser becomes `name (conflict <device> <time>)`.
            guard let u = store.url(for: rel), let localBuf = try? Data(contentsOf: u) else { return .rejected }
            let lvv = l.vv ?? [:]
            let merged = VersionVector.merge(lvv, rvv)
            if localWins(l, remote) {
                let c = conflictName(rel, device: remoteName, ms: remote.m)
                try writeAtomic(store, c, content, mtimeMs: remote.m); versions.set(c, remote.h, rvv)
                versions.set(rel, l.h, merged)
            } else {
                let c = conflictName(rel, device: localName, ms: l.m)
                try writeAtomic(store, c, localBuf, mtimeMs: l.m); versions.set(c, l.h, lvv)
                try writeAtomic(store, rel, content, mtimeMs: remote.m); versions.set(rel, remote.h, merged)
            }
            return .conflict
        } catch { return .rejected }
    }
}
