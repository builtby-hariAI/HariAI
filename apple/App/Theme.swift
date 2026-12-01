// Built by Hari - MIT License
import SwiftUI
import HariAICore
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Hari Signature theme (same tokens as hari-app-kit packages/ui/theme/hari-signature.css):
/// light "Shore mist", dark "Dusk indigo". Follows the system setting.
enum Signature {
    static let bg = Color(light: 0xeef1fb, dark: 0x181c3c)
    static let surface = Color(light: 0xffffff, dark: 0x20254b)
    static let surface2 = Color(light: 0xe1e6f7, dark: 0x292f5c)
    static let border = Color(light: 0xc9d1ee, dark: 0x363d70)
    static let text = Color(light: 0x141a3a, dark: 0xeceefb)
    static let muted = Color(light: 0x565f8a, dark: 0xa5aace)
    static let accent = Color(light: 0x4257b3, dark: 0x86b4e8)
    static let coral = Color(light: 0xb3593a, dark: 0xe39a78)
    static let onAccent = Color(light: 0xffffff, dark: 0x06182a)
    static let good = Color(light: 0x16915a, dark: 0x4fd08a)
    static let bad = Color(light: 0xd5433a, dark: 0xff7b6e)

    static let radius: CGFloat = 10

    static func color(for route: RouteTarget?) -> Color {
        switch route {
        case .cloud: return coral
        case .home: return good
        case .local, .none: return accent
        }
    }
}

extension Color {
    init(light: UInt32, dark: UInt32) {
        #if canImport(UIKit)
        self = Color(UIColor { trait in
            trait.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light)
        })
        #else
        self = Color(NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(hex: dark) : NSColor(hex: light)
        })
        #endif
    }
}

#if canImport(UIKit)
private extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
}
#else
private extension NSColor {
    convenience init(hex: UInt32) {
        self.init(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
}
#endif

/// Soft two-glow haze behind everything, like the web theme.
struct SignatureBackground: View {
    var body: some View {
        ZStack {
            Signature.bg
            RadialGradient(colors: [Color(light: 0x4b5daa, dark: 0x4b5daa).opacity(0.30), .clear],
                           center: .topTrailing, startRadius: 0, endRadius: 520)
            RadialGradient(colors: [Signature.accent.opacity(0.22), .clear],
                           center: .bottomLeading, startRadius: 0, endRadius: 480)
        }
        .ignoresSafeArea()
    }
}

struct CardStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(Signature.surface)
            .overlay(RoundedRectangle(cornerRadius: Signature.radius).stroke(Signature.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: Signature.radius))
    }
}

extension View {
    func signatureCard() -> some View { modifier(CardStyle()) }
}

struct PrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.custom("Inter", size: 14, relativeTo: .body).weight(.semibold))
            .padding(.horizontal, 14).padding(.vertical, 8)
            .foregroundColor(Signature.onAccent)
            .background(Signature.accent.opacity(configuration.isPressed ? 0.8 : 1))
            .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

struct QuietButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.custom("Inter", size: 13, relativeTo: .callout).weight(.semibold))
            .padding(.horizontal, 12).padding(.vertical, 6)
            .foregroundColor(Signature.text)
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Signature.border, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
