// Built by Hari - MIT License
import Foundation

/// Hari Signature tokens (hari-signature-starter.html). Hex values only, so the SwiftUI layer builds Colors from them
/// and tests can pin them. `up` and `dn` are the AA-darkened status colours (30 Nov 2026).
public struct SignatureTokens: Equatable, Sendable {
    public var bg, surface, surface2, border, borderStrong, text, muted, accent, accent2, onAccent, up, dn: UInt32

    public static let light = SignatureTokens(bg: 0xeef1fb, surface: 0xffffff, surface2: 0xe1e6f7, border: 0xc9d1ee, borderStrong: 0x8e99c9,
                                              text: 0x141a3a, muted: 0x565f8a, accent: 0x4257b3, accent2: 0xb3593a, onAccent: 0xffffff,
                                              up: 0x0e7a4b, dn: 0xc0362d)
    public static let dark = SignatureTokens(bg: 0x181c3c, surface: 0x20254b, surface2: 0x292f5c, border: 0x363d70, borderStrong: 0x6c75b0,
                                             text: 0xeceefb, muted: 0xa5aace, accent: 0x86b4e8, accent2: 0xe39a78, onAccent: 0x06182a,
                                             up: 0x4fd08a, dn: 0xff7b6e)

    /// Radius and spacing from the starter (--r, --br, --pad, --gap).
    public static let radius = 10.0, buttonRadius = 8.0, padding = 14.0, gap = 12.0
    /// The soft grid that sits behind every screen, always on: cell size and line opacity.
    public static let gridCell = 28.0
    public static let gridLineOpacity = 0.35
}
