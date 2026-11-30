// Built by Hari - MIT License
import Foundation

/// Why a stats message was refused. The wire format is strict (stats-feed.schema.json): wrong types, missing keys,
/// extra keys and out-of-range values are all refused rather than repaired.
public struct StatsDecodeError: Error, Equatable, Sendable { public let reason: String }

public enum StatsMode: String, Sendable, Equatable { case live, idle }
public enum StatsSource: String, Sendable, Equatable { case sensors, basic, none }
public enum StatsRefusal: String, Sendable, Equatable { case disabled, not_connected, busy, bad_request }
public enum StatsEventKind: String, Sendable, Equatable { case pcm_absent, pcm_present }
public enum StatsEndReason: String, Sendable, Equatable { case unsub, sleep, disabled, unpaired, shutdown }

/// One `stats` snapshot. Every Optional is `nil` when the PC reported null: unknown, never 0.
public struct PeerStats: Equatable, Sendable {
    public var seq: Int
    public var ts: Int64                // sender wall clock, ms since epoch
    public var source: StatsSource
    public var ageSeconds: Int?         // seconds since the sensors were read
    public var cpuLoad: Int?            // percent
    public var cpuTemp: Int?            // deg C
    public var gpuLoad: Int?
    public var gpuTemp: Int?
    public var vramUsedMB: Int?
    public var vramTotalMB: Int?
    public var ramUsedGB: Double?
    public var ramTotalGB: Double?
    public var fans: [Int]?             // rpm, nil when no fan reports
    public var gameMode: Bool?
    public var gaming: Bool?
    public var game: String?            // only when the owner opted in
}

public struct StatsReply: Equatable, Sendable {
    public var ok: Bool
    public var intervalMs: Int?
    public var pcm: Bool?
    public var code: StatsRefusal?
}

/// Every message in stats-feed.schema.json, in both directions.
public enum StatsMessage: Equatable, Sendable {
    case sub(StatsMode)
    case mode(StatsMode)
    case unsub
    case reply(StatsReply)
    case event(StatsEventKind)
    case end(StatsEndReason)
    case stats(PeerStats)

    // MARK: encode (hub -> PC)

    public var json: JSONValue {
        switch self {
        case .sub(let m): return .object(["t": .string("stats-sub"), "mode": .string(m.rawValue)])
        case .mode(let m): return .object(["t": .string("stats-mode"), "mode": .string(m.rawValue)])
        case .unsub: return .object(["t": .string("stats-unsub")])
        default: return .null   // PC -> hub messages are never produced here
        }
    }

    // MARK: strict decode

    public static func decode(_ v: JSONValue) throws -> StatsMessage {
        guard let o = v.object, let t = o["t"]?.string else { throw fail("not an object with t") }
        switch t {
        case "stats-sub": try keys(o, req: ["t", "mode"]); return .sub(try mode(o["mode"]))
        case "stats-mode": try keys(o, req: ["t", "mode"]); return .mode(try mode(o["mode"]))
        case "stats-unsub": try keys(o, req: ["t"]); return .unsub
        case "stats-r": return .reply(try reply(o))
        case "stats-evt":
            try keys(o, req: ["t", "ev"])
            guard let s = o["ev"]?.string, let e = StatsEventKind(rawValue: s) else { throw fail("bad ev") }
            return .event(e)
        case "stats-end":
            try keys(o, req: ["t", "reason"])
            guard let s = o["reason"]?.string, let r = StatsEndReason(rawValue: s) else { throw fail("bad reason") }
            return .end(r)
        case "stats": return .stats(try snapshot(o))
        default: throw fail("unknown type \(t)")
        }
    }

    private static func fail(_ s: String) -> StatsDecodeError { StatsDecodeError(reason: s) }

    private static func keys(_ o: [String: JSONValue], req: [String], opt: [String] = []) throws {
        for k in req where o[k] == nil { throw fail("missing \(k)") }
        let allowed = Set(req + opt)
        for k in o.keys where !allowed.contains(k) { throw fail("unexpected \(k)") }
    }

    private static func mode(_ v: JSONValue?) throws -> StatsMode {
        guard let s = v?.string, let m = StatsMode(rawValue: s) else { throw fail("bad mode") }
        return m
    }

    /// Integer in range, or nil for JSON null (when allowed). Anything else is refused.
    private static func int(_ v: JSONValue?, _ lo: Int, _ hi: Int, nullable: Bool, _ name: String) throws -> Int? {
        guard let v = v else { throw fail("missing \(name)") }
        if case .null = v { if nullable { return nil }; throw fail("\(name) null") }
        guard let n = v.number, n == n.rounded(), n >= Double(lo), n <= Double(hi) else { throw fail("bad \(name)") }
        return Int(n)
    }

    private static func bool(_ v: JSONValue?, _ name: String) throws -> Bool? {
        guard let v = v else { throw fail("missing \(name)") }
        switch v { case .null: return nil; case .bool(let b): return b; default: throw fail("bad \(name)") }
    }

    private static func reply(_ o: [String: JSONValue]) throws -> StatsReply {
        try keys(o, req: ["t", "ok"], opt: ["interval_ms", "pcm", "code"])
        guard let ok = o["ok"]?.bool else { throw fail("bad ok") }
        var r = StatsReply(ok: ok)
        if o["interval_ms"] != nil { r.intervalMs = try int(o["interval_ms"], 5000, 30000, nullable: false, "interval_ms") }
        if let p = o["pcm"] { guard let b = p.bool else { throw fail("bad pcm") }; r.pcm = b }
        if let c = o["code"] {
            guard let s = c.string, let code = StatsRefusal(rawValue: s) else { throw fail("bad code") }
            r.code = code
        }
        return r
    }

    private static func snapshot(_ o: [String: JSONValue]) throws -> PeerStats {
        try keys(o, req: ["t", "v", "seq", "ts", "src", "age", "cpu", "gpu", "ram", "fans", "game_mode", "gaming"], opt: ["game"])
        guard try int(o["v"], 1, 1, nullable: false, "v") == 1 else { throw fail("bad v") }
        guard let seq = try int(o["seq"], 1, Int(Int32.max), nullable: false, "seq") else { throw fail("bad seq") }
        guard let tsN = o["ts"]?.number, tsN == tsN.rounded(), tsN >= 0, tsN < 9e15 else { throw fail("bad ts") }
        guard let srcS = o["src"]?.string, let src = StatsSource(rawValue: srcS) else { throw fail("bad src") }
        guard let cpu = o["cpu"]?.object, let gpu = o["gpu"]?.object, let ram = o["ram"]?.object else { throw fail("bad groups") }
        try keys(cpu, req: ["load", "temp"])
        try keys(gpu, req: ["load", "temp", "vram_used", "vram_total"])
        try keys(ram, req: ["used", "total"])
        var s = PeerStats(seq: seq, ts: Int64(tsN), source: src,
                          ageSeconds: try int(o["age"], 0, 86400, nullable: true, "age"),
                          cpuLoad: try int(cpu["load"], 0, 100, nullable: true, "cpu.load"),
                          cpuTemp: try int(cpu["temp"], 0, 150, nullable: true, "cpu.temp"),
                          gpuLoad: try int(gpu["load"], 0, 100, nullable: true, "gpu.load"),
                          gpuTemp: try int(gpu["temp"], 0, 150, nullable: true, "gpu.temp"),
                          vramUsedMB: try int(gpu["vram_used"], 0, 1_048_576, nullable: true, "vram_used"),
                          vramTotalMB: try int(gpu["vram_total"], 0, 1_048_576, nullable: true, "vram_total"),
                          ramUsedGB: try gb(ram["used"], "ram.used"),
                          ramTotalGB: try gb(ram["total"], "ram.total"),
                          fans: nil,
                          gameMode: try bool(o["game_mode"], "game_mode"),
                          gaming: try bool(o["gaming"], "gaming"))
        guard let f = o["fans"] else { throw fail("missing fans") }
        switch f {
        case .null: s.fans = nil
        case .array(let a):
            guard a.count <= 6 else { throw fail("too many fans") }
            s.fans = try a.map { guard let r = try int($0, 1, 99999, nullable: false, "fan") else { throw fail("bad fan") }; return r }
        default: throw fail("bad fans")
        }
        if let g = o["game"] {
            guard let name = g.string, (1...60).contains(name.unicodeScalars.count) else { throw fail("bad game") }
            s.game = name
        }
        return s
    }

    private static func gb(_ v: JSONValue?, _ name: String) throws -> Double? {
        guard let v = v else { throw fail("missing \(name)") }
        if case .null = v { return nil }
        guard let n = v.number, n >= 0, n.isFinite, n <= 1_048_576 else { throw fail("bad \(name)") }
        return n
    }
}

extension StatsReply {
    init(ok: Bool) { self.ok = ok; intervalMs = nil; pcm = nil; code = nil }
}
