// Built by Hari - MIT License
#if canImport(SwiftUI) && canImport(Combine)
import SwiftUI
import HariAIDock

/// Home hub screen. Draws a HomeHubFrame only: all text, rotation and alert decisions are made in HomeHubModel.
/// Functional layout for 1280x720; no touch targets. Colours and fonts come from DockTheme.
/// Wiring (the lead adds it): build a frame once a second with HomeHubModel.build and show `HomeHubScreen(frame:)`.
public struct HomeHubScreen: View {
    public let frame: HomeHubFrame
    private let t = DockTheme.current
    private let big = 150.0, mid = 28.0, small = 22.0   // layout sizes in points at 1280x720

    public init(frame: HomeHubFrame) { self.frame = frame }

    public var body: some View {
        VStack(alignment: .leading, spacing: t.columnSpacing) {
            HStack(alignment: .top, spacing: 40) {
                clockBlock
                if let w = frame.weather { weatherBlock(w) }
            }
            HStack(alignment: .top, spacing: 40) {
                VStack(alignment: .leading, spacing: t.columnSpacing) { tilesBlock; tickersBlock }
                VStack(alignment: .leading, spacing: t.columnSpacing) { todosBlock; calendarBlock }
            }
            ForEach(Array(frame.headlines.enumerated()), id: \.offset) { _, h in
                Text(h).font(t.font(small, t.bodyWeight)).foregroundColor(t.muted).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var clockBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(frame.clock).font(t.font(big, t.clockWeight).monospacedDigit()).foregroundColor(t.text)
                Text(frame.clockPeriod).font(t.font(mid, t.captionWeight)).foregroundColor(t.muted)
            }
            Text("\(frame.day) · \(frame.date)").font(t.font(mid, t.bodyWeight)).foregroundColor(t.muted)
        }
    }

    private func weatherBlock(_ w: HomeHubWeather) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("\(w.now) \(w.summary)").font(t.font(mid, t.captionWeight)).foregroundColor(t.text)
            Text(w.hiLo).font(t.font(small, t.bodyWeight)).foregroundColor(t.muted)
            if let r = w.rainAlert { Text(r).font(t.font(small, t.alertWeight)).foregroundColor(t.warning) }
            HStack(spacing: 14) {
                ForEach(Array(w.hours.enumerated()), id: \.offset) { _, h in
                    VStack { Text(h.label); Text(h.temp); Text(h.rain) }
                        .font(t.font(small, t.bodyWeight)).foregroundColor(t.muted)
                }
            }
            HStack(spacing: 20) {
                ForEach(Array(w.days.enumerated()), id: \.offset) { _, d in
                    Text("\(d.label) \(d.hiLo)").font(t.font(small, t.bodyWeight)).foregroundColor(t.muted)
                }
            }
        }
    }

    private var tilesBlock: some View {
        HStack(spacing: 16) {
            ForEach(frame.tiles) { tile in
                VStack(alignment: .leading, spacing: 4) {
                    Text(tile.title).font(t.font(small, t.captionWeight)).foregroundColor(t.text)
                    Text(tile.detail).font(t.font(small, t.bodyWeight)).foregroundColor(t.color(tile.dimmed ? .dimmed : .muted)).lineLimit(1)
                }
                .padding(12).background(t.surface).cornerRadius(t.cornerRadius)
            }
        }
    }

    private var tickersBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let v = frame.vixAlert { Text(v).font(t.font(small, t.alertWeight)).foregroundColor(t.warning) }
            ForEach(frame.tickers) { Text($0.text).font(t.font(small, t.bodyWeight).monospacedDigit()).foregroundColor(t.muted) }
        }
    }

    private var todosBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            if frame.todoCount > 0 {
                Text("\(HomeHubStrings.todosTitle) · \(frame.todoCount)").font(t.font(small, t.captionWeight)).foregroundColor(t.text)
            }
            ForEach(Array(frame.todos.enumerated()), id: \.offset) { _, s in
                Text(s).font(t.font(small, t.bodyWeight)).foregroundColor(t.muted).lineLimit(1)
            }
        }
    }

    @ViewBuilder private var calendarBlock: some View {
        if let c = frame.calendar {
            VStack(alignment: .leading, spacing: 4) {
                Text(c.title).font(t.font(small, t.captionWeight)).foregroundColor(t.text).lineLimit(1)
                Text("\(c.startText) · \(c.countdown)").font(t.font(mid, t.bodyWeight).monospacedDigit())
                    .foregroundColor(c.flashing ? t.warning : t.muted)
            }
            .opacity(c.flashOn ? 1 : t.dimmedOpacity)
        } else {
            Text(HomeHubStrings.noEvents).font(t.font(small, t.bodyWeight)).foregroundColor(t.muted)
        }
    }
}
#endif
