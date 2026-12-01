// Built by Hari - MIT License
#if canImport(SwiftUI)
import SwiftUI
import HariAIDock

// Functional placeholder (design will change): text from MonitorFrame, colours from DockTheme, simple line charts.
// Input on the dock has no touch: the range is changed by the owner of `range` (Mac hotkey / iPad button).
public struct MonitorScreen: View {
    let frame: MonitorFrame
    private let t = DockTheme.current
    public init(frame: MonitorFrame) { self.frame = frame }

    public var body: some View {
        VStack(alignment: .leading, spacing: t.columnSpacing) {
            if let b = frame.banner { Text(b).font(t.font(22, t.alertWeight)).foregroundColor(t.accent) }
            if !frame.warnings.isEmpty {
                Text(frame.warnings.joined(separator: "   ")).font(t.font(18, t.captionWeight)).foregroundColor(t.warning)
            }
            HStack(alignment: .top, spacing: t.columnSpacing) {
                column("PC", frame.pcLines)
                column("Mac", frame.macLines)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(frame.fans, id: \.name) { f in
                        Text("\(f.name) \(f.rpmText)").font(t.font(14, t.bodyWeight)).foregroundColor(t.muted)
                        ProgressView(value: f.fraction ?? 0).tint(t.accent).opacity(f.fraction == nil ? 0.3 : 1)
                    }
                }
            }
            Text(frame.range.label).font(t.font(14, t.captionWeight)).foregroundColor(t.muted)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: t.columnSpacing), count: 3), spacing: t.columnSpacing) {
                ForEach(frame.charts, id: \.title) { c in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(c.title)  \(c.latestText)").font(t.font(12, t.bodyWeight)).foregroundColor(t.muted)
                        MonitorLine(points: c.points.map(\.v), lo: c.minValue, hi: c.maxValue)
                            .stroke(t.accent, lineWidth: 1.5).frame(height: 60)
                            .background(t.surface.cornerRadius(t.cornerRadius))
                    }
                }
            }
        }.padding(t.columnSpacing)
    }

    private func column(_ title: String, _ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(t.font(16, t.captionWeight)).foregroundColor(t.accent)
            ForEach(lines, id: \.self) { Text($0).font(t.font(15, t.bodyWeight)).foregroundColor(t.text) }
        }
    }
}

struct MonitorLine: Shape {
    let points: [Double]; let lo: Double; let hi: Double
    func path(in r: CGRect) -> Path {
        var p = Path()
        guard points.count > 1 else { return p }
        let span = max(hi - lo, 1)
        for (i, v) in points.enumerated() {
            let pt = CGPoint(x: r.minX + r.width * CGFloat(i) / CGFloat(points.count - 1),
                             y: r.maxY - r.height * CGFloat((v - lo) / span))
            i == 0 ? p.move(to: pt) : p.addLine(to: pt)
        }
        return p
    }
}
#endif
