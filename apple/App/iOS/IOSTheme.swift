// Built by Hari - MIT License
#if os(iOS)
import SwiftUI
import HariAIAppModel

/// Hari Signature status colours (`--up`, `--dn`, AA-darkened) and the always-on soft grid, built from the tested tokens.
enum IOSPalette {
    static let up = Color(light: SignatureTokens.light.up, dark: SignatureTokens.dark.up)
    static let dn = Color(light: SignatureTokens.light.dn, dark: SignatureTokens.dark.dn)
    static let strongBorder = Color(light: SignatureTokens.light.borderStrong, dark: SignatureTokens.dark.borderStrong)

    static func color(_ level: TempLevel) -> Color {
        switch level {
        case .ok: return up
        case .warm: return Signature.coral
        case .hot: return dn
        case .unknown: return Signature.text
        }
    }
}

/// Soft haze plus the faint grid, drawn once with Canvas (no images, nothing cached). Always on, like the web theme.
struct SoftGridBackground: View {
    var body: some View {
        ZStack {
            SignatureBackground()
            Canvas { ctx, size in
                let cell = CGFloat(SignatureTokens.gridCell)
                var path = Path()
                var x: CGFloat = 0
                while x <= size.width { path.move(to: CGPoint(x: x, y: 0)); path.addLine(to: CGPoint(x: x, y: size.height)); x += cell }
                var y: CGFloat = 0
                while y <= size.height { path.move(to: CGPoint(x: 0, y: y)); path.addLine(to: CGPoint(x: size.width, y: y)); y += cell }
                ctx.stroke(path, with: .color(Signature.border.opacity(SignatureTokens.gridLineOpacity)), lineWidth: 0.5)
            }
            .ignoresSafeArea()
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

/// A titled card used by every screen.
struct IOSCard<Content: View>: View {
    var title: String?
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title { Text(title).font(.system(size: 13, weight: .semibold)).foregroundColor(Signature.muted) }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(CGFloat(SignatureTokens.padding))
        .signatureCard()
    }
}

/// Every screen sits on the grid and scrolls; lists are lazy.
struct IOSScreen<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content
    var body: some View {
        ZStack {
            SoftGridBackground()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: CGFloat(SignatureTokens.gap)) { content }
                    .padding(16)
            }
        }
        .foregroundColor(Signature.text)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}
#endif
