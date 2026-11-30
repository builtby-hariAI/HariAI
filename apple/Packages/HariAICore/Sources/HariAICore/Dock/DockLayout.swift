// Built by Hari - MIT License
import Foundation

public struct DockRect: Equatable, Sendable {
    public var x: Double, y: Double, width: Double, height: Double
    public init(x: Double, y: Double, width: Double, height: Double) { self.x = x; self.y = y; self.width = width; self.height = height }
    public var maxX: Double { x + width }
    public var maxY: Double { y + height }
}

public enum DockWidget: String, Equatable, Sendable, CaseIterable {
    case face, clock, date, next, nowPlaying, mac, pc, brain, caption, alertBanner
}

public struct DockPlacement: Equatable, Sendable {
    public var widget: DockWidget
    public var index: Int            // which PC for .pc, otherwise 0
    public var rect: DockRect
    public var fontSize: Double      // points; 0 for the face (no text)
    /// Rough characters that fit on one line; the view truncates with DockFormat.truncated.
    public var maxCharacters: Int
}

/// What the idle screen has to show. Rows without content take no space.
public struct DockContent: Equatable, Sendable {
    public var hasNext = false, hasNowPlaying = false, hasMac = true, hasBrain = true
    public var pcCount = 0
    public init(hasNext: Bool = false, hasNowPlaying: Bool = false, hasMac: Bool = true, hasBrain: Bool = true, pcCount: Int = 0) {
        self.hasNext = hasNext; self.hasNowPlaying = hasNowPlaying; self.hasMac = hasMac; self.hasBrain = hasBrain; self.pcCount = pcCount
    }
    public init(_ s: DockIdleSnapshot) {
        self.init(hasNext: s.next != nil, hasNowPlaying: s.nowPlaying != nil, hasMac: true, hasBrain: true, pcCount: s.pcs.count)
    }
}

public struct DockLayoutPlan: Equatable, Sendable {
    public var screen: DockScreen
    public var size: (width: Double, height: Double)
    public var placements: [DockPlacement]
    /// Widgets that did not fit, lowest priority first dropped. Never contains face or clock.
    public var dropped: [DockWidget]
    public var minFontSize: Double { placements.map(\.fontSize).filter { $0 > 0 }.min() ?? 0 }

    public static func == (a: DockLayoutPlan, b: DockLayoutPlan) -> Bool {
        a.screen == b.screen && a.size == b.size && a.placements == b.placements && a.dropped == b.dropped
    }
    public func placement(_ w: DockWidget, index: Int = 0) -> DockPlacement? { placements.first { $0.widget == w && $0.index == index } }
}

/// Layout rules for the 1280x720-point dock screen. Pure numbers: SwiftUI (or anything else) just places the views.
///
/// Priority when space is tight (high to low): clock, face, next timer/reminder, now playing, Mac stats, PC stats, brain badge.
/// Text shrinks from 28 pt to 22 pt first; only then are rows dropped from the bottom of that list.
/// No text is ever smaller than `minimumTextSize` (22 pt).
public enum DockLayout {
    public static let designWidth = 1280.0
    public static let designHeight = 720.0
    public static let minimumTextSize = 22.0
    public static let bodyTextSize = 28.0
    public static let margin = 32.0
    public static let gap = 12.0
    private static let comfyRow = 52.0, compactRow = 40.0

    public static func plan(screen: DockScreen, content: DockContent = DockContent(),
                            width: Double = designWidth, height: Double = designHeight) -> DockLayoutPlan {
        let size = (width: width, height: height)
        switch screen {
        case .idle: return idle(content, width, height)
        case .night:
            let f = max(minimumTextSize, min(200, height * 0.3))
            let h = f * 1.2
            return DockLayoutPlan(screen: .night, size: size,
                                  placements: [DockPlacement(widget: .clock, index: 0, rect: DockRect(x: margin, y: (height - h) / 2, width: width - 2 * margin, height: h),
                                                             fontSize: f, maxCharacters: 8)],
                                  dropped: [])
        case .alert:
            let banner = max(minimumTextSize, min(64, height * 0.09))
            let clock = max(minimumTextSize, min(96, height * 0.13))
            let w = width - 2 * margin
            return DockLayoutPlan(screen: .alert, size: size, placements: [
                DockPlacement(widget: .clock, index: 0, rect: DockRect(x: margin, y: margin, width: w, height: clock * 1.2), fontSize: clock, maxCharacters: 8),
                DockPlacement(widget: .alertBanner, index: 0, rect: DockRect(x: margin, y: height * 0.35, width: w, height: height * 0.4), fontSize: banner,
                              maxCharacters: chars(w, banner)),
            ], dropped: [])
        case .listening, .thinking, .speaking:
            let face = max(0, min(height - 2 * margin, width * 0.5))
            let rx = margin + face + margin
            let rw = max(0, width - rx - margin)
            let clock = bodyTextSize, caption = 36.0
            return DockLayoutPlan(screen: screen, size: size, placements: [
                DockPlacement(widget: .face, index: 0, rect: DockRect(x: margin, y: (height - face) / 2, width: face, height: face), fontSize: 0, maxCharacters: 0),
                DockPlacement(widget: .clock, index: 0, rect: DockRect(x: rx, y: margin, width: rw, height: clock * 1.3), fontSize: clock, maxCharacters: 8),
                DockPlacement(widget: .caption, index: 0, rect: DockRect(x: rx, y: margin + clock * 1.3 + gap, width: rw, height: max(0, height - 2 * margin - clock * 1.3 - gap)),
                              fontSize: caption, maxCharacters: chars(rw, caption) * 4),
            ], dropped: [])
        }
    }

    private static func chars(_ width: Double, _ font: Double) -> Int { max(1, Int(width / (font * 0.55))) }

    private static func idle(_ c: DockContent, _ w: Double, _ h: Double) -> DockLayoutPlan {
        let face = max(0, min(h - 2 * margin, w * 0.34))
        let rx = margin + face + margin
        let rw = max(0, w - rx - margin)
        var out: [DockPlacement] = [
            DockPlacement(widget: .face, index: 0, rect: DockRect(x: margin, y: (h - face) / 2, width: face, height: face), fontSize: 0, maxCharacters: 0),
        ]
        // Clock block is fixed: never dropped, never smaller than design.
        let clockFont = 112.0, clockH = 130.0, dateFont = bodyTextSize, dateH = 40.0
        out.append(DockPlacement(widget: .clock, index: 0, rect: DockRect(x: rx, y: margin, width: rw, height: clockH), fontSize: clockFont, maxCharacters: 8))
        out.append(DockPlacement(widget: .date, index: 0, rect: DockRect(x: rx, y: margin + clockH, width: rw, height: dateH), fontSize: dateFont, maxCharacters: chars(rw, dateFont)))
        let top = margin + clockH + dateH + gap * 2
        let avail = h - margin - top

        // Rows in priority order.
        var rows: [(DockWidget, Int)] = []
        if c.hasNext { rows.append((.next, 0)) }
        if c.hasNowPlaying { rows.append((.nowPlaying, 0)) }
        if c.hasMac { rows.append((.mac, 0)) }
        for i in 0..<max(0, c.pcCount) { rows.append((.pc, i)) }
        if c.hasBrain { rows.append((.brain, 0)) }

        func needed(_ n: Int, _ rowH: Double) -> Double { n == 0 ? 0 : Double(n) * rowH + Double(n - 1) * gap }
        var keep = rows.count
        var compact = false
        if needed(keep, comfyRow) > avail { compact = true }
        while keep > 0 && needed(keep, compact ? compactRow : comfyRow) > avail { keep -= 1 }
        let rowH = compact ? compactRow : comfyRow
        let font = compact ? minimumTextSize : bodyTextSize
        var y = top
        for (wd, i) in rows.prefix(keep) {
            out.append(DockPlacement(widget: wd, index: i, rect: DockRect(x: rx, y: y, width: rw, height: rowH), fontSize: font, maxCharacters: chars(rw, font)))
            y += rowH + gap
        }
        return DockLayoutPlan(screen: .idle, size: (w, h), placements: out, dropped: rows.suffix(rows.count - keep).map { $0.0 }.reversed())
    }
}
