// Built by Hari - MIT License
#if canImport(SwiftUI)
import SwiftUI
import HariAIDock

/// The only place the dock skin decides how things look: colours, fonts, weights, spacing, radii, grid, haze, frame rates, icons.
/// When the design changes, change this file. Views read from it and contain no literals.
/// Text sizes come from the layout (DockPlacement.fontSize), not from here. Words live in DockStrings.
struct DockTheme {
    static let current = DockTheme()

    // Colours (Hari Signature, dark tokens only).
    var background = Color(hex: 0x181c3c)
    var nightBackground = Color.black
    var surface = Color(hex: 0x20254b)
    var text = Color(hex: 0xeceefb)
    var muted = Color(hex: 0xa5aace)
    var accent = Color(hex: 0x86b4e8)
    var warning = Color(hex: 0xe39a78)
    var good = Color(hex: 0x4fd08a)
    var bad = Color(hex: 0xff7b6e)
    var dimmedOpacity = 0.6

    // Type.
    var fontName = "Inter"          // falls back to the system font when not installed
    var clockWeight = Font.Weight.semibold
    var nightClockWeight = Font.Weight.light
    var bodyWeight = Font.Weight.regular
    var captionWeight = Font.Weight.medium
    var alertWeight = Font.Weight.bold

    // Spacing and shape.
    var columnSpacing: CGFloat = 12
    var cornerRadius: CGFloat = 10

    // Background.
    var gridCell: CGFloat = 26
    var gridLineWidth: CGFloat = 1
    var gridOpacity = 0.06
    var hazeTopLeading = 0.16
    var hazeBottomTrailing = 0.10
    var hazeRadiusTop: CGFloat = 520
    var hazeRadiusBottom: CGFloat = 480

    // Motion.
    var activeFaceFPS = 30.0

    // Icons (SF Symbol names), unused until the design asks for them.
    var iconGame = "gamecontroller"
    var iconPaused = "pause.fill"

    func font(_ size: Double, _ weight: Font.Weight) -> Font { .custom(fontName, size: size).weight(weight) }

    func color(_ tone: DockTone) -> Color {
        switch tone {
        case .primary: return text
        case .muted: return muted
        case .accent: return accent
        case .warning: return warning
        case .dimmed: return muted.opacity(dimmedOpacity)
        }
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255, blue: Double(hex & 0xff) / 255, opacity: 1)
    }
}
#endif
