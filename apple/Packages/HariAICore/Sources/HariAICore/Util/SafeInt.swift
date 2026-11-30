// Built by Hari - MIT License
import Foundation

/// The one way to turn a Double into an Int when the Double came from a peer, a model or a file.
/// `Int(Double)` traps on NaN, infinity and anything outside Int's range; these never do.
public enum SafeInt {
    /// The whole number `d` when it is finite, has no fraction and lies in `range`; otherwise nil.
    public static func exact(_ d: Double, in range: ClosedRange<Int> = Int(Int32.min)...Int(Int32.max)) -> Int? {
        guard d.isFinite, d == d.rounded(.towardZero), let i = Int(exactly: d), range.contains(i) else { return nil }
        return i
    }

    /// `d` rounded (default: to nearest) and clamped into `range`; NaN becomes `fallback`. Never traps.
    public static func clamped(_ d: Double, in range: ClosedRange<Int>, rule: FloatingPointRoundingRule = .toNearestOrAwayFromZero, fallback: Int = 0) -> Int {
        guard !d.isNaN else { return min(max(fallback, range.lowerBound), range.upperBound) }
        let r = d.rounded(rule)
        if r <= Double(range.lowerBound) { return range.lowerBound }
        if r >= Double(range.upperBound) { return range.upperBound }
        return Int(r)
    }
}
