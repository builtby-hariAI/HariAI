// Built by Hari - MIT License
import Foundation
import HariAICore

// The PC Manager stats feed (GET /stats, hub shape). Units: ram and drives in GB, vram in MB, temps in C.
// Everything is optional: null or missing means unknown and is never turned into 0. Unknown fields are ignored, and a field
// of the wrong type is treated as missing instead of failing the whole snapshot.

private func lenient<T: Decodable, K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ k: K) -> T? {
    ((try? c.decodeIfPresent(T.self, forKey: k)) ?? nil)
}

private extension Double {
    /// NaN and infinity are not readings.
    var finiteOrNil: Double? { isFinite ? self : nil }
}

public struct PCHubSnapshot: Equatable, Sendable, Decodable {
    public struct CPU: Equatable, Sendable, Decodable {
        public var load: Double?; public var temp: Double?
        enum K: String, CodingKey { case load, temp }
        public init(load: Double? = nil, temp: Double? = nil) { self.load = load; self.temp = temp }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self); load = lenient(c, .load); temp = lenient(c, .temp)
        }
    }
    public struct GPU: Equatable, Sendable, Decodable {
        public var name: String?; public var load: Double?; public var temp: Double?
        public var vramUsedMB: Double?; public var vramTotalMB: Double?
        enum K: String, CodingKey { case name, load, temp, vramUsed, vramTotal }
        public init(name: String? = nil, load: Double? = nil, temp: Double? = nil, vramUsedMB: Double? = nil, vramTotalMB: Double? = nil) {
            self.name = name; self.load = load; self.temp = temp; self.vramUsedMB = vramUsedMB; self.vramTotalMB = vramTotalMB
        }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self)
            name = lenient(c, .name); load = lenient(c, .load); temp = lenient(c, .temp)
            vramUsedMB = lenient(c, .vramUsed); vramTotalMB = lenient(c, .vramTotal)
        }
    }
    public struct RAM: Equatable, Sendable, Decodable {
        public var usedGB: Double?; public var totalGB: Double?
        enum K: String, CodingKey { case used, total }
        public init(usedGB: Double? = nil, totalGB: Double? = nil) { self.usedGB = usedGB; self.totalGB = totalGB }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self); usedGB = lenient(c, .used); totalGB = lenient(c, .total)
        }
    }
    public struct Drive: Equatable, Sendable, Decodable {
        public var name: String?; public var usedGB: Double?; public var totalGB: Double?
        enum K: String, CodingKey { case name, used, total }
        public init(name: String? = nil, usedGB: Double? = nil, totalGB: Double? = nil) { self.name = name; self.usedGB = usedGB; self.totalGB = totalGB }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self); name = lenient(c, .name); usedGB = lenient(c, .used); totalGB = lenient(c, .total)
        }
    }
    public struct Fan: Equatable, Sendable, Decodable {
        public var name: String?; public var rpm: Double?; public var pct: Double?
        enum K: String, CodingKey { case name, rpm, pct }
        public init(name: String? = nil, rpm: Double? = nil, pct: Double? = nil) { self.name = name; self.rpm = rpm; self.pct = pct }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self); name = lenient(c, .name); rpm = lenient(c, .rpm); pct = lenient(c, .pct)
        }
    }
    public struct Network: Equatable, Sendable, Decodable {
        /// Bytes per second.
        public var rxBps: Double?; public var txBps: Double?
        enum K: String, CodingKey { case rxBps, txBps }
        public init(rxBps: Double? = nil, txBps: Double? = nil) { self.rxBps = rxBps; self.txBps = txBps }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self); rxBps = lenient(c, .rxBps); txBps = lenient(c, .txBps)
        }
    }
    public struct App: Equatable, Sendable, Decodable {
        public var name: String?; public var cpu: Double?; public var ramMB: Double?
        enum K: String, CodingKey { case name, cpu, ramMB }
        public init(name: String? = nil, cpu: Double? = nil, ramMB: Double? = nil) { self.name = name; self.cpu = cpu; self.ramMB = ramMB }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self); name = lenient(c, .name); cpu = lenient(c, .cpu); ramMB = lenient(c, .ramMB)
        }
    }
    public struct Game: Equatable, Sendable, Decodable {
        public var game: String?; public var since: Double?; public var fps: Double?
        enum K: String, CodingKey { case game, since, fps }
        public init(game: String? = nil, since: Double? = nil, fps: Double? = nil) { self.game = game; self.since = since; self.fps = fps }
        public init(from d: Decoder) throws {
            let c = try d.container(keyedBy: K.self); game = lenient(c, .game); since = lenient(c, .since); fps = lenient(c, .fps)
        }
    }

    public var ok: Bool?
    public var host: String?
    /// Snapshot time on the PC, milliseconds since 1970.
    public var tsMillis: Double?
    public var cpu: CPU?
    public var gpu: GPU?
    public var ram: RAM?
    public var drives: [Drive]?
    public var fans: [Fan]?
    public var network: Network?
    public var powerWatts: Double?
    public var temps: [String: Double]?
    public var topApps: [App]?
    /// nil game with `gameReported` true means "not gaming"; `gameReported` false means the feed said nothing.
    public var game: Game?
    public var gameReported: Bool

    enum K: String, CodingKey { case ok, host, ts, cpu, gpu, ram, drives, fans, network, power, temps, topApps, game }
    enum PowerK: String, CodingKey { case watts }

    public init(ok: Bool? = true, host: String? = nil, tsMillis: Double? = nil, cpu: CPU? = nil, gpu: GPU? = nil, ram: RAM? = nil,
                drives: [Drive]? = nil, fans: [Fan]? = nil, network: Network? = nil, powerWatts: Double? = nil,
                temps: [String: Double]? = nil, topApps: [App]? = nil, game: Game? = nil, gameReported: Bool = false) {
        self.ok = ok; self.host = host; self.tsMillis = tsMillis; self.cpu = cpu; self.gpu = gpu; self.ram = ram; self.drives = drives
        self.fans = fans; self.network = network; self.powerWatts = powerWatts; self.temps = temps; self.topApps = topApps
        self.game = game; self.gameReported = gameReported || game != nil
    }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        ok = lenient(c, .ok); host = lenient(c, .host); tsMillis = lenient(c, .ts)
        cpu = lenient(c, .cpu); gpu = lenient(c, .gpu); ram = lenient(c, .ram); network = lenient(c, .network)
        drives = Self.list(c, .drives); fans = Self.list(c, .fans); topApps = Self.list(c, .topApps)
        if let p = try? c.nestedContainer(keyedBy: PowerK.self, forKey: .power) { powerWatts = lenient(p, .watts) }
        if let t: [String: Double?] = lenient(c, .temps) { temps = t.compactMapValues { $0 } }
        // Explicit null is "not gaming". Absent, or present but malformed (string, array, number), is unknown.
        if c.contains(.game) {
            if (try? c.decodeNil(forKey: .game)) == true { gameReported = true; game = nil }
            else if let g = try? c.decode(Game.self, forKey: .game) { gameReported = true; game = g }
            else { gameReported = false; game = nil }
        } else { gameReported = false; game = nil }
    }

    /// A list where one bad element is skipped instead of dropping the whole list.
    private static func list<T: Decodable>(_ c: KeyedDecodingContainer<K>, _ k: K) -> [T]? {
        guard var u = try? c.nestedUnkeyedContainer(forKey: k) else { return nil }
        var out: [T] = []
        while !u.isAtEnd {
            if let v = try? u.decode(T.self) { out.append(v) } else { _ = try? u.decode(Skip.self) }
        }
        return out
    }
    private struct Skip: Decodable { init(from d: Decoder) throws {} }

    // MARK: decoding

    private struct Wrapper: Decodable {
        var ok: Bool?; var data: PCHubSnapshot?
        enum K: String, CodingKey { case ok, data }
        init(from d: Decoder) throws { let c = try d.container(keyedBy: K.self); ok = lenient(c, .ok); data = lenient(c, .data) }
    }

    /// Accepts the bare hub shape or `{ok, data: {...}}`. Returns nil for garbage, a non-object, or `ok: false`
    /// (the PC says it is not sharing stats).
    public static func decode(_ data: Data) -> PCHubSnapshot? {
        let dec = JSONDecoder()
        if let w = try? dec.decode(Wrapper.self, from: data), let inner = w.data {
            if w.ok == false || inner.ok == false { return nil }
            var s = inner; if s.ok == nil { s.ok = w.ok }
            return s
        }
        guard let s = try? dec.decode(PCHubSnapshot.self, from: data) else { return nil }
        if s.ok == false { return nil }
        // An object with none of the known sections is not a snapshot.
        if s.cpu == nil && s.gpu == nil && s.ram == nil && s.drives == nil && !s.gameReported && s.tsMillis == nil { return nil }
        return s
    }

    // MARK: mapping

    private static func int(_ v: Double?) -> Int? { v.flatMap { $0.finiteOrNil }.map { Int($0.rounded()) } }

    public var snapshotDate: Date? { tsMillis.flatMap { $0.finiteOrNil }.map { Date(timeIntervalSince1970: $0 / 1000) } }

    /// For the monitor screen and the "PC started gaming" event. Unknown stays nil.
    public func monitorSample() -> MonitorPCSample {
        func kbps(_ bps: Double?) -> Int? { bps.flatMap { $0.finiteOrNil }.map { Int(($0 * 8 / 1000).rounded()) } }
        let apps = topApps?.compactMap { a -> MonitorApp? in
            guard let n = a.name, !n.isEmpty else { return nil }
            return MonitorApp(name: n, percent: Self.int(a.cpu))
        }
        let gaming: Bool? = gameReported ? (game != nil) : nil
        return MonitorPCSample(gpuTemp: Self.int(gpu?.temp ?? temps?["gpu"]), cpuTemp: Self.int(cpu?.temp ?? temps?["cpu"]),
                               gpuLoad: Self.int(gpu?.load), cpuLoad: Self.int(cpu?.load),
                               netDownKbps: kbps(network?.rxBps), netUpKbps: kbps(network?.txBps),
                               topApps: apps, gaming: gaming, game: game?.game, fps: Self.int(game?.fps))
    }

    /// Seconds after which a snapshot counts as "PC offline".
    public static let offlineAfter: TimeInterval = 15

    /// For the idle rows and home tiles. Staleness uses `receivedAt`, the Mac's own clock at the last successful fetch, so a
    /// skewed PC clock cannot make the feed look permanently live or offline. The PC's `ts` is for display only (`snapshotDate`).
    /// Older than 15 s reads "PC offline" through the usual row logic.
    public func dockStats(deviceID: String, name: String, receivedAt: Date, now: Date) -> DockPCStats {
        let link: DockLink = now.timeIntervalSince(receivedAt) > Self.offlineAfter ? .offline : .live
        return DockPCStats(deviceID: deviceID, name: name, link: link, receivedAt: receivedAt,
                           cpuLoad: Self.int(cpu?.load), cpuTemp: Self.int(cpu?.temp ?? temps?["cpu"]),
                           gpuLoad: Self.int(gpu?.load), gpuTemp: Self.int(gpu?.temp ?? temps?["gpu"]),
                           ramUsedGB: ram?.usedGB.flatMap { $0.finiteOrNil }, ramTotalGB: ram?.totalGB.flatMap { $0.finiteOrNil },
                           gaming: gameReported ? (game != nil) : nil)
    }
}
