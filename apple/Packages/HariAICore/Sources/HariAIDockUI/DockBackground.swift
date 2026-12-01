// Built by Hari - MIT License
#if canImport(SwiftUI)
import SwiftUI
import HariAIDock

/// Draws DockDisplayPlan: background, two haze gradients, grid. All numbers come from DockTheme; on/off and opacity come from the plan.
/// drawingGroup() rasterises it once, so it only re-renders when the size or the plan changes.
struct DockBackground: View {
    let plan: DockDisplayPlan
    private let t = DockTheme.current

    var body: some View {
        ZStack {
            plan.showGrid ? t.background : t.nightBackground
            ZStack {
                if plan.showHaze {
                    RadialGradient(colors: [t.accent.opacity(t.hazeTopLeading), .clear], center: .topLeading, startRadius: 0, endRadius: t.hazeRadiusTop)
                    RadialGradient(colors: [t.warning.opacity(t.hazeBottomTrailing), .clear], center: .bottomTrailing, startRadius: 0, endRadius: t.hazeRadiusBottom)
                }
                if plan.showGrid {
                    Canvas { gc, size in
                        var path = Path()
                        for x in stride(from: CGFloat(0), through: size.width, by: t.gridCell) {
                            path.move(to: CGPoint(x: x, y: 0)); path.addLine(to: CGPoint(x: x, y: size.height))
                        }
                        for y in stride(from: CGFloat(0), through: size.height, by: t.gridCell) {
                            path.move(to: CGPoint(x: 0, y: y)); path.addLine(to: CGPoint(x: size.width, y: y))
                        }
                        gc.stroke(path, with: .color(t.accent.opacity(t.gridOpacity)), lineWidth: t.gridLineWidth)
                    }
                }
            }
            .opacity(plan.ambientOpacity)
        }
        .drawingGroup()
        .ignoresSafeArea()
    }
}
#endif
