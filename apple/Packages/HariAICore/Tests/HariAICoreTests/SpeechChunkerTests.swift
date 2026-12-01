// Built by Hari - MIT License
import XCTest
@testable import HariAICore

final class SpeechChunkerTests: XCTestCase {
    private func run(_ parts: [String], max: Int = 400) -> [String] {
        var c = SpeechChunker(maxLength: max)
        var out: [String] = []
        for p in parts { out += c.feed(p) }
        return out + c.flush()
    }
    private func whole(_ s: String) -> [String] { run([s]) }

    func testPlainSentences() { XCTAssertEqual(whole("Hello there. How are you? I am fine!"), ["Hello there.", "How are you?", "I am fine!"]) }
    func testAbbreviations() {
        XCTAssertEqual(whole("Mr. Jones met Dr. Smith today. They talked."), ["Mr. Jones met Dr. Smith today.", "They talked."])
        XCTAssertEqual(whole("Use fruit, e.g. apples, today. That is, i.e. now, fine."), ["Use fruit, e.g. apples, today.", "That is, i.e. now, fine."])
        XCTAssertEqual(whole("Bring pens, etc. and a bag. Then go."), ["Bring pens, etc. and a bag.", "Then go."])
        XCTAssertEqual(whole("He lives in the U.S. now. She left."), ["He lives in the U.S. now.", "She left."])
    }
    func testDecimalsAndMoney() {
        XCTAssertEqual(whole("Pi is 3.14 and 4.5 today. Next."), ["Pi is 3.14 and 4.5 today.", "Next."])
        XCTAssertEqual(whole("It cost $1.2B last year. Wow."), ["It cost $1.2B last year.", "Wow."])
    }
    func testInitials() { XCTAssertEqual(whole("Then J. Smith arrived. Good."), ["Then J. Smith arrived.", "Good."]) }
    func testListMarkers() {
        XCTAssertEqual(whole("1. First item\n2. Second item\n"), ["First item", "Second item"])
        XCTAssertEqual(whole("- apples\n* pears\n"), ["apples", "pears"])
    }
    func testEllipsis() {
        XCTAssertEqual(whole("Well... maybe so. Okay."), ["Well... maybe so.", "Okay."])
        XCTAssertEqual(whole("Wait... Then he left."), ["Wait...", "Then he left."])
    }
    func testQuoteAfterPeriod() { XCTAssertEqual(whole("He said \"go home.\" Then he left."), ["He said \"go home.\"", "Then he left."]) }
    func testMarkdownStripped() {
        XCTAssertEqual(whole("This is **bold** with `code` and [a link](http://x.com/y). Done."), ["This is bold with code and a link.", "Done."])
        XCTAssertEqual(whole("# Title\nSome text.\n> quoted\n"), ["Title", "Some text.", "quoted"])
        XCTAssertEqual(whole("See https://example.com/page now."), ["See a link now."])
    }
    func testCodeBlockBecomesNote() {
        XCTAssertEqual(whole("Here is code:\n```js\nlet a = 1.5;\n```\nThat is all."), ["Here is code:", SpeechChunker.codeNote, "That is all."])
        XCTAssertEqual(whole("Before it. ```python\nprint(1)\n"), ["Before it.", SpeechChunker.codeNote])
    }
    func testNothingSpeakable() { XCTAssertEqual(whole("... \n\n---\n"), []) }

    func testStreamingTinyDeltas() {
        let text = "Dr. Smith paid $4.5 for e.g. tea. Next, he left... then came back! ```x\ncode\n``` Done here."
        let expected = whole(text)
        XCTAssertEqual(run(text.map { String($0) }), expected)
        var c = SpeechChunker()
        var first: [String] = []
        for ch in "Hello there. How" { first += c.feed(String(ch)) }
        XCTAssertEqual(first, ["Hello there."])           // emitted as soon as the next word starts
        XCTAssertEqual(c.flush(), ["How"])
    }
    func testFenceSplitAcrossDeltas() {
        XCTAssertEqual(run(["Hi there. `", "`", "`js\nx\n`", "``", " Bye."]), ["Hi there.", SpeechChunker.codeNote, "Bye."])
    }

    func testLongTextCapStreaming() {
        let text = String(repeating: "alpha beta gamma, ", count: 40)
        let out = run(text.map { String($0) })
        XCTAssertGreaterThan(out.count, 1)
        XCTAssertTrue(out.allSatisfy { $0.count <= 400 })
        XCTAssertEqual(out.joined(separator: " ").split(separator: " ").count, 120)
    }
    func testLongSentenceCapWholeAndStreamed() {
        let text = String(repeating: "word ", count: 120) + "end. Next one."
        for out in [whole(text), run(text.map { String($0) })] {
            XCTAssertTrue(out.allSatisfy { $0.count <= 400 })
            XCTAssertEqual(out.last, "Next one.")
            XCTAssertEqual(out.dropLast().joined(separator: " ").split(separator: " ").count, 121)
        }
    }

    func testSharedFixture() throws {
        struct Case: Decodable { let name: String; let input: String; let expected: [String] }
        struct Fixture: Decodable { let maxLen: Int; let cases: [Case] }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Vectors/speech-chunks.json")
        let fx = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertGreaterThan(fx.cases.count, 20)
        for c in fx.cases {
            XCTAssertEqual(run([c.input], max: fx.maxLen), c.expected, "whole: \(c.name)")
            XCTAssertEqual(run(c.input.map { String($0) }, max: fx.maxLen), c.expected, "chars: \(c.name)")
        }
    }

    func testCapPrefersLastCommaOverLaterSpace() {
        let lead = String(repeating: "w ", count: 50) + "end,"
        let text = lead + " " + String(repeating: "word ", count: 100)
        for out in [whole(text), run(text.map { String($0) })] {
            XCTAssertEqual(out.first, lead)                       // cut right after the comma at index 103
            XCTAssertTrue(out.allSatisfy { $0.count <= 400 })
            XCTAssertEqual(out.dropFirst().joined(separator: " ").split(separator: " ").count, 100)
        }
    }
    func testCapFallsBackToSpaceThenHardCut() {
        let spaced = String(repeating: "word ", count: 120)
        XCTAssertEqual(whole(spaced).first, String(repeating: "word ", count: 80).trimmingCharacters(in: .whitespaces))
        XCTAssertEqual(whole(String(repeating: "x", count: 450)), [String(repeating: "x", count: 400), String(repeating: "x", count: 50)])
    }
    func testNoAbbreviationOnlyBeforeNumber() {
        XCTAssertEqual(whole("I said no. Then he left."), ["I said no.", "Then he left."])
        XCTAssertEqual(whole("See No. 5 today. Next."), ["See No. 5 today.", "Next."])
    }
    func testInitialsDoNotMergeOrSplitWrongly() {
        XCTAssertEqual(whole("J. R. R. Tolkien wrote it. Next."), ["J. R. R. Tolkien wrote it.", "Next."])
        XCTAssertEqual(whole("So did I. Then he left."), ["So did I.", "Then he left."])
        // streaming: the initial waits for the next word instead of splitting early
        var c = SpeechChunker()
        XCTAssertEqual(c.feed("Then J. "), [])
        XCTAssertEqual(c.feed("Smith left. Ok"), ["Then J. Smith left."])
    }
}
