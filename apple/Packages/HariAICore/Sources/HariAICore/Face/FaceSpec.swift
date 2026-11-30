// Built by Hari - MIT License
import Foundation

/// Geometry and colours from SWIFT-PORT.md (240 x 180 space). Pure data, tested on Windows.
public enum FaceSpec {
    public static let width = 240.0, height = 180.0
    public static let leftEye = (x: 86.0, y: 76.0), rightEye = (x: 154.0, y: 76.0), center = (x: 120.0, y: 76.0)

    // minimal / hologram pill
    public static let pill = (w: 26.0, h: 34.0, radius: 13.0)
    // pixel
    public static let pixel = (w: 24.0, h: 32.0, highlight: 8.0, highlightOpacity: 0.55)
    // metallic
    public static let plate = (x: 14.0, y: 8.0, w: 212.0, h: 164.0, radius: 36.0, edgeWidth: 2.0)
    public static let screws: [(x: Double, y: Double)] = [(30, 24), (210, 24), (30, 156), (210, 156)]
    public static let screwRadius = 3.0
    public static let metalEye = (dark: 0xFF0E1330 as UInt32, darkRadius: 19.0, ringWidth: 3.0, irisRadius: 12.0,
                                  highlightRadius: 3.5, highlightDX: -4.0, highlightDY: -5.0, highlightOpacity: 0.75)
    // hologram
    public static let holoStroke = 2.0, holoStrokeOpacity = 0.9
    public static let scanOffsets: [Double] = [-9, -3, 3, 9]
    public static let scanHalfWidth = 11.0, scanWidth = 1.0, scanOpacity = 0.35
    // glow radii
    public static let eyeGlow = 6.0, ringGlow = 5.0, holoGlow = 4.0
    // ring
    public static let ringRadius = 64.0, ringWidth = 3.0
    // waveform
    public static let bars = 21, barWidth = 3.0, barHeight = 32.0, barRadius = 1.5, barTop = 116.0, barSpacing = 6.0, waveCenterY = 132.0
    public static func barX(_ i: Int) -> Double { 120 + Double(i - 10) * barSpacing }
    // thinking dots
    public static let dotRadius = 3.5
    public static let dots: [(x: Double, y: Double)] = [(108, 132), (120, 132), (132, 132)]
    // sleep "z"
    public static let zBig = (size: 16.0, x: 176.0, y: 54.0), zSmall = (size: 12.0, x: 188.0, y: 40.0)

    public struct RGB: Equatable, Sendable {
        public let r: Double, g: Double, b: Double
        public init(hex: UInt32) { r = Double((hex >> 16) & 255) / 255; g = Double((hex >> 8) & 255) / 255; b = Double(hex & 255) / 255 }
        public var hex: UInt32 { (UInt32((r * 255).rounded()) << 16) | (UInt32((g * 255).rounded()) << 8) | UInt32((b * 255).rounded()) }
    }

    /// Brain colour `c`: cloud coral, local blue, home green.
    public static func brainColor(_ b: FaceBrain, dark: Bool) -> RGB {
        switch (b, dark) {
        case (.cloud, false): return RGB(hex: 0xD9573A); case (.cloud, true): return RGB(hex: 0xFF8A6B)
        case (.local, false): return RGB(hex: 0x4257B3); case (.local, true): return RGB(hex: 0x86B4E8)
        case (.home, false): return RGB(hex: 0x16915A); case (.home, true): return RGB(hex: 0x4FD08A)
        }
    }
    public static func plateColor(dark: Bool) -> RGB { RGB(hex: dark ? 0x292F5C : 0xE1E6F7) }
    public static func edgeColor(dark: Bool) -> RGB { RGB(hex: dark ? 0x363D70 : 0xC9D1EE) }
}
