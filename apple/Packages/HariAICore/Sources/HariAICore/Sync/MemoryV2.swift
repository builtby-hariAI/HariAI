// Built by Hari - MIT License
import Foundation

/// A memory fact in protocol v2: a stable id, an HLC stamp and up to 8 earlier stamps of the same fact (newest first).
public struct Fact: Equatable, Sendable {
    public var id: String
    public var fact: String
    public var source: String
    public var date: String
    public var hlc: String
    public var anc: [String]

    public init(id: String, fact: String, source: String, date: String, hlc: String, anc: [String] = []) {
        self.id = id; self.fact = fact; self.source = source; self.date = date; self.hlc = hlc; self.anc = anc
    }

    /// The wire object. `anc` is left out when empty.
    var json: JSONValue {
        var o: [String: JSONValue] = ["id": .string(id), "fact": .string(fact), "source": .string(source), "date": .string(date), "hlc": .string(hlc)]
        if !anc.isEmpty { o["anc"] = .array(anc.map { .string($0) }) }
        return .object(o)
    }
}

public struct FactTombstone: Equatable, Sendable {
    public var id: String
    public var hlc: String
}

public struct FactMergeResult: Sendable {
    public var text: String
    /// Local facts a tombstone deleted (they go to Trash).
    public var removed: [Fact]
    /// Ids kept as a second copy because two edits were concurrent.
    public var conflicts: [String]
}

/// RFC 4648 base32, no padding (16 bytes give 26 characters).
public enum Base32 {
    private static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")

    public static func encode(_ data: Data) -> String {
        var bits = 0, val = 0
        var out = ""
        for b in data {
            val = ((val << 8) | Int(b)) & 0xffff; bits += 8
            while bits >= 5 { out.append(alphabet[(val >> (bits - 5)) & 31]); bits -= 5 }
        }
        if bits > 0 { out.append(alphabet[(val << (5 - bits)) & 31]) }
        return out
    }
}

/// Stable-id memory facts with HLC stamps (protocol v2). Same rules as services/sync/memory-v2.js.
/// memory.md stays the plain human-readable file; ids, stamps and tombstones live in <sync>/facts.json next to it.
/// Used from one place at a time (the SyncService actor, or a test).
public final class FactStore {
    public static let ttlMs: Double = 90 * 24 * 3600 * 1000
    public static let maxFacts = 5000
    public static let maxAnc = 8
    static let maxOther = 200

    public let file: URL
    public let node: String
    private let now: () -> Double
    public var clock = HLC.State()
    public var facts: [String: Fact] = [:]
    public var tombs: [String: String] = [:]

    public init(dir: URL, node: String, now: @escaping () -> Double) {
        file = dir.appendingPathComponent("facts.json"); self.node = node; self.now = now
        if let d = try? Data(contentsOf: file), let s = try? JSONValue.parse(d) {
            if let c = s["clock"], let l = c["l"]?.number, l.isFinite, l >= 0, l < 9e15 { clock = HLC.State(l: Int64(l), c: Int(c["c"]?.number ?? 0)) }
            for raw in s["facts"]?.array ?? [] { if let f = Self.validFact(raw, nowMs: .infinity) { facts[f.id] = f } }
            for raw in s["tombs"]?.array ?? [] { if let t = Self.validTomb(raw, nowMs: .infinity) { tombs[t.id] = t.hlc } }
        }
        prune()
    }

    // MARK: ids and validation

    public static func isID(_ s: String) -> Bool {
        s.utf8.count == 26 && s.utf8.allSatisfy { ($0 >= 0x41 && $0 <= 0x5a) || ($0 >= 0x32 && $0 <= 0x37) }
    }

    public static func newID() -> String { Base32.encode(SyncCrypto.randomBytes(16)) }

    /// The id the losing side of a concurrent edit gets; every device derives the same one.
    public static func derivedID(_ id: String, _ stamp: String) -> String {
        var d = Data("hariai-fact-conflict".utf8); d.append(0); d.append(Data(id.utf8)); d.append(0); d.append(Data(stamp.utf8))
        return Base32.encode(SyncCrypto.sha256(d).prefix(16))
    }

    private static func isDate(_ s: String) -> Bool {
        let u = Array(s.utf8)
        guard u.count == 10 else { return false }
        for (i, c) in u.enumerated() {
            if i == 4 || i == 7 { if c != 0x2d { return false } } else if c < 0x30 || c > 0x39 { return false }
        }
        return true
    }

    /// Never trust a peer: id pattern, one line of 1..500 characters (UTF-16 units, as the Node side counts), known source,
    /// YYYY-MM-DD date, a parseable stamp not more than a day ahead of `nowMs`.
    static func validFact(_ raw: JSONValue, nowMs: Double) -> Fact? {
        guard raw.object != nil, let id = raw["id"]?.string, isID(id), let text = raw["fact"]?.string,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf16.count <= 500,
              !text.contains("\n"), !text.contains("\r"),
              let source = raw["source"]?.string, MemorySource(rawValue: source) != nil,
              let date = raw["date"]?.string, isDate(date),
              let stamp = raw["hlc"]?.string, let p = HLC.parse(stamp), Double(p.l) <= nowMs + HLC.maxDriftMs else { return nil }
        let anc = (raw["anc"]?.array ?? []).compactMap { $0.string }.filter { HLC.parse($0) != nil }.prefix(maxAnc)
        return Fact(id: id, fact: text, source: source, date: date, hlc: stamp, anc: Array(anc))
    }

    static func validTomb(_ raw: JSONValue, nowMs: Double) -> FactTombstone? {
        guard raw.object != nil, let id = raw["id"]?.string, isID(id), let stamp = raw["hlc"]?.string, let p = HLC.parse(stamp),
              Double(p.l) <= nowMs + HLC.maxDriftMs else { return nil }
        return FactTombstone(id: id, hlc: stamp)
    }

    // MARK: persistence and clock

    public func save() {
        let sorted = facts.values.sorted { $0.id < $1.id }
        let o: JSONValue = .object([
            "clock": .object(["l": .number(Double(clock.l)), "c": .number(Double(clock.c))]),
            "facts": .array(sorted.map { $0.json }),
            "tombs": .array(tombs.sorted { $0.key < $1.key }.map { .object(["id": .string($0.key), "hlc": .string($0.value)]) }),
        ])
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let d = try? o.serialized() { try? d.write(to: file, options: .atomic) }
    }

    func stamp() -> String {
        let r = HLC.tick(clock, now: now(), node: node)
        clock = r.state
        return r.stamp
    }

    func prune() {
        let cutoff = now() - Self.ttlMs
        tombs = tombs.filter { Double(HLC.parse($0.value)?.l ?? 0) >= cutoff }
    }

    /// Forget everything (a wipe or "forget all devices").
    public func clear() { facts = [:]; tombs = [:]; save() }

    // MARK: local changes

    private static func words(_ s: String) -> Set<String> { Set(MemoryFormat.factKey(s).split(separator: " ").map(String.init)) }

    static func similarity(_ a: String, _ b: String) -> Double {
        let x = words(a), y = words(b)
        let inter = x.intersection(y).count
        let uni = x.count + y.count - inter
        return uni > 0 ? Double(inter) / Double(uni) : 0
    }

    private func edit(_ id: String, with e: MemoryEntry) {
        guard var f = facts[id] else { return }
        f.anc = Array(([f.hlc] + f.anc).prefix(Self.maxAnc))
        f.fact = e.fact; f.source = e.source.rawValue; f.date = e.date; f.hlc = stamp()
        facts[id] = f
    }

    /// Bring the sidecar in line with memory.md as the person (or the app, or a v1 sync) left it. An unchanged line keeps its id; a
    /// changed source/date, or a vanished line that closely resembles a new one (word overlap >= 0.5), is an EDIT (same id, older
    /// stamp kept in `anc`); a new line is a new fact; a vanished line is a delete (tombstone). `mass(gone, total, nothingLeft)`
    /// may refuse a delete wave: the facts then stay (and come back into the file). Returns how many deletes were held back.
    @discardableResult
    public func reconcile(_ text: String, mass: (Int, Int, Bool) -> Bool = { _, _, _ in false }) -> Int {
        let entries = MemoryFormat.parse(text).entries
        let ordered = facts.values.sorted { $0.id < $1.id }
        var byKey: [String: [Fact]] = [:]
        for f in ordered { byKey[MemoryFormat.factKey(f.fact), default: []].append(f) }
        var used = Set<String>()
        var fresh: [MemoryEntry] = []
        for e in entries {
            guard let f = (byKey[MemoryFormat.factKey(e.fact)] ?? []).first(where: { !used.contains($0.id) }) else { fresh.append(e); continue }
            used.insert(f.id)
            if f.source != e.source.rawValue || f.date != e.date { edit(f.id, with: e) }
        }
        let gone = ordered.filter { !used.contains($0.id) }
        var rest: [MemoryEntry] = []
        for e in fresh {
            var best: Fact?
            var score = 0.5
            for g in gone where !used.contains(g.id) {
                let s = Self.similarity(g.fact, e.fact)
                if s >= score { best = g; score = s }
            }
            if let best { used.insert(best.id); edit(best.id, with: e) } else { rest.append(e) }
        }
        let dead = gone.filter { !used.contains($0.id) }
        var held = 0
        if mass(dead.count, facts.count, entries.isEmpty) { held = dead.count }
        else { for g in dead { tombs[g.id] = stamp(); facts[g.id] = nil } }
        for e in rest {
            let id = Self.newID()
            facts[id] = Fact(id: id, fact: e.fact, source: e.source.rawValue, date: e.date, hlc: stamp(), anc: [])
        }
        save()
        return held
    }

    // MARK: export

    public func exportFacts() -> [Fact] { facts.values.sorted { $0.id < $1.id } }

    public func exportTombs() -> [FactTombstone] {
        prune()
        return tombs.map { FactTombstone(id: $0.key, hlc: $0.value) }.sorted { $0.id < $1.id }
    }

    /// Header lines (not facts) travel with the facts so the files converge byte for byte.
    public func otherLines(_ text: String) -> [String] { Array(MemoryFormat.parse(text).other.prefix(Self.maxOther)) }

    // MARK: merge

    /// Does `a` descend from `b` (a is an edit of b, directly or through earlier edits)?
    private static func descends(_ a: Fact, _ b: Fact) -> Bool { a.hlc == b.hlc || a.anc.contains(b.hlc) }

    /// Merge what a peer sent, by id. `remoteFacts`, `remoteOther` and `remoteTombs` are untrusted wire values.
    public func merge(localText: String, remoteFacts: JSONValue?, remoteOther: JSONValue?, remoteTombs: [JSONValue]) -> FactMergeResult {
        let nowMs = now()
        let L = facts
        var R: [String: Fact] = [:]
        for raw in (remoteFacts?.array ?? []).prefix(Self.maxFacts) {
            if let v = Self.validFact(raw, nowMs: nowMs), R[v.id] == nil { R[v.id] = v }
        }
        var allTombs = tombs
        for raw in remoteTombs {
            if let v = Self.validTomb(raw, nowMs: nowMs), allTombs[v.id].map({ $0 < v.hlc }) ?? true { allTombs[v.id] = v.hlc }
        }
        var merged: [String: Fact] = [:]
        var conflicts: [String] = []
        for id in Set(L.keys).union(R.keys).sorted() {
            let l = L[id], r = R[id]
            var win = (l ?? r)!
            if let l, let r, l.hlc != r.hlc {
                if Self.descends(r, l) { win = r }
                else if Self.descends(l, r) { win = l }
                else {
                    // Concurrent: the larger stamp keeps the id; the other is kept as a second fact under a derived id.
                    let localWins = l.hlc > r.hlc
                    win = localWins ? l : r
                    var lose = localWins ? r : l
                    let nid = Self.derivedID(id, lose.hlc)
                    lose.id = nid
                    if merged[nid] == nil { merged[nid] = lose }
                    conflicts.append(nid)
                }
            }
            merged[id] = win
        }
        var removed: [Fact] = []
        for (id, f) in merged {
            guard let t = allTombs[id] else { continue }
            if t >= f.hlc { merged[id] = nil; if let lf = L[id] { removed.append(lf) } } else { allTombs[id] = nil }   // edited after the delete: the fact wins
        }
        removed.sort { $0.id < $1.id }
        // The same text under two ids is one fact; the smaller id stays (every device picks the same one).
        var seen = Set<String>()
        for f in merged.values.sorted(by: { $0.id < $1.id }) {
            let k = MemoryFormat.factKey(f.fact)
            if seen.contains(k) { merged[f.id] = nil } else { seen.insert(k) }
        }
        // Keep the clock ahead of every stamp we accepted.
        for f in merged.values.sorted(by: { $0.id < $1.id }) {
            if let r = HLC.receive(clock, remote: f.hlc, now: nowMs, node: node) { clock = r.state }
        }
        facts = merged; tombs = allTombs; prune(); save()
        let entries = merged.values.sorted { a, b in
            a.date != b.date ? a.date > b.date : a.fact.byteLess(than: b.fact)
        }
        let remoteLines = (remoteOther?.array ?? []).compactMap { $0.string }.filter { $0.utf16.count <= 2000 }.prefix(Self.maxOther)
        let other = Array(Set(MemoryFormat.parse(localText).other + remoteLines)).sorted { $0.byteLess(than: $1) }
        var lines = other
        if !other.isEmpty { lines.append("") }
        lines += entries.compactMap { f in MemorySource(rawValue: f.source).map { MemoryFormat.format(MemoryEntry(fact: f.fact, source: $0, date: f.date)) } }
        return FactMergeResult(text: lines.isEmpty ? "" : lines.joined(separator: "\n") + "\n", removed: removed, conflicts: conflicts)
    }
}
