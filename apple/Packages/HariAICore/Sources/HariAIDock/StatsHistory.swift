// Built by Hari - MIT License
import Foundation

/// Fixed-capacity ring buffer. Oldest element is dropped when full, so memory is bounded.
public struct RingBuffer<Element: Sendable>: Sendable {
    public let capacity: Int
    private var storage: [Element] = []
    private var head = 0
    public init(capacity: Int) { self.capacity = max(1, capacity); storage.reserveCapacity(self.capacity) }
    public var count: Int { storage.count }
    public mutating func append(_ e: Element) {
        if storage.count < capacity { storage.append(e) } else { storage[head] = e; head = (head + 1) % capacity }
    }
    /// Oldest first.
    public var elements: [Element] { storage.count < capacity ? storage : Array(storage[head...] + storage[..<head]) }
}

public enum MonitorRange: String, CaseIterable, Sendable, Equatable {
    case tenMinutes, oneHour, twentyFourHours
    public var seconds: TimeInterval {
        switch self { case .tenMinutes: return 600; case .oneHour: return 3600; case .twentyFourHours: return 86400 }
    }
    public var label: String {
        switch self { case .tenMinutes: return "10 min"; case .oneHour: return "1 h"; case .twentyFourHours: return "24 h" }
    }
}

public struct SeriesPoint: Equatable, Sendable { public var t: TimeInterval; public var v: Double }

/// One metric over time in three resolutions: 1 s buckets for 10 min (600), 30 s for 1 h (120), 5 min for 24 h (288).
/// 1008 points per metric at most. Samples inside one bucket are averaged. Unknown values are never added (a gap, not a 0).
public struct TieredSeries: Sendable {
    struct Tier: Sendable {
        let width: TimeInterval
        var ring: RingBuffer<SeriesPoint>
        var bucket: Int64?
        var sum = 0.0, count = 0
        init(width: TimeInterval, capacity: Int) { self.width = width; ring = RingBuffer(capacity: capacity) }

        mutating func add(t: TimeInterval, v: Double) {
            let b = Int64((t / width).rounded(.down))
            if let cur = bucket, cur != b { flush() }
            bucket = b; sum += v; count += 1
        }
        mutating func flush() {
            if let cur = bucket, count > 0 { ring.append(SeriesPoint(t: Double(cur) * width, v: sum / Double(count))) }
            bucket = nil; sum = 0; count = 0
        }
        /// Finished buckets plus the one still filling.
        var points: [SeriesPoint] {
            var p = ring.elements
            if let cur = bucket, count > 0 { p.append(SeriesPoint(t: Double(cur) * width, v: sum / Double(count))) }
            return p
        }
    }

    var tiers: [Tier] = [Tier(width: 1, capacity: 600), Tier(width: 30, capacity: 120), Tier(width: 300, capacity: 288)]
    public init() {}

    public mutating func add(t: TimeInterval, v: Double) {
        guard v.isFinite, t.isFinite else { return }
        for i in tiers.indices { tiers[i].add(t: t, v: v) }
    }

    public var totalStoredPoints: Int { tiers.reduce(0) { $0 + $1.points.count } }

    /// Points for a range ending at `now`, at most `maxPoints` (downsampled by averaging equal time slots).
    public func points(_ range: MonitorRange, now: TimeInterval, maxPoints: Int = 120) -> [SeriesPoint] {
        let tier: Tier
        switch range { case .tenMinutes: tier = tiers[0]; case .oneHour: tier = tiers[1]; case .twentyFourHours: tier = tiers[2] }
        let from = now - range.seconds
        let raw = tier.points.filter { $0.t >= from - tier.width && $0.t <= now }
        return Downsample.average(raw, from: from, to: now, maxPoints: maxPoints)
    }
}

public enum Downsample {
    /// Splits [from, to] into at most `maxPoints` equal slots and averages the points in each. Empty slots are skipped (gaps stay gaps).
    public static func average(_ pts: [SeriesPoint], from: TimeInterval, to: TimeInterval, maxPoints: Int) -> [SeriesPoint] {
        guard maxPoints > 0, to > from else { return [] }
        if pts.count <= maxPoints { return pts }
        let slot = (to - from) / Double(maxPoints)
        var sums = [Double](repeating: 0, count: maxPoints), counts = [Int](repeating: 0, count: maxPoints)
        for p in pts {
            let i = min(maxPoints - 1, max(0, Int(((p.t - from) / slot).rounded(.down))))
            sums[i] += p.v; counts[i] += 1
        }
        return (0..<maxPoints).compactMap { i in
            counts[i] > 0 ? SeriesPoint(t: from + (Double(i) + 0.5) * slot, v: sums[i] / Double(counts[i])) : nil
        }
    }
}
