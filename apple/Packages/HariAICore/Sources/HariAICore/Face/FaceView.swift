// Built by Hari - MIT License
#if canImport(SwiftUI)
import SwiftUI
#if os(macOS)
import AppKit
#endif

/// The HariAI robot face (hari-app-kit packages/face). Draws FaceFrame values from FaceAnimator into a 240 x 180
/// space scaled uniformly to fit; the background is transparent. NOT compiled on Windows (no SwiftUI there):
/// the Mac must build it. All numbers come from FaceSpec / FaceMotion / FaceAnimator, which are tested.
public struct HariFace: View {
    public var state: FaceState
    public var style: FaceStyle
    public var brain: FaceBrain
    public var level: Double
    /// Dock night mode: the face is not shown, so stop drawing.
    public var night: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @State private var driver = FaceAnimator()
    @State private var occluded = false
    @State private var origin = Date()
    @State private var displayAsleep = false
    @State private var settling = true
    @State private var settleTask: Task<Void, Never>?

    public init(state: FaceState = .idle, style: FaceStyle = .minimal, brain: FaceBrain = .local, level: Double = 0, night: Bool = false) {
        self.state = state; self.style = style; self.brain = brain; self.level = level; self.night = night
    }

    /// All pacing decisions are made by FacePacer (tested); this view only reads the result.
    private var pace: FacePace {
        FacePacer(state: state, visible: scenePhase != .background, occluded: occluded, night: night || displayAsleep,
                  reduceMotion: reduceMotion, levelMoving: driver.needsLoop, secondsSinceChange: settling ? 0 : .infinity).pace
    }

    /// A state, style, brain or level change: draw at the active rate until FacePacer.settleSeconds have passed.
    private func noteChange() {
        settling = true
        settleTask?.cancel()
        settleTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(FacePacer.settleSeconds * 1_000_000_000))
            if !Task.isCancelled { settling = false }
        }
    }
    public var body: some View {
        let pace = self.pace
        return TimelineView(.animation(minimumInterval: pace.isPaused ? nil : (pace.fps > 0 ? 1 / pace.fps : nil), paused: pace.isPaused)) { ctx in
            Canvas(rendersAsynchronously: false) { gc, size in
                let t = ctx.date.timeIntervalSince(origin)
                driver.update(state: state, style: style, brain: brain, level: level, reduceMotion: reduceMotion, at: t)
                draw(driver.frame(at: t), in: &gc, size: size)
            }
        }
        .aspectRatio(FaceSpec.width / FaceSpec.height, contentMode: .fit)
        .accessibilityElement()
        .accessibilityLabel("Hari face")
        .accessibilityValue(state.rawValue)
        .onChange(of: state) { _ in noteChange() }
        .onChange(of: style) { _ in noteChange() }
        .onChange(of: brain) { _ in noteChange() }
        .onChange(of: level) { _ in if !settling { noteChange() } }
        #if os(macOS)
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification)) { _ in
            occluded = !NSApp.windows.contains { $0.occlusionState.contains(.visible) }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in displayAsleep = true }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidWakeNotification)) { _ in displayAsleep = false }
        #endif
    }

    // MARK: drawing

    private func col(_ c: FaceSpec.RGB, _ opacity: Double = 1) -> Color { Color(red: c.r, green: c.g, blue: c.b).opacity(opacity) }

    /// Run `body` with the transform "scale (sx, sy) about (cx, cy), then translate (dx, dy)".
    private func transformed(_ gc: inout GraphicsContext, cx: Double, cy: Double, sx: Double = 1, sy: Double = 1, dx: Double = 0, dy: Double = 0,
                             _ body: (inout GraphicsContext) -> Void) {
        gc.drawLayer { l in
            l.translateBy(x: dx, y: dy)
            l.translateBy(x: cx, y: cy); l.scaleBy(x: sx, y: sy); l.translateBy(x: -cx, y: -cy)
            body(&l)
        }
    }

    private func draw(_ f: FaceFrame, in gc: inout GraphicsContext, size: CGSize) {
        let dark = colorScheme == .dark
        let c = FaceSpec.brainColor(f.brain, dark: dark)
        let edge = FaceSpec.edgeColor(dark: dark), plate = FaceSpec.plateColor(dark: dark)
        let s = min(size.width / FaceSpec.width, size.height / FaceSpec.height)
        gc.translateBy(x: (size.width - FaceSpec.width * s) / 2, y: (size.height - FaceSpec.height * s) / 2)
        gc.scaleBy(x: s, y: s)
        gc.opacity = f.faceOpacity
        let crisp = f.style == .pixel
        let cx = FaceSpec.center.x, cy = FaceSpec.center.y

        // metallic plate
        if f.style == .metallic {
            let p = FaceSpec.plate
            let r = CGRect(x: p.x, y: p.y, width: p.w, height: p.h)
            let path = Path(roundedRect: r, cornerRadius: p.radius)
            gc.fill(path, with: .linearGradient(Gradient(colors: [col(plate), col(edge)]), startPoint: CGPoint(x: 0, y: p.y), endPoint: CGPoint(x: 0, y: p.y + p.h)))
            gc.stroke(path, with: .color(col(edge)), lineWidth: p.edgeWidth)
            for sc in FaceSpec.screws {
                gc.fill(Path(ellipseIn: CGRect(x: sc.x - FaceSpec.screwRadius, y: sc.y - FaceSpec.screwRadius, width: FaceSpec.screwRadius * 2, height: FaceSpec.screwRadius * 2)), with: .color(col(edge)))
            }
        }

        // ring (speaking): scale about its centre, glow 5
        if f.ringOpacity > 0.001 {
            transformed(&gc, cx: cx, cy: cy, sx: f.ringScale, sy: f.ringScale) { l in
                l.opacity = f.ringOpacity
                if !crisp { l.addFilter(.shadow(color: col(c), radius: FaceSpec.ringGlow, x: 0, y: 0)) }
                l.stroke(Path(ellipseIn: CGRect(x: cx - FaceSpec.ringRadius, y: cy - FaceSpec.ringRadius, width: FaceSpec.ringRadius * 2, height: FaceSpec.ringRadius * 2)),
                         with: .color(col(c)), lineWidth: FaceSpec.ringWidth)
            }
        }

        // eyes: pair scale about (120,76) and drift/offset, then each eye's blink about its own centre
        transformed(&gc, cx: cx, cy: cy, sx: f.eyeScale, sy: f.eyeScale, dx: f.eyeOffset.x, dy: f.eyeOffset.y) { l in
            l.opacity = f.eyeOpacity
            for eye in [FaceSpec.leftEye, FaceSpec.rightEye] {
                transformed(&l, cx: eye.x, cy: eye.y, sy: f.lidScaleY) { e in drawEye(&e, f, c, edge, eye.x, eye.y) }
            }
        }

        // waveform (listening): group scaleY about its centre; bars scaleY about their own centre
        if f.waveOpacity > 0.001 {
            transformed(&gc, cx: cx, cy: FaceSpec.waveCenterY, sy: f.waveScaleY) { l in
                l.opacity = f.waveOpacity
                for i in 0..<FaceSpec.bars {
                    let x = FaceSpec.barX(i)
                    transformed(&l, cx: x, cy: FaceSpec.waveCenterY, sy: f.barScaleY[i]) { b in
                        b.fill(Path(roundedRect: CGRect(x: x - FaceSpec.barWidth / 2, y: FaceSpec.barTop, width: FaceSpec.barWidth, height: FaceSpec.barHeight), cornerRadius: FaceSpec.barRadius), with: .color(col(c)))
                    }
                }
            }
        }

        // thinking dots
        if f.dotsOpacity > 0.001 {
            gc.drawLayer { l in
                l.opacity = f.dotsOpacity
                for (i, d) in FaceSpec.dots.enumerated() {
                    l.fill(Path(ellipseIn: CGRect(x: d.x - FaceSpec.dotRadius, y: d.y - FaceSpec.dotRadius, width: FaceSpec.dotRadius * 2, height: FaceSpec.dotRadius * 2)), with: .color(col(c, f.dotOpacity[i])))
                }
            }
        }

        // sleep "z"
        if f.zzOpacity > 0.001 {
            gc.drawLayer { l in
                l.opacity = f.zzOpacity
                l.translateBy(x: 0, y: f.zzOffsetY)
                l.draw(Text("z").font(.system(size: FaceSpec.zBig.size, weight: .bold)).foregroundColor(col(c)), at: CGPoint(x: FaceSpec.zBig.x, y: FaceSpec.zBig.y), anchor: .bottomLeading)
                l.draw(Text("z").font(.system(size: FaceSpec.zSmall.size, weight: .bold)).foregroundColor(col(c)), at: CGPoint(x: FaceSpec.zSmall.x, y: FaceSpec.zSmall.y), anchor: .bottomLeading)
            }
        }
    }

    private func drawEye(_ l: inout GraphicsContext, _ f: FaceFrame, _ c: FaceSpec.RGB, _ edge: FaceSpec.RGB, _ x: Double, _ y: Double) {
        switch f.style {
        case .minimal:
            let p = FaceSpec.pill
            l.drawLayer { g in
                g.addFilter(.shadow(color: col(c), radius: FaceSpec.eyeGlow, x: 0, y: 0))
                g.fill(Path(roundedRect: CGRect(x: x - p.w / 2, y: y - p.h / 2, width: p.w, height: p.h), cornerRadius: p.radius), with: .color(col(c)))
            }
        case .metallic:
            let m = FaceSpec.metalEye
            l.fill(Path(ellipseIn: CGRect(x: x - m.darkRadius, y: y - m.darkRadius, width: m.darkRadius * 2, height: m.darkRadius * 2)), with: .color(col(FaceSpec.RGB(hex: m.dark))))
            l.stroke(Path(ellipseIn: CGRect(x: x - m.darkRadius, y: y - m.darkRadius, width: m.darkRadius * 2, height: m.darkRadius * 2)), with: .color(col(edge)), lineWidth: m.ringWidth)
            l.drawLayer { g in
                g.addFilter(.shadow(color: col(c), radius: FaceSpec.eyeGlow, x: 0, y: 0))
                g.fill(Path(ellipseIn: CGRect(x: x - m.irisRadius, y: y - m.irisRadius, width: m.irisRadius * 2, height: m.irisRadius * 2)), with: .color(col(c)))
            }
            l.fill(Path(ellipseIn: CGRect(x: x + m.highlightDX - m.highlightRadius, y: y + m.highlightDY - m.highlightRadius, width: m.highlightRadius * 2, height: m.highlightRadius * 2)),
                   with: .color(Color.white.opacity(m.highlightOpacity)))
        case .pixel:
            // crisp, no antialiasing, no glow
            let p = FaceSpec.pixel
            l.fill(Path(CGRect(x: x - p.w / 2, y: y - p.h / 2, width: p.w, height: p.h)), with: .color(col(c)), style: FillStyle(antialiased: false))
            l.fill(Path(CGRect(x: x - p.w / 2, y: y - p.h / 2, width: p.highlight, height: p.highlight)), with: .color(Color.white.opacity(p.highlightOpacity)), style: FillStyle(antialiased: false))
        case .hologram:
            let p = FaceSpec.pill
            l.drawLayer { g in
                g.addFilter(.shadow(color: col(c), radius: FaceSpec.holoGlow, x: 0, y: 0))
                g.stroke(Path(roundedRect: CGRect(x: x - p.w / 2, y: y - p.h / 2, width: p.w, height: p.h), cornerRadius: p.radius), with: .color(col(c, FaceSpec.holoStrokeOpacity)), lineWidth: FaceSpec.holoStroke)
            }
            for o in FaceSpec.scanOffsets {
                var line = Path(); line.move(to: CGPoint(x: x - FaceSpec.scanHalfWidth, y: y + o)); line.addLine(to: CGPoint(x: x + FaceSpec.scanHalfWidth, y: y + o))
                l.stroke(line, with: .color(col(c, FaceSpec.scanOpacity)), lineWidth: FaceSpec.scanWidth)
            }
        }
    }
}
#endif




