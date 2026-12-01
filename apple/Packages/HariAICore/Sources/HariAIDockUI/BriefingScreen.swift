// Built by Hari - MIT License
#if canImport(SwiftUI)
import SwiftUI
import HariAIDock

// Blind view (written without a compiler; design will change). Draws a BriefingFrame only: text from the model,
// colours and spacing from DockTheme. 2x2 cards sized for 1280x720, no scrolling, no tap-only controls.
// TODO(route): the Mac registers this screen in DockRootView where the other screens are routed.
public struct BriefingScreen: View {
    let frame: BriefingFrame
    private let t = DockTheme.current
    public init(frame: BriefingFrame) { self.frame = frame }

    public var body: some View {
        VStack(alignment: .leading, spacing: t.columnSpacing) {
            Text(frame.title).font(t.font(28, t.alertWeight)).foregroundColor(t.text)
            VStack(spacing: t.columnSpacing) {
                HStack(alignment: .top, spacing: t.columnSpacing) { cardView(at: 0); cardView(at: 1) }
                HStack(alignment: .top, spacing: t.columnSpacing) { cardView(at: 2); cardView(at: 3) }
            }
        }.padding(t.columnSpacing)
    }

    @ViewBuilder private func cardView(at index: Int) -> some View {
        if index < frame.cards.count {
            let c = frame.cards[index]
            card(c.title) {
                if let e = c.emptyText { Text(e).font(t.font(18, t.bodyWeight)).foregroundColor(t.muted) }
                ForEach(Array(c.rows.enumerated()), id: \.offset) { _, r in
                    HStack {
                        Text(r.label).font(t.font(20, t.captionWeight)).foregroundColor(t.text).lineLimit(1)
                        Spacer(minLength: t.columnSpacing)
                        if !r.value.isEmpty {
                            Text(r.value).font(t.font(18, t.bodyWeight)).foregroundColor(t.muted).lineLimit(1)
                        }
                    }
                }
                if let more = c.moreText { Text(more).font(t.font(16, t.captionWeight)).foregroundColor(t.accent) }
            }
        } else {
            Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func card<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: t.columnSpacing) {
            Text(title).font(t.font(16, t.captionWeight)).foregroundColor(t.accent)
            content()
            Spacer(minLength: 0)
        }
        .padding(t.columnSpacing)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(t.surface.cornerRadius(t.cornerRadius))
    }
}
#endif
