// Built by Hari - MIT License
#if canImport(SwiftUI)
import SwiftUI
import HariAIDock

// Blind view (written without a compiler; design will change). Draws a FreeModeFrame only: text from the model,
// colours and spacing from DockTheme. 2x2 cards sized for 1280x720, no scrolling; sections switched off are skipped.
// TODO(route): the Mac registers this screen in DockRootView where the other screens are routed.
public struct FreeModeScreen: View {
    let frame: FreeModeFrame
    private let t = DockTheme.current
    public init(frame: FreeModeFrame) { self.frame = frame }

    public var body: some View {
        VStack(spacing: t.columnSpacing) {
            HStack(alignment: .top, spacing: t.columnSpacing) {
                if let f = frame.finish { finishCard(f) }
                if let i = frame.ideas { ideasCard(i) }
            }
            HStack(alignment: .top, spacing: t.columnSpacing) {
                if let g = frame.gymFood { gymFoodCard(g) }
                if let u = frame.fun { funCard(u) }
            }
        }.padding(t.columnSpacing)
    }

    private func finishCard(_ s: FreeModeFinishSection) -> some View {
        card(s.title) {
            rows(s.rows, empty: s.emptyText)
            if s.totalCount > s.rows.count {
                Text("\(s.totalCount - s.rows.count) more").font(t.font(16, t.captionWeight)).foregroundColor(t.accent)
            }
        }
    }

    private func ideasCard(_ s: FreeModeIdeasSection) -> some View {
        card(s.title) { rows(s.rows, empty: s.emptyText) }
    }

    private func gymFoodCard(_ s: FreeModeGymFoodSection) -> some View {
        card(s.title) {
            Text(s.gymHeadline).font(t.font(22, t.alertWeight)).foregroundColor(s.isRestDay ? t.muted : t.text)
            ForEach(s.gymItems, id: \.self) { Text($0).font(t.font(18, t.bodyWeight)).foregroundColor(t.text) }
            ForEach(s.foodLines, id: \.self) { Text($0).font(t.font(18, t.bodyWeight)).foregroundColor(t.muted) }
        }
    }

    private func funCard(_ s: FreeModeFunSection) -> some View {
        card(s.title) {
            HStack {
                Text(s.weatherNow).font(t.font(22, t.alertWeight)).foregroundColor(t.text)
                Spacer()
                Text(s.weatherRange).font(t.font(18, t.bodyWeight)).foregroundColor(t.muted)
            }
            Text(s.nowPlaying).font(t.font(18, t.bodyWeight)).foregroundColor(t.muted).lineLimit(1)
            rows(s.activities, empty: s.activitiesEmptyText)
        }
    }

    private func rows(_ items: [FreeModeRow], empty: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let e = empty { Text(e).font(t.font(18, t.bodyWeight)).foregroundColor(t.muted) }
            ForEach(Array(items.enumerated()), id: \.offset) { _, r in
                VStack(alignment: .leading, spacing: 2) {
                    Text(r.title).font(t.font(20, t.captionWeight)).foregroundColor(t.text).lineLimit(1)
                    if !r.detail.isEmpty {
                        Text(r.detail).font(t.font(14, t.bodyWeight)).foregroundColor(t.muted).lineLimit(1)
                    }
                }
            }
        }
    }

    private func card<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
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
