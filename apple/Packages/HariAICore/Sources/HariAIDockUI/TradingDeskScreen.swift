// Built by Hari - MIT License
#if canImport(SwiftUI)
import SwiftUI
import HariAIDock

/// Read-only market desk. Draws a DeskFrame; all decisions live in HariAIDock. No touch targets. Functional, not polished.
struct TradingDeskScreen: View {
    let frame: DeskFrame
    private let t = DockTheme.current

    var body: some View {
        VStack(alignment: .leading, spacing: t.columnSpacing) {
            HStack {
                Text(frame.market.phase == .open ? "MARKET OPEN" : "MARKET CLOSED").font(t.font(18, t.captionWeight)).foregroundColor(t.accent)
                Text(frame.market.label).font(t.font(18, t.bodyWeight).monospacedDigit()).foregroundColor(t.muted)
            }
            HStack(alignment: .top, spacing: t.columnSpacing) {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: t.columnSpacing), count: 4), spacing: t.columnSpacing) {
                    ForEach(frame.tiles) { tile in
                        VStack(alignment: .leading) {
                            Text(tile.symbol).font(t.font(16, t.captionWeight)).foregroundColor(t.text)
                            Text(DeskRules.formatPercent(tile.changePercent)).font(t.font(22, t.alertWeight).monospacedDigit())
                                .foregroundColor(tile.changePercent >= 0 ? t.good : t.bad)
                        }
                        .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: t.cornerRadius).fill(tile.flash ? (tile.changePercent >= 0 ? t.good : t.bad).opacity(0.25) : t.surface))
                    }
                }
                VStack(alignment: .leading) {
                    Text("\(frame.rotating?.symbol ?? "") \(frame.rotatingChart == .today ? "TODAY" : "5 DAY")").font(t.font(14, t.captionWeight)).foregroundColor(t.muted)
                    Sparkline(points: frame.rotatingPoints, color: t.accent).frame(height: 90)
                }.frame(width: 320)
            }
            HStack(alignment: .top, spacing: t.columnSpacing) {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(frame.signals.enumerated()), id: \.offset) { _, s in
                        HStack {
                            Text("PAPER").font(t.font(11, t.alertWeight)).foregroundColor(t.warning)
                            Text("\(s.symbol) \(String(format: "%.1f", s.score))").font(t.font(15, t.captionWeight)).foregroundColor(t.text)
                            Text(s.reason).font(t.font(14, t.bodyWeight)).foregroundColor(t.muted).lineLimit(1)
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Earnings today: " + names(frame.earningsToday)).font(t.font(14, t.bodyWeight)).foregroundColor(t.text).lineLimit(1)
                    Text("This week: " + names(frame.earningsWeek)).font(t.font(14, t.bodyWeight)).foregroundColor(t.muted).lineLimit(2)
                }.frame(width: 320, alignment: .leading)
            }
        }
        .padding(16)
    }

    private func names(_ e: [DeskEarning]) -> String { e.isEmpty ? "none" : e.map(\.symbol).joined(separator: " ") }
}

private struct Sparkline: View {
    let points: [Double]
    let color: Color
    var body: some View {
        GeometryReader { g in
            Path { p in
                for (i, v) in points.enumerated() {
                    let pt = CGPoint(x: points.count > 1 ? g.size.width * CGFloat(i) / CGFloat(points.count - 1) : 0, y: g.size.height * CGFloat(1 - v))
                    i == 0 ? p.move(to: pt) : p.addLine(to: pt)
                }
            }.stroke(color, lineWidth: 2)
        }
    }
}
#endif
