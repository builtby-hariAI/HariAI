// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

final class DockLinesTests: XCTestCase {
    func testIdleLinesAreWordedPlacedAndToned() {
        var src = ClosureDockSource()
        src.pcs = { [DockPCStats(deviceID: "p", name: "Gaming PC", link: .offline)] }
        src.playing = { DockNowPlaying(title: "Song", artist: "Band", isPlaying: false) }
        let dock = DockController(router: nil, mac: src, pcs: src, nowPlaying: src, schedule: src)
        let lines = dock.frame.lines
        let pc = lines.first { $0.id == "pc0" }
        XCTAssertEqual(pc?.text, "Gaming PC · PC offline · CPU — · GPU — · RAM —")
        XCTAssertEqual(pc?.tone, .dimmed)
        XCTAssertEqual(lines.first { $0.id == "nowPlaying0" }?.text, "Paused · Song · Band")
        XCTAssertEqual(lines.first { $0.id == "brain0" }?.text, "Brain · —")
        XCTAssertTrue(lines.allSatisfy { $0.placement.fontSize >= 22 && $0.text.count <= max(1, $0.placement.maxCharacters) })
    }

    func testRowsThatDoNotFitAreAbsent() {
        var src = ClosureDockSource()
        src.pcs = { (0..<3).map { DockPCStats(deviceID: "\($0)", name: "PC\($0)", link: .live, receivedAt: Date()) } }
        let dock = DockController(router: nil, mac: src, pcs: src, nowPlaying: src, schedule: src)
        dock.resize(width: 1280, height: 330)
        XCTAssertEqual(dock.frame.lines.count, dock.frame.layout.placements.filter { [.next, .nowPlaying, .mac, .pc, .brain].contains($0.widget) }.count)
        XCTAssertFalse(dock.frame.layout.dropped.isEmpty)
    }
}
