// Built by Hari - MIT License
import Foundation

/// CSS-equivalent easing and the looping animations from face.js, as pure functions of time (seconds).
public enum FaceEase {
    /// cubic-bezier(x1, y1, x2, y2) evaluated at progress p (0...1), like CSS timing functions.
    public static func bezier(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double, _ p: Double) -> Double {
        if p <= 0 { return 0 }; if p >= 1 { return 1 }
        func cx(_ t: Double) -> Double { 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t }
        func cy(_ t: Double) -> Double { 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t }
        var lo = 0.0, hi = 1.0, t = p
        for _ in 0..<40 { t = (lo + hi) / 2; if cx(t) < p { lo = t } else { hi = t } }
        return cy(t)
    }
    public static func ease(_ p: Double) -> Double { bezier(0.25, 0.1, 0.25, 1, p) }
    public static func easeInOut(_ p: Double) -> Double { bezier(0.42, 0, 0.58, 1, p) }
    /// steps(n, end)
    public static func steps(_ n: Int, _ p: Double) -> Double { p >= 1 ? 1 : floor(max(0, p) * Double(n)) / Double(n) }
}

public enum FaceMotion {
    static func phase(_ t: Double, period: Double) -> Double { let r = t.truncatingRemainder(dividingBy: period); return (r < 0 ? r + period : r) / period }
    static func lerp(_ a: Double, _ b: Double, _ k: Double) -> Double { a + (b - a) * k }

    /// Blink (each eye, scaleY about its own centre): 5.2 s loop; 1.0 until 93%, 0.08 at 96%, 1.0 at 100%.
    /// Pixel style uses steps(2) inside each segment (a 2-step blink).
    public static func blink(_ t: Double, pixel: Bool = false) -> Double {
        let p = phase(t, period: 5.2)
        let shape: (Double) -> Double = { pixel ? FaceEase.steps(2, $0) : FaceEase.ease($0) }
        if p < 0.93 { return 1 }
        if p < 0.96 { return lerp(1, 0.08, shape((p - 0.93) / 0.03)) }
        return lerp(0.08, 1, shape((p - 0.96) / 0.04))
    }

    static let driftPoints: [(Double, Double)] = [(0, 0), (4, -2), (-3, 2.5), (-4, -1.5), (0, 0)]
    /// Drift (eye pair together): 11 s ease-in-out loop through (0,0) (4,-2) (-3,2.5) (-4,-1.5) (0,0) at 0/25/50/75/100%.
    public static func drift(_ t: Double) -> (x: Double, y: Double) {
        let p = phase(t, period: 11) * 4
        let i = min(3, Int(p)), k = FaceEase.easeInOut(p - Double(i))
        return (lerp(driftPoints[i].0, driftPoints[i + 1].0, k), lerp(driftPoints[i].1, driftPoints[i + 1].1, k))
    }

    public static func barPeriod(_ i: Int) -> Double { 0.90 + Double((i * 7) % 11) * 0.06 }
    public static func barDelay(_ i: Int) -> Double { -Double((i * 5) % 9) * 0.11 }
    /// Waveform bar i: scaleY 0.3 -> 1 -> 0.3 over its own period, ease-in-out, with a negative phase offset.
    public static func bar(_ i: Int, _ t: Double) -> Double {
        let p = phase(t - barDelay(i), period: barPeriod(i))
        return p < 0.5 ? lerp(0.3, 1, FaceEase.easeInOut(p * 2)) : lerp(1, 0.3, FaceEase.easeInOut((p - 0.5) * 2))
    }

    /// Thinking dot i (0...2): opacity 0.3 -> 1 (at 40%) -> 0.3 over 1.2 s, delays 0 / 0.2 / 0.4 s.
    public static func dot(_ i: Int, _ t: Double) -> Double {
        let p = phase(t - Double(i) * 0.2, period: 1.2)
        return p < 0.4 ? lerp(0.3, 1, FaceEase.easeInOut(p / 0.4)) : lerp(1, 0.3, FaceEase.easeInOut((p - 0.4) / 0.6))
    }

    /// Sleep "z": 4 s ease-in-out; y 0 -> -5 -> 0 and opacity 0.35 -> 0.8 -> 0.35.
    public static func zz(_ t: Double) -> (dy: Double, opacity: Double) {
        let p = phase(t, period: 4)
        let k = FaceEase.easeInOut(p < 0.5 ? p * 2 : (1 - p) * 2)
        return (lerp(0, -5, k), lerp(0.35, 0.8, k))
    }

    /// Hologram flicker over a 6 s cycle, stepped: 1.0, then dips 0.82 / 1 / 0.9 starting at 97% / 98% / 99%.
    public static func flicker(_ t: Double) -> Double {
        let p = phase(t, period: 6)
        if p >= 0.99 { return 0.9 }; if p >= 0.98 { return 1 }; if p >= 0.97 { return 0.82 }
        return 1
    }
}
