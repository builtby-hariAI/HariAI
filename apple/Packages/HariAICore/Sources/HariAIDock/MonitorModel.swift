// Built by Hari - MIT License
import Foundation
import HariAICore

// PC + Mac monitor screen logic. Pure Swift; HariAIDockUI.MonitorScreen only draws MonitorFrame.
//
// What the PC stats feed (StatsMessages `stats`, schema v1) already has: cpu load/temp, gpu load/temp, vram, ram,
// fans, gaming, game (name, opt-in). It does NOT have, so the monitor shows a dash until PC Manager adds them:
//   - network down/up (e.g. "net": {"down_kbps","up_kbps"})
//   - top 3 apps by CPU or GPU (e.g. "top": [{"name","cpu"}] x3)
//   - FPS of the running game (e.g. "fps")
// Mac sensors: PC Manager's Mac app already reads sensors; implement `MacSensorsProvider` as a thin adapter over that
// reader (same SMC/IOKit calls), and pass it to MonitorModel. Until then DockMacStats-like data is unavailable: dashes.

public enum MonitorText { public static let dash = "\u{2014}" }

public enum TempWarnLevel: Int, CaseIterable, Sendable, Codable { case c85 = 85, c90 = 90 }
public enum DriveFullLevel: Int, CaseIterable, Sendable, Codable { case p80 = 80, p90 = 90, p95 = 95 }

/// Selectable thresholds and the auto-switch switch. The settings worker owns the UI that edits this.
public struct MonitorOptions: Equatable, Sendable, Codable {
    public var tempWarn: TempWarnLevel
    public var driveFull: DriveFullLevel
    /// Switch to the monitor screen when the PC starts gaming.
    public var autoSwitchOnGaming: Bool
    public init(tempWarn: TempWarnLevel = .c85, driveFull: DriveFullLevel = .p90, autoSwitchOnGaming: Bool = true) {
        self.tempWarn = tempWarn; self.driveFull = driveFull; self.autoSwitchOnGaming = autoSwitchOnGaming
    }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        tempWarn = (try? c.decodeIfPresent(TempWarnLevel.self, forKey: .tempWarn)) ?? .c85
        driveFull = (try? c.decodeIfPresent(DriveFullLevel.self, forKey: .driveFull)) ?? .p90
        autoSwitchOnGaming = (try? c.decodeIfPresent(Bool.self, forKey: .autoSwitchOnGaming)) ?? true
    }
    private enum Keys: String, CodingKey { case tempWarn, driveFull, autoSwitchOnGaming }
}

public struct MonitorApp: Equatable, Sendable { public var name: String; public var percent: Int?
    public init(name: String, percent: Int? = nil) { self.name = name; self.percent = percent } }

/// One PC reading. All Optional: nil = unknown (shown as a dash, never 0).
public struct MonitorPCSample: Equatable, Sendable {
    public var gpuTemp, cpuTemp, gpuLoad, cpuLoad: Int?
    public var netDownKbps, netUpKbps: Int?     // not in the feed yet
    public var topApps: [MonitorApp]?           // not in the feed yet
    public var gaming: Bool?
    public var game: String?
    public var fps: Int?                        // not in the feed yet
    public init(gpuTemp: Int? = nil, cpuTemp: Int? = nil, gpuLoad: Int? = nil, cpuLoad: Int? = nil,
                netDownKbps: Int? = nil, netUpKbps: Int? = nil, topApps: [MonitorApp]? = nil,
                gaming: Bool? = nil, game: String? = nil, fps: Int? = nil) {
        self.gpuTemp = gpuTemp; self.cpuTemp = cpuTemp; self.gpuLoad = gpuLoad; self.cpuLoad = cpuLoad
        self.netDownKbps = netDownKbps; self.netUpKbps = netUpKbps; self.topApps = topApps
        self.gaming = gaming; self.game = game; self.fps = fps
    }
    /// From the real feed; fields the feed lacks stay nil.
    public init(_ s: PeerStats) {
        self.init(gpuTemp: s.gpuTemp, cpuTemp: s.cpuTemp, gpuLoad: s.gpuLoad, cpuLoad: s.cpuLoad, gaming: s.gaming, game: s.game)
    }
}

public enum MemoryPressure: String, Sendable, Equatable { case normal, warning, critical }
public struct MacDrive: Equatable, Sendable { public var name: String; public var usedFraction: Double
    public init(name: String, usedFraction: Double) { self.name = name; self.usedFraction = usedFraction } }
public struct MacFan: Equatable, Sendable { public var name: String; public var rpm: Int; public var maxRPM: Int?
    public init(name: String, rpm: Int, maxRPM: Int? = nil) { self.name = name; self.rpm = rpm; self.maxRPM = maxRPM }
    public var percent: Int? { maxRPM.flatMap { $0 > 0 ? min(100, rpm * 100 / $0) : nil } } }

public struct MacSensors: Equatable, Sendable {
    public var cpuLoad: Int?, cpuTemp: Int?
    public var memoryPressure: MemoryPressure?
    public var watts: Double?
    public var drives: [MacDrive]
    public var fans: [MacFan]
    public init(cpuLoad: Int? = nil, cpuTemp: Int? = nil, memoryPressure: MemoryPressure? = nil, watts: Double? = nil,
                drives: [MacDrive] = [], fans: [MacFan] = []) {
        self.cpuLoad = cpuLoad; self.cpuTemp = cpuTemp; self.memoryPressure = memoryPressure; self.watts = watts
        self.drives = drives; self.fans = fans
    }
}

public protocol MacSensorsProvider: Sendable { func macSensors() -> MacSensors? }

public enum MonitorMetric: String, CaseIterable, Sendable {
    case pcGPUTemp, pcCPUTemp, pcGPULoad, pcCPULoad, pcNetDown, pcNetUp, macCPU, macTemp, macWatts
}

public enum MonitorWarning: Equatable, Sendable {
    case pcGPUHot(Int), pcCPUHot(Int), macHot(Int), driveFull(name: String, percent: Int)
    public var text: String {
        switch self {
        case .pcGPUHot(let t): return "PC GPU \(t) \u{00B0}C"
        case .pcCPUHot(let t): return "PC CPU \(t) \u{00B0}C"
        case .macHot(let t): return "Mac \(t) \u{00B0}C"
        case .driveFull(let n, let p): return "\(n) \(p)% full"
        }
    }
}

public enum MonitorThresholds {
    public static func warnings(pc: MonitorPCSample?, mac: MacSensors?, options: MonitorOptions) -> [MonitorWarning] {
        var w: [MonitorWarning] = []
        let limit = options.tempWarn.rawValue
        if let t = pc?.gpuTemp, t >= limit { w.append(.pcGPUHot(t)) }
        if let t = pc?.cpuTemp, t >= limit { w.append(.pcCPUHot(t)) }
        if let t = mac?.cpuTemp, t >= limit { w.append(.macHot(t)) }
        for d in mac?.drives ?? [] {
            let p = Int((d.usedFraction * 100).rounded())
            if p >= options.driveFull.rawValue { w.append(.driveFull(name: d.name, percent: p)) }
        }
        return w
    }
}

public enum MonitorEvent: Equatable, Sendable { case pcStartedGaming(game: String?) }

/// Fires once when gaming goes false/unknown -> true. Does not fire again until gaming was seen false or unknown.
public struct MonitorAutoSwitch: Sendable {
    private var wasGaming = false
    public init() {}
    public mutating func update(gaming: Bool?, game: String?, enabled: Bool) -> MonitorEvent? {
        let now = gaming == true
        defer { wasGaming = now }
        return (now && !wasGaming && enabled) ? .pcStartedGaming(game: game) : nil
    }
}

public struct MonitorChart: Equatable, Sendable {
    public var title: String
    public var points: [SeriesPoint]
    public var minValue: Double, maxValue: Double   // of the data; equal when empty or flat
    public var latestText: String                   // dash when no data
}

public struct MonitorFanRow: Equatable, Sendable { public var name: String; public var rpmText: String; public var fraction: Double? }

/// Everything the view draws, already worded.
public struct MonitorFrame: Equatable, Sendable {
    public var range: MonitorRange
    public var banner: String?                // "Elden Ring · GPU 71 °C · 144 FPS" while gaming
    public var warnings: [String]
    public var pcLines: [String]              // GPU, CPU, network, top apps
    public var macLines: [String]             // CPU + temp, memory, watts, drives
    public var fans: [MonitorFanRow]
    public var charts: [MonitorChart]
}

public final class MonitorModel: @unchecked Sendable {
    private let lock = NSLock()
    private var series: [MonitorMetric: TieredSeries] = [:]
    private var pc: MonitorPCSample?
    private var mac: MacSensors?
    private var autoSwitch = MonitorAutoSwitch()
    private let macProvider: MacSensorsProvider?
    public var options: MonitorOptions { get { lock.lock(); defer { lock.unlock() }; return _options }
                                         set { lock.lock(); _options = newValue; lock.unlock() } }
    private var _options: MonitorOptions

    public init(options: MonitorOptions = MonitorOptions(), mac: MacSensorsProvider? = nil) { _options = options; macProvider = mac }

    /// Feed a PC reading. Returns events for the screen router (for example switch to the monitor).
    @discardableResult
    public func ingestPC(_ s: MonitorPCSample, now: Date) -> [MonitorEvent] {
        lock.lock(); defer { lock.unlock() }
        pc = s
        let t = now.timeIntervalSince1970
        func rec(_ m: MonitorMetric, _ v: Int?) { if let v { series[m, default: TieredSeries()].add(t: t, v: Double(v)) } }
        rec(.pcGPUTemp, s.gpuTemp); rec(.pcCPUTemp, s.cpuTemp); rec(.pcGPULoad, s.gpuLoad); rec(.pcCPULoad, s.cpuLoad)
        rec(.pcNetDown, s.netDownKbps); rec(.pcNetUp, s.netUpKbps)
        return autoSwitch.update(gaming: s.gaming, game: s.game, enabled: _options.autoSwitchOnGaming).map { [$0] } ?? []
    }

    /// The PC went offline or the feed ended: forget its latest numbers (history stays) and re-arm auto-switch.
    public func pcLost() {
        lock.lock(); pc = nil; _ = autoSwitch.update(gaming: nil, game: nil, enabled: false); lock.unlock()
    }

    /// Read the Mac sensors (call about once a second).
    public func pollMac(now: Date) {
        let m = macProvider?.macSensors()
        lock.lock(); defer { lock.unlock() }
        mac = m
        guard let m else { return }
        let t = now.timeIntervalSince1970
        func rec(_ k: MonitorMetric, _ v: Double?) { if let v { series[k, default: TieredSeries()].add(t: t, v: v) } }
        rec(.macCPU, m.cpuLoad.map(Double.init)); rec(.macTemp, m.cpuTemp.map(Double.init)); rec(.macWatts, m.watts)
    }

    public func warnings() -> [MonitorWarning] {
        lock.lock(); defer { lock.unlock() }
        return MonitorThresholds.warnings(pc: pc, mac: mac, options: _options)
    }

    public func points(_ m: MonitorMetric, range: MonitorRange, now: Date, maxPoints: Int = 120) -> [SeriesPoint] {
        lock.lock(); defer { lock.unlock() }
        return series[m]?.points(range, now: now.timeIntervalSince1970, maxPoints: maxPoints) ?? []
    }

    public func frame(range: MonitorRange, now: Date, maxPoints: Int = 120) -> MonitorFrame {
        lock.lock(); defer { lock.unlock() }
        let d = MonitorText.dash
        func n(_ v: Int?, _ unit: String) -> String { v.map { "\($0)\(unit)" } ?? d }
        func kbps(_ v: Int?) -> String { v.map { $0 >= 1000 ? String(format: "%.1f Mbps", Double($0) / 1000) : "\($0) kbps" } ?? d }
        func chart(_ m: MonitorMetric, _ title: String, _ unit: String) -> MonitorChart {
            let p = series[m]?.points(range, now: now.timeIntervalSince1970, maxPoints: maxPoints) ?? []
            let vs = p.map(\.v)
            return MonitorChart(title: title, points: p, minValue: vs.min() ?? 0, maxValue: vs.max() ?? 0,
                                latestText: p.last.map { String(format: "%.0f", $0.v) + unit } ?? d)
        }
        var banner: String?
        if let pc, pc.gaming == true {
            banner = [pc.game ?? d, "GPU " + n(pc.gpuTemp, " \u{00B0}C"), pc.fps.map { "\($0) FPS" } ?? "FPS \(d)"].joined(separator: " \u{00B7} ")
        }
        let apps = (pc?.topApps ?? []).prefix(3).map { $0.name + ($0.percent.map { " \($0)%" } ?? "") }
        let pcLines = ["GPU \(n(pc?.gpuTemp, " \u{00B0}C")) \u{00B7} \(n(pc?.gpuLoad, "%"))",
                       "CPU \(n(pc?.cpuTemp, " \u{00B0}C")) \u{00B7} \(n(pc?.cpuLoad, "%"))",
                       "Net \u{2193} \(kbps(pc?.netDownKbps)) \u{2191} \(kbps(pc?.netUpKbps))",
                       "Top " + (apps.isEmpty ? d : apps.joined(separator: ", "))]
        let mem = mac?.memoryPressure?.rawValue.capitalized ?? d
        var macLines = ["CPU \(n(mac?.cpuLoad, "%")) \u{00B7} \(n(mac?.cpuTemp, " \u{00B0}C"))",
                        "Memory \(mem)",
                        "Power " + (mac?.watts.map { String(format: "%.1f W", $0) } ?? d)]
        if let drives = mac?.drives { macLines += drives.map { "\($0.name) \(Int(($0.usedFraction * 100).rounded()))%" } }
        let fans = (mac?.fans ?? []).map {
            MonitorFanRow(name: $0.name, rpmText: "\($0.rpm) RPM", fraction: $0.percent.map { Double($0) / 100 })
        }
        return MonitorFrame(range: range, banner: banner,
                            warnings: MonitorThresholds.warnings(pc: pc, mac: mac, options: _options).map(\.text),
                            pcLines: pcLines, macLines: macLines, fans: fans,
                            charts: [chart(.pcGPUTemp, "PC GPU \u{00B0}C", " \u{00B0}C"), chart(.pcCPUTemp, "PC CPU \u{00B0}C", " \u{00B0}C"),
                                     chart(.pcGPULoad, "PC GPU %", "%"), chart(.macCPU, "Mac CPU %", "%"),
                                     chart(.macTemp, "Mac \u{00B0}C", " \u{00B0}C"), chart(.macWatts, "Mac W", " W")])
    }
}
