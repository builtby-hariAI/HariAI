// Built by Hari - MIT License
import XCTest
import HariAICore
@testable import HariAIDock

final class MonitorTests: XCTestCase {
    func testRingBufferDropsOldest() {
        var r = RingBuffer<Int>(capacity: 3)
        for i in 1...5 { r.append(i) }
        XCTAssertEqual(r.elements, [3, 4, 5])
    }

    func testSeriesMemoryBounded() {
        var s = TieredSeries()
        for i in 0..<200_000 { s.add(t: Double(i), v: Double(i % 90)) }
        XCTAssertLessThanOrEqual(s.totalStoredPoints, 600 + 120 + 288 + 3)
    }

    func testDownsampleCapsPointsAndAverages() {
        let pts = (0..<600).map { SeriesPoint(t: Double($0), v: 10) }
        let d = Downsample.average(pts, from: 0, to: 600, maxPoints: 60)
        XCTAssertEqual(d.count, 60)
        XCTAssertTrue(d.allSatisfy { $0.v == 10 })
        let m = MonitorModel()
        for i in 0..<3600 { m.ingestPC(MonitorPCSample(gpuTemp: 60), now: Date(timeIntervalSince1970: Double(i))) }
        let p = m.points(.pcGPUTemp, range: .oneHour, now: Date(timeIntervalSince1970: 3600), maxPoints: 30)
        XCTAssertLessThanOrEqual(p.count, 30); XCTAssertFalse(p.isEmpty)
    }

    func testUnknownValuesLeaveGapsNotZeros() {
        let m = MonitorModel()
        m.ingestPC(MonitorPCSample(gpuTemp: nil), now: Date(timeIntervalSince1970: 10))
        XCTAssertTrue(m.points(.pcGPUTemp, range: .tenMinutes, now: Date(timeIntervalSince1970: 11)).isEmpty)
        let f = m.frame(range: .tenMinutes, now: Date(timeIntervalSince1970: 11))
        XCTAssertEqual(f.charts[0].latestText, MonitorText.dash)
        XCTAssertTrue(f.pcLines[0].contains(MonitorText.dash))
    }

    func testTemperatureThresholds() {
        var o = MonitorOptions()
        let pc = MonitorPCSample(gpuTemp: 85, cpuTemp: 84)
        XCTAssertEqual(MonitorThresholds.warnings(pc: pc, mac: nil, options: o), [.pcGPUHot(85)])
        o.tempWarn = .c90
        XCTAssertTrue(MonitorThresholds.warnings(pc: pc, mac: nil, options: o).isEmpty)
        XCTAssertEqual(MonitorThresholds.warnings(pc: MonitorPCSample(gpuTemp: 91), mac: nil, options: o), [.pcGPUHot(91)])
    }

    func testDriveFullThresholds() {
        let mac = MacSensors(drives: [MacDrive(name: "Macintosh HD", usedFraction: 0.9), MacDrive(name: "Data", usedFraction: 0.79)])
        var o = MonitorOptions()
        XCTAssertEqual(MonitorThresholds.warnings(pc: nil, mac: mac, options: o), [.driveFull(name: "Macintosh HD", percent: 90)])
        o.driveFull = .p80
        XCTAssertEqual(MonitorThresholds.warnings(pc: nil, mac: mac, options: o).count, 1)
        o.driveFull = .p95
        XCTAssertTrue(MonitorThresholds.warnings(pc: nil, mac: mac, options: o).isEmpty)
    }

    func testAutoSwitchFiresOnceOnGamingStart() {
        let m = MonitorModel()
        let t = Date(timeIntervalSince1970: 1)
        XCTAssertTrue(m.ingestPC(MonitorPCSample(gaming: false), now: t).isEmpty)
        XCTAssertEqual(m.ingestPC(MonitorPCSample(gaming: true, game: "Doom"), now: t), [.pcStartedGaming(game: "Doom")])
        XCTAssertTrue(m.ingestPC(MonitorPCSample(gaming: true, game: "Doom"), now: t).isEmpty)
        XCTAssertTrue(m.ingestPC(MonitorPCSample(gaming: false), now: t).isEmpty)
        XCTAssertEqual(m.ingestPC(MonitorPCSample(gaming: true), now: t).count, 1)
    }

    func testAutoSwitchOffAndPCLostRearm() {
        let m = MonitorModel(options: MonitorOptions(autoSwitchOnGaming: false))
        let t = Date(timeIntervalSince1970: 1)
        XCTAssertTrue(m.ingestPC(MonitorPCSample(gaming: true), now: t).isEmpty)
        m.options.autoSwitchOnGaming = true
        m.pcLost()
        XCTAssertEqual(m.ingestPC(MonitorPCSample(gaming: true), now: t).count, 1)
    }

    func testBannerAndMissingFeedFieldsShowDashes() {
        let m = MonitorModel()
        let t = Date(timeIntervalSince1970: 1)
        m.ingestPC(MonitorPCSample(gpuTemp: 71, gaming: true, game: "Doom"), now: t)
        let f = m.frame(range: .oneHour, now: t)
        XCTAssertEqual(f.banner, "Doom \u{00B7} GPU 71 \u{00B0}C \u{00B7} FPS \u{2014}")
        XCTAssertTrue(f.pcLines[2].contains(MonitorText.dash))
        XCTAssertEqual(f.pcLines[3], "Top \u{2014}")
    }

    func testMacSensorsAndFans() {
        struct P: MacSensorsProvider {
            func macSensors() -> MacSensors? {
                MacSensors(cpuLoad: 20, cpuTemp: 88, memoryPressure: .warning, watts: 12.34,
                           drives: [], fans: [MacFan(name: "Fan 1", rpm: 3000, maxRPM: 6000), MacFan(name: "Fan 2", rpm: 1000)])
            }
        }
        let m = MonitorModel(mac: P())
        let t = Date(timeIntervalSince1970: 5)
        m.pollMac(now: t)
        let f = m.frame(range: .tenMinutes, now: t)
        XCTAssertEqual(f.fans[0].fraction, 0.5)
        XCTAssertNil(f.fans[1].fraction)
        XCTAssertEqual(f.warnings, ["Mac 88 \u{00B0}C"])
        XCTAssertTrue(f.macLines.contains("Memory Warning"))
        XCTAssertFalse(m.points(.macCPU, range: .tenMinutes, now: t).isEmpty)
    }
}
