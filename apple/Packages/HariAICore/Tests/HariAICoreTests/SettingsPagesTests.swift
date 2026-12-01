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
        let controls: [SettingsControl] = [.dryRun, .undoLast, .routeMode, .lanMode, .devicesEnabled]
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
}
