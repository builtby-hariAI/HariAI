// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class SettingsPagesTests: XCTestCase {
    func testEveryTopicHasAtLeastOneControl() {
        for platform in [SettingsPlatform.mac, .ios] {
            let topics = SettingsLayout.topics(platform: platform)
            XCTAssertFalse(topics.isEmpty)
            for t in topics {
                for peers in [0, 1, 9] {
                    XCTAssertFalse(SettingsLayout.controls(for: t.id, platform: platform, peerCount: peers).isEmpty, "\(t.id) \(platform)")
                }
            }
        }
    }

    func testMacOnlyTopicsAreHiddenOnIOS() {
        let ios = Set(SettingsLayout.topics(platform: .ios).map(\.id))
        XCTAssertFalse(ios.contains(.claudeCode))
        XCTAssertFalse(ios.contains(.localModel))
        let mac = Set(SettingsLayout.topics(platform: .mac).map(\.id))
        XCTAssertEqual(mac, Set(SettingsTopicID.allCases))
    }

    func testTopicTitlesAndSymbolsAreUnique() {
        let t = SettingsLayout.allTopics
        XCTAssertEqual(Set(t.map(\.id)).count, t.count)
        XCTAssertEqual(Set(t.map(\.title)).count, t.count)
        XCTAssertTrue(t.allSatisfy { !$0.symbol.isEmpty && !$0.title.isEmpty })
    }

    func testEveryControlFitsAPageAndNothingIsLost() {
        for platform in [SettingsPlatform.mac, .ios] {
            let cap = SettingsLayout.panelCapacity(platform)
            for t in SettingsLayout.topics(platform: platform) {
                let controls = SettingsLayout.controls(for: t.id, platform: platform, peerCount: 7)
                let pages = SettingsLayout.pages(controls, capacity: cap)
                XCTAssertEqual(pages.flatMap { $0 }, controls)
                for p in pages { XCTAssertLessThanOrEqual(p.reduce(0) { $0 + $1.rows }, cap, "\(t.id)") }
            }
        }
    }

    func testSplitsIntoPagesInOrder() {
        let controls: [SettingsControl] = [.dryRun, .undoLast, .routeMode, .ollamaModel, .devicesEnabled]
        XCTAssertEqual(SettingsLayout.pages(controls, capacity: 2).map(\.count), [2, 2, 1])
        XCTAssertEqual(SettingsLayout.pages(controls, capacity: 5).count, 1)
    }

    func testTallControlIsNotSplitOrDropped() {
        let pages = SettingsLayout.pages([.dryRun, .pairWithDevice, .undoLast], capacity: 2)
        XCTAssertEqual(pages, [[.dryRun], [.pairWithDevice], [.undoLast]])
    }

    func testEmptyControlsGiveOneEmptyPage() {
        XCTAssertEqual(SettingsLayout.pages([], capacity: 4), [[]])
        XCTAssertEqual(SettingsLayout.pages([.dryRun], capacity: 0).count, 1)
    }

    func testManyPeersSpillOntoMorePages() {
        let few = SettingsLayout.pages(SettingsLayout.controls(for: .pairedDevices, platform: .mac, peerCount: 1), capacity: 6)
        let many = SettingsLayout.pages(SettingsLayout.controls(for: .pairedDevices, platform: .mac, peerCount: 12), capacity: 6)
        XCTAssertEqual(few.count, 1)
        XCTAssertGreaterThan(many.count, 1)
    }

    func testPagerBounds() {
        var p = SettingsPager(topicCount: 5, pageCount: 3)
        XCTAssertFalse(p.hasPrevious); XCTAssertTrue(p.hasNext)
        p.previousPage(); XCTAssertEqual(p.page, 0)
        p.nextPage(); p.nextPage(); p.nextPage()
        XCTAssertEqual(p.page, 2); XCTAssertFalse(p.hasNext); XCTAssertTrue(p.hasPrevious)
        XCTAssertEqual(p.label, "Page 3 of 3")
    }

    func testSinglePageHasNoLabelOrButtons() {
        let p = SettingsPager(topicCount: 3, pageCount: 1)
        XCTAssertNil(p.label); XCTAssertFalse(p.hasNext); XCTAssertFalse(p.hasPrevious)
    }

    func testSelectingATopicResetsThePage() {
        var p = SettingsPager(topicCount: 4, pageCount: 3, topicIndex: 1, page: 2)
        p.select(topic: 3, pageCount: 2)
        XCTAssertEqual(p.topicIndex, 3); XCTAssertEqual(p.page, 0); XCTAssertEqual(p.pageCount, 2)
        p.select(topic: 99, pageCount: 0)
        XCTAssertEqual(p.topicIndex, 3); XCTAssertEqual(p.pageCount, 1)
    }

    func testTopicMovingWraps() {
        let p = SettingsPager(topicCount: 4, topicIndex: 0)
        XCTAssertEqual(p.topicIndex(moving: -1), 3)
        XCTAssertEqual(p.topicIndex(moving: 1), 1)
        XCTAssertEqual(SettingsPager(topicCount: 4, topicIndex: 3).topicIndex(moving: 1), 0)
    }

    func testUpdateKeepsPageInRange() {
        var p = SettingsPager(topicCount: 2, pageCount: 3, page: 2)
        p.update(pageCount: 1)
        XCTAssertEqual(p.page, 0)
    }

    func testRowsNeverExceedCapacityUnlessAloneOnAPage() {
        for cap in 1...8 {
            for platform in [SettingsPlatform.mac, .ios] {
                for t in SettingsLayout.topics(platform: platform) {
                    let pages = SettingsLayout.pages(SettingsLayout.controls(for: t.id, platform: platform, peerCount: 5), capacity: cap)
                    for p in pages {
                        let rows = p.reduce(0) { $0 + $1.rows }
                        XCTAssertTrue(rows <= cap || p.count == 1, "\(t.id) cap \(cap)")
                    }
                }
            }
        }
        XCTAssertEqual(SettingsLayout.pages([.pairWithDevice], capacity: 1), [[.pairWithDevice]])
    }

    func testPairingControlAndItsButtonShareAPage() {
        // The host field, the pair button and the code + Confirm row are one control, so they can never be split.
        for cap in 1...8 {
            let pages = SettingsLayout.pages(SettingsLayout.controls(for: .pairing, platform: .ios), capacity: cap)
            XCTAssertEqual(pages.filter { $0.contains(.pairWithDevice) }.count, 1)
        }
    }

    func testPageIndexFindsTheControl() {
        let pages = SettingsLayout.pages([.dryRun, .undoLast, .routeMode], capacity: 1)
        XCTAssertEqual(SettingsLayout.pageIndex(of: .routeMode, in: pages), 2)
        XCTAssertNil(SettingsLayout.pageIndex(of: .apiKey, in: pages))
    }

    func testPagerFollowsPagesAndShowClamps() {
        var p = SettingsPager(topicCount: 2, pageCount: 1)
        let three: [[SettingsControl]] = [[.dryRun], [.undoLast], [.routeMode]]
        p.update(pages: three)
        XCTAssertEqual(p.pageCount, 3)
        p.show(page: 9); XCTAssertEqual(p.page, 2)
        p.update(pages: [[.dryRun]]); XCTAssertEqual(p.page, 0)
        p.select(topic: 1, pages: three); XCTAssertEqual(p.pageCount, 3); XCTAssertEqual(p.topicIndex, 1)
    }

    func testShortcutNamesAreValidated() {
        let r = SettingsValidation.shortcutNames(from: " Morning Focus, Dark_Mode ,morning-1, Morning Focus,,bad/name, rm -rf; x, ")
        XCTAssertEqual(r.accepted, ["Morning Focus", "Dark_Mode", "morning-1"])
        XCTAssertEqual(r.rejected, ["bad/name", "rm -rf; x"])
    }

    func testShortcutNamesCapLengthAndCount() {
        let long = String(repeating: "a", count: 61)
        let ok = String(repeating: "a", count: 60)
        let r = SettingsValidation.shortcutNames(from: "\(long),\(ok)")
        XCTAssertEqual(r.accepted, [ok]); XCTAssertEqual(r.rejected, [long])
        let many = (0..<60).map { "s\($0)" }.joined(separator: ",")
        let m = SettingsValidation.shortcutNames(from: many)
        XCTAssertEqual(m.accepted.count, 50)
        XCTAssertEqual(m.rejected.count, 10)
        XCTAssertEqual(SettingsValidation.shortcutNames(from: "").accepted, [])
    }

    func testOllamaURLMustBeHTTPWithAHost() {
        XCTAssertEqual(SettingsValidation.ollamaURL(" http://127.0.0.1:11434 "), "http://127.0.0.1:11434")
        XCTAssertEqual(SettingsValidation.ollamaURL("https://example.com"), "https://example.com")
        for bad in ["", "   ", "127.0.0.1:11434", "ftp://host", "file:///etc/passwd", "http://", "http:// bad host", "javascript:alert(1)", "localhost"] {
            XCTAssertNil(SettingsValidation.ollamaURL(bad), bad)
        }
    }

    func testPersonaNotesAreCapped() {
        let long = String(repeating: "x", count: 2500)
        XCTAssertEqual(SettingsValidation.personaNotes(long).count, 2000)
        XCTAssertEqual(SettingsValidation.personaNotes("hi"), "hi")
        let store = SettingsStore(url: nil)
        store.update { $0.personaNotes = long }
        XCTAssertEqual(store.values.personaNotes.count, 2000)
    }

    func testPairHostAndCodeValidation() {
        XCTAssertEqual(SettingsValidation.pairHost("  mac-mini.local \n"), "mac-mini.local")
        XCTAssertTrue(SettingsValidation.isValidPairingCode("012345"))
        for bad in ["", "12345", "1234567", "12a456", "12 456", "١٢٣٤٥٦"] {
            XCTAssertFalse(SettingsValidation.isValidPairingCode(bad), bad)
        }
        XCTAssertEqual(SettingsValidation.pairingCodeInput("12-34 56 789"), "123456")
    }

    // MARK: Paging on measured heights

    func testMeasuredHeightsFillPagesInOrder() {
        let cs: [SettingsControl] = [.assistantName, .personality, .routeMode, .dryRun]
        let h: [SettingsControl: Double] = [.assistantName: 40, .personality: 40, .routeMode: 40, .dryRun: 40]
        let pages = SettingsLayout.pages(cs, heights: h, available: 100, fallbackRowHeight: 44)
        XCTAssertEqual(pages, [[.assistantName, .personality], [.routeMode, .dryRun]])
    }

    func testExactFitStaysOnOnePage() {
        let cs: [SettingsControl] = [.dryRun, .undoLast]
        let pages = SettingsLayout.pages(cs, heights: [.dryRun: 50, .undoLast: 50], available: 100, fallbackRowHeight: 44)
        XCTAssertEqual(pages.count, 1)
    }

    func testTallControlAtLargeTextMovesToItsOwnPage() {
        // Large text: the pairing control grows to 3 normal-size rows' worth while the rest stay small.
        let cs: [SettingsControl] = [.showPairingCode, .pairWithDevice]
        let h: [SettingsControl: Double] = [.showPairingCode: 60, .pairWithDevice: 150]
        let pages = SettingsLayout.pages(cs, heights: h, available: 180, fallbackRowHeight: 44)
        XCTAssertEqual(pages, [[.showPairingCode], [.pairWithDevice]])
    }

    func testOversizedSingleRowGetsOwnPageAndIsKept() {
        let cs: [SettingsControl] = [.dryRun, .pairWithDevice, .undoLast]
        let h: [SettingsControl: Double] = [.dryRun: 40, .pairWithDevice: 500, .undoLast: 40]
        let pages = SettingsLayout.pages(cs, heights: h, available: 200, fallbackRowHeight: 44)
        XCTAssertEqual(pages, [[.dryRun], [.pairWithDevice], [.undoLast]])
        XCTAssertEqual(pages.flatMap { $0 }, cs)
    }

    func testKeyboardReducedHeightGivesMorePages() {
        let cs: [SettingsControl] = [.useClaudeAPI, .apiKey]
        let h: [SettingsControl: Double] = [.useClaudeAPI: 44, .apiKey: 110]
        XCTAssertEqual(SettingsLayout.pages(cs, heights: h, available: 300, fallbackRowHeight: 44).count, 1)
        // Keyboard up: only 120 points left.
        let reduced = SettingsLayout.pages(cs, heights: h, available: 120, fallbackRowHeight: 44)
        XCTAssertEqual(reduced, [[.useClaudeAPI], [.apiKey]])
        // The 3-row pairing control alone still gets a page, even if the keyboard leaves less than its height.
        XCTAssertEqual(SettingsLayout.pages([.pairWithDevice], heights: [.pairWithDevice: 150], available: 90, fallbackRowHeight: 44), [[.pairWithDevice]])
    }

    func testUnmeasuredControlsUseRowEstimate() {
        // pairWithDevice = 3 rows * 40 = 120; apiKey = 2 rows * 40 = 80.
        let pages = SettingsLayout.pages([.pairWithDevice, .apiKey], heights: [:], available: 150, fallbackRowHeight: 40)
        XCTAssertEqual(pages, [[.pairWithDevice], [.apiKey]])
    }

    func testEmptyInputGivesOneEmptyPage() {
        XCTAssertEqual(SettingsLayout.pages([], heights: [:], available: 100, fallbackRowHeight: 44), [[]])
    }

    func testZeroAvailableStillKeepsEveryControl() {
        let cs: [SettingsControl] = [.dryRun, .undoLast]
        let pages = SettingsLayout.pages(cs, heights: [.dryRun: 40, .undoLast: 40], available: 0, fallbackRowHeight: 44)
        XCTAssertEqual(pages.flatMap { $0 }, cs)
        XCTAssertEqual(pages.count, 2)
    }
}
