// Built by Hari - MIT License
import XCTest
import Foundation
import HariAICore
@testable import HariAIDock

// Coverage gaps in StatsHistory (tiers, downsampling edges) and MonitorModel (unit text, fan clamps, nil sources).

private struct CoverageMacProvider: MacSensorsProvider {
    let sensors: MacSensors
    func macSensors() -> MacSensors? { sensors }
}

final class CoverageStatsHistoryTests: XCTestCase {
    func testRingBufferZeroCapacityClampsToOne() {
        var r = RingBuffer<Int>(capacity: 0)
        XCTAssertEqual(r.capacity, 1)
        r.append(1); r.append(2)
        XCTAssertEqual(r.count, 1)
        XCTAssertEqual(r.elements, [2])
    }

    func testRingBufferPartialFillKeepsOrder() {
        var r = RingBuffer<Int>(capacity: 4)
        r.append(7); r.append(8)
        XCTAssertEqual(r.count, 2)
        XCTAssertEqual(r.elements, [7, 8])
    }

    func testMonitorRangeSecondsAndLabels() {
        XCTAssertEqual(MonitorRange.tenMinutes.seconds, 600)
        XCTAssertEqual(MonitorRange.oneHour.seconds, 3600)
        XCTAssertEqual(MonitorRange.twentyFourHours.seconds, 86400)
        XCTAssertEqual(MonitorRange.tenMinutes.label, "10 min")
        XCTAssertEqual(MonitorRange.oneHour.label, "1 h")
        XCTAssertEqual(MonitorRange.twentyFourHours.label, "24 h")
    }

    func testSamplesInOneBucketAreAveraged() {
        var s = TieredSeries()
        s.add(t: 0.2, v: 10)
        s.add(t: 0.7, v: 20)
        XCTAssertEqual(s.points(.tenMinutes, now: 1), [SeriesPoint(t: 0, v: 15)])
    }

    func testOneHourTierUsesThirtySecondBuckets() {
        var s = TieredSeries()
        for t in 0..<3600 { s.add(t: Double(t), v: Double(t)) }
        let p = s.points(.oneHour, now: 3600, maxPoints: 120)
        XCTAssertEqual(p.count, 120)
        XCTAssertEqual(p.first, SeriesPoint(t: 0, v: 14.5))        // average of 0...29
        XCTAssertEqual(p.last, SeriesPoint(t: 3570, v: 3584.5))    // the bucket still filling
    }

    func testTwentyFourHourTierIsFiveMinuteBuckets() {
        var s = TieredSeries()
        for t in stride(from: 0, to: 86400, by: 60) { s.add(t: Double(t), v: 1) }
        let p = s.points(.twentyFourHours, now: 86400, maxPoints: 288)
        XCTAssertEqual(p.count, 288)
        XCTAssertEqual(p.first?.t, 0)
        XCTAssertTrue(p.allSatisfy { $0.v == 1 })
    }

    func testPointsOlderThanTheRangeAreLeftOut() {
        var s = TieredSeries()
        s.add(t: 0, v: 1)
        XCTAssertTrue(s.points(.tenMinutes, now: 2000).isEmpty)
    }

    func testNonFiniteSamplesAreIgnored() {
        var s = TieredSeries()
        s.add(t: .nan, v: 1)
        s.add(t: 1, v: .infinity)
        s.add(t: 1, v: .nan)
        XCTAssertEqual(s.totalStoredPoints, 0)
    }

    func testDownsampleReturnsInputWhenAlreadySmallEnough() {
        let pts = [SeriesPoint(t: 0, v: 1), SeriesPoint(t: 5, v: 2)]
        XCTAssertEqual(Downsample.average(pts, from: 0, to: 10, maxPoints: 2), pts)
    }

    func testDownsampleDegenerateInputsGiveNothing() {
        let pts = [SeriesPoint(t: 1, v: 1)]
        XCTAssertTrue(Downsample.average([], from: 0, to: 10, maxPoints: 5).isEmpty)
        XCTAssertTrue(Downsample.average(pts, from: 0, to: 10, maxPoints: 0).isEmpty)
        XCTAssertTrue(Downsample.average(pts, from: 5, to: 5, maxPoints: 3).isEmpty)
        XCTAssertTrue(Downsample.average(pts, from: 10, to: 0, maxPoints: 3).isEmpty)
    }

    func testDownsampleClampsPointsOutsideTheWindow() {
        let pts = [SeriesPoint(t: -5, v: 1), SeriesPoint(t: 50, v: 3), SeriesPoint(t: 3, v: 5)]
        let d = Downsample.average(pts, from: 0, to: 10, maxPoints: 2)
        XCTAssertEqual(d, [SeriesPoint(t: 2.5, v: 3), SeriesPoint(t: 7.5, v: 3)])
    }

    func testDownsampleSkipsEmptySlotsKeepingGaps() {
        // five points into four slots of 2.5 s (more points than slots, so it buckets): slots 1 and 2 are empty and produce no point
        let pts = [SeriesPoint(t: 0, v: 1), SeriesPoint(t: 0.5, v: 3), SeriesPoint(t: 9, v: 5),
                   SeriesPoint(t: 9.5, v: 7), SeriesPoint(t: 9.9, v: 9)]
        let d = Downsample.average(pts, from: 0, to: 10, maxPoints: 4)
        XCTAssertEqual(d, [SeriesPoint(t: 1.25, v: 2), SeriesPoint(t: 8.75, v: 7)])
    }
}

final class CoverageMonitorTests: XCTestCase {
    private let t = Date(timeIntervalSince1970: 100)

    // MARK: text formatting

    func testNetworkUnitsSwitchAtOneThousandKbps() {
        let m = MonitorModel()
        m.ingestPC(MonitorPCSample(netDownKbps: 999, netUpKbps: 1000), now: t)
        let f = m.frame(range: .tenMinutes, now: t)
        XCTAssertEqual(f.pcLines[2], "Net \u{2193} 999 kbps \u{2191} 1.0 Mbps")
    }

    func testTopAppsShowThreeWithOptionalPercent() {
        let m = MonitorModel()
        let apps = [MonitorApp(name: "A", percent: 10), MonitorApp(name: "B"),
                    MonitorApp(name: "C", percent: 5), MonitorApp(name: "D", percent: 1)]
        m.ingestPC(MonitorPCSample(topApps: apps), now: t)
        XCTAssertEqual(m.frame(range: .tenMinutes, now: t).pcLines[3], "Top A 10%, B, C 5%")
    }

    func testBannerShowsFPSWhenKnownAndClearsWhenNotGaming() {
        let m = MonitorModel()
        m.ingestPC(MonitorPCSample(gpuTemp: 71, gaming: true, game: "Doom", fps: 144), now: t)
        XCTAssertEqual(m.frame(range: .tenMinutes, now: t).banner, "Doom \u{00B7} GPU 71 \u{00B0}C \u{00B7} 144 FPS")
        m.ingestPC(MonitorPCSample(gpuTemp: 71, gaming: false), now: t)
        XCTAssertNil(m.frame(range: .tenMinutes, now: t).banner)
    }

    func testPowerAndMemoryWords() {
        let m = MonitorModel(mac: CoverageMacProvider(sensors: MacSensors(memoryPressure: .critical, watts: 12.34)))
        m.pollMac(now: t)
        let lines = m.frame(range: .tenMinutes, now: t).macLines
        XCTAssertEqual(lines[1], "Memory Critical")
        XCTAssertEqual(lines[2], "Power 12.3 W")
    }

    func testNoMacProviderGivesDashesAndNoDriveLines() {
        let m = MonitorModel()
        m.pollMac(now: t)
        XCTAssertEqual(m.frame(range: .tenMinutes, now: t).macLines,
                       ["CPU \u{2014} \u{00B7} \u{2014}", "Memory \u{2014}", "Power \u{2014}"])
    }

    func testDriveRowsRoundToWholePercent() {
        let m = MonitorModel(mac: CoverageMacProvider(sensors: MacSensors(drives: [MacDrive(name: "Data", usedFraction: 0.8951)])))
        m.pollMac(now: t)
        XCTAssertEqual(m.frame(range: .tenMinutes, now: t).macLines.last, "Data 90%")
    }

    func testFanPercentClampsAndNeedsMax() {
        XCTAssertEqual(MacFan(name: "F", rpm: 9000, maxRPM: 6000).percent, 100)
        XCTAssertEqual(MacFan(name: "F", rpm: 0, maxRPM: 6000).percent, 0)
        XCTAssertNil(MacFan(name: "F", rpm: 1000, maxRPM: 0).percent)
        XCTAssertNil(MacFan(name: "F", rpm: 1000).percent)
        let m = MonitorModel(mac: CoverageMacProvider(sensors: MacSensors(fans: [MacFan(name: "Fan 1", rpm: 9000, maxRPM: 6000)])))
        m.pollMac(now: t)
        let row = m.frame(range: .tenMinutes, now: t).fans[0]
        XCTAssertEqual(row.rpmText, "9000 RPM")
        XCTAssertEqual(row.fraction, 1.0)
    }

    func testWarningText() {
        XCTAssertEqual(MonitorWarning.pcGPUHot(85).text, "PC GPU 85 \u{00B0}C")
        XCTAssertEqual(MonitorWarning.pcCPUHot(90).text, "PC CPU 90 \u{00B0}C")
        XCTAssertEqual(MonitorWarning.macHot(88).text, "Mac 88 \u{00B0}C")
        XCTAssertEqual(MonitorWarning.driveFull(name: "Data", percent: 90).text, "Data 90% full")
    }

    // MARK: thresholds

    func testPCCPUAndMacTemperatureBoundaries() {
        let o = MonitorOptions()
        XCTAssertEqual(MonitorThresholds.warnings(pc: MonitorPCSample(cpuTemp: 85), mac: nil, options: o), [.pcCPUHot(85)])
        XCTAssertEqual(MonitorThresholds.warnings(pc: nil, mac: MacSensors(cpuTemp: 85), options: o), [.macHot(85)])
        XCTAssertTrue(MonitorThresholds.warnings(pc: nil, mac: MacSensors(cpuTemp: 84), options: o).isEmpty)
    }

    func testGPUExactlyNinetyWarnsOnTheNinetySetting() {
        var o = MonitorOptions()
        o.tempWarn = .c90
        XCTAssertEqual(MonitorThresholds.warnings(pc: MonitorPCSample(gpuTemp: 90), mac: nil, options: o), [.pcGPUHot(90)])
    }

    func testDriveJustBelowNinetyIsQuiet() {
        let o = MonitorOptions()
        XCTAssertTrue(MonitorThresholds.warnings(pc: nil, mac: MacSensors(drives: [MacDrive(name: "Data", usedFraction: 0.8949)]), options: o).isEmpty)
        XCTAssertEqual(MonitorThresholds.warnings(pc: nil, mac: MacSensors(drives: [MacDrive(name: "Data", usedFraction: 0.8951)]), options: o),
                       [.driveFull(name: "Data", percent: 90)])
    }

    func testWarningsComeOutInSourceOrder() {
        let w = MonitorThresholds.warnings(pc: MonitorPCSample(gpuTemp: 95, cpuTemp: 95),
                                           mac: MacSensors(cpuTemp: 95, drives: [MacDrive(name: "D", usedFraction: 1)]),
                                           options: MonitorOptions())
        XCTAssertEqual(w, [.pcGPUHot(95), .pcCPUHot(95), .macHot(95), .driveFull(name: "D", percent: 100)])
    }

    // MARK: auto switch and lifecycle

    func testAutoSwitchUnknownGamingRearmsAndDisabledStillTracks() {
        var a = MonitorAutoSwitch()
        XCTAssertEqual(a.update(gaming: true, game: "X", enabled: true), .pcStartedGaming(game: "X"))
        XCTAssertNil(a.update(gaming: nil, game: nil, enabled: true))
        XCTAssertEqual(a.update(gaming: true, game: nil, enabled: true), .pcStartedGaming(game: nil))
        XCTAssertNil(a.update(gaming: true, game: nil, enabled: false))
        XCTAssertNil(a.update(gaming: false, game: nil, enabled: true))
        XCTAssertNil(a.update(gaming: true, game: nil, enabled: false))
    }

    func testPCLostClearsLiveNumbersButKeepsHistoryAndBanner() {
        let m = MonitorModel()
        m.ingestPC(MonitorPCSample(gpuTemp: 60, gaming: true, game: "Doom"), now: t)
        m.pcLost()
        let f = m.frame(range: .tenMinutes, now: t)
        XCTAssertNil(f.banner)
        XCTAssertEqual(f.pcLines[0], "GPU \u{2014} \u{00B7} \u{2014}")
        XCTAssertEqual(m.points(.pcGPUTemp, range: .tenMinutes, now: t).count, 1)
    }

    func testEmptyModelFrameHasSixDashedChartsAndNoBanner() {
        let f = MonitorModel().frame(range: .oneHour, now: t)
        XCTAssertNil(f.banner)
        XCTAssertTrue(f.warnings.isEmpty)
        XCTAssertTrue(f.fans.isEmpty)
        XCTAssertEqual(f.charts.count, 6)
        for c in f.charts {
            XCTAssertTrue(c.points.isEmpty)
            XCTAssertEqual(c.minValue, 0); XCTAssertEqual(c.maxValue, 0)
            XCTAssertEqual(c.latestText, MonitorText.dash)
        }
    }

    // MARK: options decoding

    func testOptionsDecodeTolerantlyPerKey() throws {
        let bad = Data(#"{"tempWarn":999,"driveFull":80,"autoSwitchOnGaming":false}"#.utf8)
        let o = try JSONDecoder().decode(MonitorOptions.self, from: bad)
        XCTAssertEqual(o.tempWarn, .c85)
        XCTAssertEqual(o.driveFull, .p80)
        XCTAssertFalse(o.autoSwitchOnGaming)

        let partial = Data(#"{"tempWarn":90}"#.utf8)
        let p = try JSONDecoder().decode(MonitorOptions.self, from: partial)
        XCTAssertEqual(p.tempWarn, .c90)
        XCTAssertEqual(p.driveFull, .p90)
        XCTAssertTrue(p.autoSwitchOnGaming)
    }
}
