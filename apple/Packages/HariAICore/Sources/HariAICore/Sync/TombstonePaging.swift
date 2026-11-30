// Built by Hari - MIT License
import Foundation

/// Protocol v2 tombstone paging. v1 examined only the first 500 per message; v2 never drops: the list is note tombstones
/// `{k:"n", p, d, r, h}` (path order) then memory tombstones `{k:"m", id, hlc}` (id order), snapshotted when the session starts.
/// `offer` and `reply` carry the first page (`tombs`, at most 500 items) and `tombs_next` (a cursor: the decimal offset of the next
/// item, or null). To continue, the reader sends `{t:"tombs-req", cursor}` and gets `{t:"tombs", tombs, next}`.
public enum TombPaging {
    public static let pageSize = 500
    public static let maxPages = 50

    /// Notes by path (UTF-8 byte order; the same as Node's UTF-16 order for ASCII paths), then memory by id.
    public static func items(notes: [String: Tombstone], memory: [FactTombstone]) -> [JSONValue] {
        var out: [JSONValue] = []
        for p in notes.keys.sorted(by: { $0.byteLess(than: $1) }) {
            let t = notes[p]!
            out.append(.object(["k": .string("n"), "p": .string(p), "d": .number(t.d), "r": .number(t.r), "h": .string(t.h ?? "")]))
        }
        for t in memory.sorted(by: { $0.id.byteLess(than: $1.id) }) {
            out.append(.object(["k": .string("m"), "id": .string(t.id), "hlc": .string(t.hlc)]))
        }
        return out
    }

    /// A cursor is absent, null, or 1 to 6 decimal digits.
    public static func cursorOK(_ v: JSONValue?) -> Bool {
        guard let v else { return true }
        switch v {
        case .null: return true
        case .string(let s): return (1...6).contains(s.utf8.count) && s.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }
        default: return false
        }
    }

    public static func page(_ items: [JSONValue], cursor: JSONValue?) -> (tombs: [JSONValue], next: String?) {
        let start = cursor?.string.flatMap { Int($0) } ?? 0
        let lo = min(max(start, 0), items.count)
        let hi = min(lo + pageSize, items.count)
        return (Array(items[lo..<hi]), start + pageSize < items.count ? String(start + pageSize) : nil)
    }

    /// Split received items back into what each store takes. Items of an unknown kind are ignored.
    public static func split(_ items: [JSONValue]) -> (notes: [String: JSONValue], memory: [JSONValue]) {
        var notes: [String: JSONValue] = [:]
        var memory: [JSONValue] = []
        for it in items {
            guard it.object != nil else { continue }
            if it["k"]?.string == "n", let p = it["p"]?.string {
                var o: [String: JSONValue] = [:]
                for k in ["d", "r", "h"] { if let v = it[k] { o[k] = v } }
                notes[p] = .object(o)
            } else if it["k"]?.string == "m" {
                var o: [String: JSONValue] = [:]
                for k in ["id", "hlc"] { if let v = it[k] { o[k] = v } }
                memory.append(.object(o))
            }
        }
        return (notes, memory)
    }
}

extension SyncStore {
    /// Apply collected note tombstones in chunks the per-message cap (500) accepts.
    func mergeNoteTombChunks(_ notes: [String: JSONValue]) {
        let keys = notes.keys.sorted { $0.jsLess(than: $1) }
        var i = 0
        while i < keys.count {
            var part: [String: JSONValue] = [:]
            for k in keys[i..<min(i + Self.maxTombstonesPerMessage, keys.count)] { part[k] = notes[k] }
            mergeInTombs(.object(["notes": .object(part)]))
            i += Self.maxTombstonesPerMessage
        }
    }
}
