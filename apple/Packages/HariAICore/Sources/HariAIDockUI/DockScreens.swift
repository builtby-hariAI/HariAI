// Built by Hari - MIT License
#if canImport(SwiftUI) && canImport(Combine)
import SwiftUI
import HariAICore
import HariAIDock

// Views only draw what DockFrame says: text is final, rectangles and font sizes come from the layout,
// colours and fonts come from DockTheme. No formatting, truncation, wording or decisions here.

/// Face plus touch. Down and up are reported separately; DockInputController tells a hold from a tap.
struct DockFaceView: View {
    let frame: DockFrame
    let store: DockStore
    @State private var down = false
    private let t = DockTheme.current
    /// Night mode shows no face; the face pacer pauses (HariFace night: true).
    private var night: Bool { frame.screen == .night }

    var body: some View {
        Group {
            if frame.face == .listening || frame.face == .speaking {
                TimelineView(.animation(minimumInterval: 1.0 / t.activeFaceFPS)) { _ in
                    HariFace(state: frame.face, brain: frame.faceBrain, level: store.controller.faceLevel, night: night)
                }
            } else {
                HariFace(state: frame.face, brain: frame.faceBrain, level: 0, night: night)
            }
        }
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 0)
            .onChanged { _ in if !down { down = true; store.onInput(.faceDown) } }
            .onEnded { _ in down = false; store.onInput(.faceUp) })
    }
}

struct DockIdleView: View {
    let frame: DockFrame
    let store: DockStore
    private let t = DockTheme.current

    var body: some View {
        ZStack {
            DockFaceView(frame: frame, store: store).placed(frame.layout.placement(.face))
            label(frame.clock, .clock, t.clockWeight, t.text)
            label(frame.date, .date, t.bodyWeight, t.muted)
            ForEach(frame.lines) { line in
                Text(line.text).font(t.font(line.placement.fontSize, t.bodyWeight)).foregroundColor(t.color(line.tone))
                    .lineLimit(1).placed(line.placement)
            }
        }
    }

    private func label(_ s: String, _ w: DockWidget, _ weight: Font.Weight, _ c: Color) -> some View {
        let p = frame.layout.placement(w)
        return Text(s).font(t.font(p?.fontSize ?? 0, weight).monospacedDigit()).foregroundColor(c).lineLimit(1).placed(p)
    }
}

struct DockActiveView: View {
    let frame: DockFrame
    let store: DockStore
    private let t = DockTheme.current

    var body: some View {
        let l = frame.layout
        let cap = l.placement(.caption)
        ZStack {
            DockFaceView(frame: frame, store: store).placed(l.placement(.face))
            Text(frame.clock).font(t.font(l.placement(.clock)?.fontSize ?? 0, t.bodyWeight).monospacedDigit())
                .foregroundColor(t.muted).lineLimit(1).placed(l.placement(.clock))
            VStack(alignment: .leading, spacing: t.columnSpacing) {
                if let c = frame.caption { Text(c).font(t.font(l.minFontSize, t.bodyWeight)).foregroundColor(t.warning) }
                Text(frame.transcriptText).font(t.font(cap?.fontSize ?? 0, t.captionWeight)).foregroundColor(t.text)
                Text(frame.replyText).font(t.font(l.minFontSize, t.bodyWeight)).foregroundColor(t.accent)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .placed(cap)
        }
    }
}

struct DockNightView: View {
    let frame: DockFrame
    private let t = DockTheme.current
    var body: some View {
        let p = frame.layout.placement(.clock)
        Text(frame.clock).font(t.font(p?.fontSize ?? 0, t.nightClockWeight).monospacedDigit())
            .foregroundColor(t.text).lineLimit(1).multilineTextAlignment(.center).placed(p)
    }
}

struct DockAlertView: View {
    let frame: DockFrame
    private let t = DockTheme.current
    var body: some View {
        let l = frame.layout
        ZStack {
            Text(frame.clock).font(t.font(l.placement(.clock)?.fontSize ?? 0, t.clockWeight).monospacedDigit())
                .foregroundColor(t.text).placed(l.placement(.clock))
            Text(frame.alertText ?? "").font(t.font(l.placement(.alertBanner)?.fontSize ?? 0, t.alertWeight))
                .foregroundColor(t.warning).lineLimit(2).placed(l.placement(.alertBanner))
        }
    }
}
#endif
