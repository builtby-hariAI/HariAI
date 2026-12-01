// Built by Hari - MIT License
import XCTest
@testable import HariAIDock

final class DeskFileProvidersTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("deskfiles-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    private func write(_ s: String, _ name: String = "w.json") -> URL {
        let u = dir.appendingPathComponent(name); try? s.write(to: u, atomically: true, encoding: .utf8); return u
    }
    private func iso(_ daysAgo: Double) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(-daysAgo * 86400)) }
    private func wl(_ u: URL) -> FileWatchlist { FileWatchlist(url: u, now: { [now] in now }) }

    func testDefaults() { XCTAssertEqual(DeskFiles.defaultTickers, ["SPY", "QQQ", "IWM", "VIX"]) }

    func testGoodFile() {
        let u = write(#"{"symbols":["amd","MSFT","amd"," nvda ","bad sym"],"updated":"\#(iso(1))"}"#)
        XCTAssertEqual(wl(u).symbols(), ["AMD", "MSFT", "NVDA"])
    }
    func testStale() {
        XCTAssertEqual(wl(write(#"{"symbols":["AMD"],"updated":"\#(iso(8))"}"#)).symbols(), DeskFiles.defaultTickers)
        XCTAssertEqual(wl(write(#"{"symbols":["AMD"],"updated":"\#(iso(6.9))"}"#, "b.json")).symbols(), ["AMD"])
    }
    func testMissing() { XCTAssertEqual(wl(dir.appendingPathComponent("nope.json")).symbols(), DeskFiles.defaultTickers) }

    func testPositionKeyRefusesWholeFile() {
        for key in ["qty", "Shares", "cost", "equity", "PnL", "value", "balance", "quantity"] {
            let top = write(#"{"symbols":["AMD"],"updated":"\#(iso(0))","\#(key)":1}"#, "t.json")
            XCTAssertEqual(wl(top).symbols(), DeskFiles.defaultTickers, key)
            let nested = write(#"{"symbols":["AMD"],"updated":"\#(iso(0))","meta":[{"x":{"\#(key)":2}}]}"#, "n.json")
            XCTAssertEqual(wl(nested).symbols(), DeskFiles.defaultTickers, key)
        }
    }
    func testTrickyPositionKeysRefused() {
        for key in ["marketValue", "costBasis", "unrealizedPnL", "avgCost", "positionSize", "accountBalance", "orderId", "lots", "Holdings", "profit", "dayLoss"] {
            let u = write(#"{"symbols":["AMD"],"updated":"\#(iso(0))","\#(key)":1}"#, "k.json")
            XCTAssertEqual(wl(u).fileSymbols(), [], key)
            XCTAssertEqual(wl(u).symbols(), DeskFiles.defaultTickers, key)
        }
    }
    func testLegitKeysPass() {
        let u = write(#"{"symbols":["AMD"],"updated":"\#(iso(0))","symbol":"x","date":"d","when":"amc","earnings":[]}"#, "l.json")
        XCTAssertEqual(wl(u).symbols(), ["AMD"])
    }
    func testEarningsRefusesPositionKeys() {
        let u = write(#"{"earnings":[{"symbol":"AAPL","date":"2026-12-01","costBasis":3}]}"#, "ep.json")
        let from = Date(timeIntervalSince1970: 0), to = Date(timeIntervalSince1970: 4_000_000_000)
        XCTAssertEqual(FileEarnings(url: u).earnings(from: from, to: to), [])
    }
    func testOversizedFileRefused() {
        let pad = String(repeating: "A", count: DeskFiles.maxFileBytes + 10)
        let u = write(#"{"symbols":["AMD"],"updated":"\#(iso(0))","note":"\#(pad)"}"#, "big.json")
        XCTAssertEqual(wl(u).fileSymbols(), [])
        XCTAssertEqual(wl(u).symbols(), DeskFiles.defaultTickers)
    }
    func testEmptyListFallsBack() {
        let u = write(#"{"symbols":[],"updated":"\#(iso(0))"}"#, "em.json")
        XCTAssertEqual(wl(u).symbols(), DeskFiles.defaultTickers)
    }
    func testEqualsSymbols() {
        let u = write(#"{"symbols":["es=f","NQ=F","SPY"],"updated":"\#(iso(0))"}"#)
        XCTAssertEqual(wl(u).symbols(), ["ES=F", "NQ=F", "SPY"])
    }

    func testEarnings() {
        let u = write(#"{"earnings":[{"symbol":"nvda","date":"2026-12-02","when":"amc"},{"symbol":"AAPL","date":"2026-12-01","when":"bmo"},{"symbol":"X","date":"junk"},{"symbol":"ZZZ","date":"2026-12-03"}]}"#, "e.json")
        let cal = MarketClock.easternCalendar
        let from = cal.date(from: DateComponents(year: 2026, month: 11, day: 30))!
        let to = cal.date(from: DateComponents(year: 2026, month: 12, day: 3))!
        let e = FileEarnings(url: u).earnings(from: from, to: to)
        XCTAssertEqual(e.map(\.symbol), ["AAPL", "NVDA"])
        XCTAssertEqual(e.map(\.timing), ["BMO", "AMC"])
        XCTAssertEqual(FileEarnings(url: dir.appendingPathComponent("none.json")).earnings(from: from, to: to), [])
    }
    func testPlugsIntoModel() {
        let u = write(#"{"symbols":["ES=F"],"updated":"\#(iso(0))"}"#)
        let m = TradingDeskModel(quotes: FixedQuotes(list: []), watchlist: wl(u), earnings: FileEarnings(url: dir.appendingPathComponent("none.json")))
        XCTAssertEqual(m.watchlist.symbols(), ["ES=F"])
    }
}
