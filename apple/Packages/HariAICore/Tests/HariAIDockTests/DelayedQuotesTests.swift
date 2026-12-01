// Built by Hari - MIT License
import XCTest
@testable import HariAIDock

// Recorded-format fixtures; no live calls.
private let stooqCSV = """
Symbol,Date,Time,Open,High,Low,Close,Volume
SPY.US,2026-11-30,16:00:00,600.00,606.50,599.00,605.00,1000
ES.F,2026-11-30,17:00:00,6000.00,6070.00,5990.00,6050.00,500
NQ.F,2026-11-30,17:00:00,21000.00,21300.00,20900.00,21210.00,400
BAD.US,N/D,N/D,N/D,N/D,N/D,N/D,N/D
"""
private let cboeJSON = """
{"data":{"symbol":"VIX","current_price":17.45,"price_change":-0.32,"price_change_percent":-1.8,"prev_day_close":17.77,"last_trade_time":"2026-11-30T16:15:00"},"timestamp":"2026-11-30 16:45:12"}
"""

final class DelayedQuotesTests: XCTestCase {
    func testStooqParse() {
        let q = QuoteParsers.parseStooqCSV(stooqCSV)
        XCTAssertEqual(q.map(\.symbol), ["SPY", "ES", "NQ"])
        XCTAssertEqual(q[0].last, 605); XCTAssertEqual(q[0].prevClose, 600)
        XCTAssertEqual(q[0].changePct, 5.0 / 600 * 100, accuracy: 1e-9)
        XCTAssertEqual(q[0].source, "stooq")
    }

    func testStooqEmptyOrWrongHeader() {
        XCTAssertTrue(QuoteParsers.parseStooqCSV("").isEmpty)
        XCTAssertTrue(QuoteParsers.parseStooqCSV("<html>nope</html>").isEmpty)
    }

    func testCBOEParse() throws {
        let q = try XCTUnwrap(QuoteParsers.parseCBOEVIX(Data(cboeJSON.utf8)))
        XCTAssertEqual(q.symbol, "VIX"); XCTAssertEqual(q.last, 17.45); XCTAssertEqual(q.prevClose, 17.77)
        XCTAssertEqual(q.change, -0.32, accuracy: 1e-9); XCTAssertEqual(q.delayedMinutes, 15)
        XCTAssertNil(QuoteParsers.parseCBOEVIX(Data("<html>challenge</html>".utf8)))
    }

    func testSymbolValidationAllowsFutures() {
        for s in DelayedQuoteRules.symbols + ["ES=F", "NQ=F", "^VIX", "BRK-B"] { XCTAssertTrue(DelayedQuoteRules.isValidSymbol(s), s) }
        for s in ["", "A B", "ES;F", "ES/F", "WAYTOOLONGSYMBOL1", "\u{E9}"] { XCTAssertFalse(DelayedQuoteRules.isValidSymbol(s), s) }
    }

    func testLabelAndPollFloor() {
        let q = Quote(symbol: "ES", last: 1, change: 0, changePct: 0, prevClose: 1, ts: Date(), delayedMinutes: 15, source: "x")
        XCTAssertEqual(DelayedQuoteRules.delayLabel(q), "Delayed 15 min")
        XCTAssertEqual(DelayedQuoteRules.clampedPollInterval(5), 60)
        XCTAssertEqual(DelayedQuoteRules.clampedPollInterval(120), 120)
        XCTAssertEqual(DelayedQuoteRules.requestTimeoutSeconds, 5)
    }

    func testStaleAndClosed() {
        let t = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertEqual(DelayedQuoteRules.state(lastSuccessfulFetch: nil, now: t, marketClosed: false), .noData)
        XCTAssertEqual(DelayedQuoteRules.state(lastSuccessfulFetch: t, now: t.addingTimeInterval(15), marketClosed: false), .live)
        XCTAssertEqual(DelayedQuoteRules.state(lastSuccessfulFetch: t, now: t.addingTimeInterval(16), marketClosed: false), .stale)
        XCTAssertEqual(DelayedQuoteRules.state(lastSuccessfulFetch: t, now: t.addingTimeInterval(9999), marketClosed: true), .closed)
    }

    func testStooqStubIsUnavailable() async {
        let r = await StooqSource().fetch(symbols: ["ES", "NQ"])
        XCTAssertTrue(r.isEmpty)
    }

    struct Fake: DelayedQuotesProvider {
        let q: [Quote]
        func fetch(symbols: [String]) async -> [Quote] { q }
    }

    func testStorePlugsIntoDeskAndKeepsLastGoodOnFailure() async throws {
        let store = DelayedQuotesStore()
        let t = Date(timeIntervalSince1970: 2_000_000)
        let q = try XCTUnwrap(QuoteParsers.parseCBOEVIX(Data(cboeJSON.utf8)))
        await store.refresh(using: [Fake(q: [q])], now: t)
        await store.refresh(using: [Fake(q: [])], now: t.addingTimeInterval(100))
        XCTAssertEqual(store.snapshot().lastFetch, t)
        XCTAssertEqual(store.quotes(for: ["vix", "ES"]), [DeskQuote(symbol: "VIX", price: 17.45, previousClose: 17.77)])
        XCTAssertEqual(store.state(now: t.addingTimeInterval(100), marketClosed: false), .stale)
        let model = TradingDeskModel(quotes: store)
        XCTAssertEqual(model.quotes.quotes(for: ["VIX"]).count, 1)
    }

    func testNoPositionOrOrderFieldsExist() {
        let banned = ["position", "qty", "quantity", "shares", "pnl", "profit", "loss", "account", "order", "balance", "cost", "buy", "sell", "stop", "target"]
        let names = Mirror(reflecting: Quote(symbol: "ES", last: 1, change: 0, changePct: 0, prevClose: 1, ts: Date(), source: "x")).children.compactMap(\.label)
        XCTAssertEqual(Set(names), ["symbol", "last", "change", "changePct", "prevClose", "afterHours", "ts", "delayedMinutes", "source"])
        for n in names { for b in banned { XCTAssertFalse(n.lowercased().contains(b), "\(n) contains \(b)") } }
    }
}
