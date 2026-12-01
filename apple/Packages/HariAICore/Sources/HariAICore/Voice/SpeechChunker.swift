// Built by Hari - MIT License
import Foundation

/// Streaming sentence chunker for speech out. Feed partial LLM text deltas; get back complete speakable
/// chunks as soon as a sentence ends, then call `flush()` at the end of the reply.
///
/// Port of the Windows SentenceSplitter (win/ai/voice/src/speech-stream.js) so both platforms speak the same
/// chunks. Rules: abbreviations (Mr., Dr., e.g., i.e., etc., U.S.), decimals and money (4.5, $1.2B), initials,
/// list markers ("1." "-" "*"), ellipses, quotes after a period, markdown stripped, a fenced code block becomes
/// one "There is a code block on screen." note, and no chunk is longer than `maxLength` (cut at the last
/// space). One difference from the JS: the cap also applies to a single finished sentence.
public struct SpeechChunker {
    public static let codeNote = "There is a code block on screen."
    public static let defaultMaxLength = 400

    private static let abbreviations: Set<String> = [
        "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "eg", "ie", "e.g", "i.e", "no", "fig", "approx",
        "inc", "ltd", "co", "u.s", "a.m", "p.m", "mt", "gen", "col", "lt", "sgt", "capt", "rev", "hon", "cf", "al",
    ]

    public let maxLength: Int
    private var buf: [Unicode.Scalar] = []
    private var carry: [Unicode.Scalar] = []
    private var inCode = false

    public init(maxLength: Int = SpeechChunker.defaultMaxLength) {
        self.maxLength = max(50, maxLength)
    }

    /// Add a text delta; returns the chunks that are now complete (possibly none).
    public mutating func feed(_ text: String) -> [String] {
        var out: [String] = []
        var s = carry + Array(text.unicodeScalars)
        carry = []
        let fence: [Unicode.Scalar] = ["`", "`", "`"]
        while let i = Self.find(fence, in: s) {
            if !inCode {
                buf += s[0..<i]
                drain(&out, final: true)
                out.append(Self.codeNote)
                inCode = true
            } else {
                inCode = false
            }
            s = Array(s[(i + 3)...])
        }
        // A fence can be split across deltas: hold back trailing backticks.
        var held = 0
        while held < 2, held < s.count, s[s.count - 1 - held] == "`" { held += 1 }
        if held > 0 { carry = Array(s[(s.count - held)...]); s.removeLast(held) }
        if !inCode { buf += s; drain(&out, final: false) }
        return out
    }

    /// End of the reply: returns whatever is left and resets for the next reply.
    public mutating func flush() -> [String] {
        var out: [String] = []
        if !carry.isEmpty && !inCode { buf += carry }
        carry = []
        drain(&out, final: true)
        inCode = false
        return out
    }

    // MARK: internals

    private static func find(_ needle: [Unicode.Scalar], in hay: [Unicode.Scalar]) -> Int? {
        guard hay.count >= needle.count else { return nil }
        for i in 0...(hay.count - needle.count) where Array(hay[i..<(i + needle.count)]) == needle { return i }
        return nil
    }

    private static func string(_ s: ArraySlice<Unicode.Scalar>) -> String {
        var v = String.UnicodeScalarView()
        v.append(contentsOf: s)
        return String(v)
    }

    private func emit(_ out: inout [String], _ raw: ArraySlice<Unicode.Scalar>) {
        var c = Self.clean(Self.string(raw))
        while c.unicodeScalars.count > maxLength {
            let sc = Array(c.unicodeScalars)
            let cut = capCut(sc) ?? maxLength                       // no space at all: hard cut
            let head = Self.trim(Self.string(sc[0..<cut]))
            if !head.isEmpty { out.append(head) }
            c = Self.trim(Self.string(sc[cut...]))
        }
        if !c.isEmpty { out.append(c) }
    }

    /// Where to cut text longer than the cap: just after the LAST comma that fits (chunk keeps the comma),
    /// else at the last space that fits. nil when there is neither (past the first 40 characters).
    private func capCut(_ s: [Unicode.Scalar]) -> Int? {
        guard s.count > maxLength else { return nil }
        var i = maxLength - 1
        while i > 40 { if s[i] == "," { return i + 1 }; i -= 1 }
        i = maxLength
        while i > 40 { if s[i] == " " { return i }; i -= 1 }
        return nil
    }

    private mutating func drain(_ out: inout [String], final: Bool) {
        while let cut = boundary() {
            emit(&out, buf[0..<cut])
            buf.removeFirst(cut)
        }
        if final { emit(&out, buf[...]); buf = [] }
    }

    private static func isSpace(_ c: Unicode.Scalar) -> Bool { c.properties.isWhitespace }
    private static func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Index just after the first complete sentence in `buf`, or nil when more text is needed.
    private func boundary() -> Int? {
        let b = buf
        let closers: Set<Unicode.Scalar> = [".", "!", "?", "\"", "'", ")", "]", "*", "_"]
        var i = 0
        while i < b.count {
            let c = b[i]
            if c == "\n" {
                if b[0..<i].contains(where: { !Self.isSpace($0) }) { return i + 1 }
                i += 1; continue
            }
            guard c == "." || c == "!" || c == "?" else { i += 1; continue }
            var j = i + 1
            while j < b.count, closers.contains(b[j]) { j += 1 }
            if j >= b.count { return nil }                         // wait for what follows
            if !Self.isSpace(b[j]) { i = j; continue }             // 3.5, a.b, file.txt
            if c == "." || b[j - 1] == "." {
                let before = Self.string(b[0...i])
                var k = j
                while k < b.count, Self.isSpace(b[k]) { k += 1 }
                let word = Self.lastWord(before)
                if let word = word,
                   Self.abbreviations.contains(word) || Self.abbreviations.contains(word.hasSuffix(".") ? String(word.dropLast()) : word) {
                    if word != "no" {
                        i = j; continue
                    }
                    // "No. 5" is an abbreviation; "I said no. Then..." is a sentence end.
                    if k >= b.count { return nil }
                    if b[k] >= "0" && b[k] <= "9" { i = j; continue }
                } else if Self.matches(Self.initialRx, before) {
                    // "J. Smith": an upper-case initial (not the pronoun I) followed by a capitalised name.
                    if k >= b.count { return nil }
                    if b[k].properties.isUppercase { i = j; continue }
                }
                if Self.matches(Self.listRx, before) { i = j; continue }          // "1. item"
                if k >= b.count { return nil }                     // next word is not here yet
                let nl = b[j..<k].contains("\n")
                if b[k] >= "a" && b[k] <= "z" && !nl { i = j; continue }          // "etc. and" keeps going
            }
            return j
        }
        if let cut = capCut(b) { return cut }                       // no sentence end for a long time
        return nil
    }

    // MARK: regex helpers

    private static func rx(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p) }
    private static let initialRx = rx(#"(^|\s)[A-HJ-Z]\.$"#)
    private static let listRx = rx(#"(^|\n)\s*\d+\.$"#)
    private static let wordRx = rx(#"([A-Za-z.]+|\d+)\.$"#)

    private static func matches(_ r: NSRegularExpression, _ s: String) -> Bool {
        r.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    private static func lastWord(_ s: String) -> String? {
        guard let m = wordRx.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)),
              let r = Range(m.range(at: 1), in: s) else { return nil }
        return s[r].lowercased()
    }

    private static let cleanRules: [(NSRegularExpression, String)] = [
        (rx(#"!\[([^\]]*)\]\([^)]*\)"#), "$1"),
        (rx(#"\[([^\]]+)\]\([^)]*\)"#), "$1"),
        (rx(#"https?://\S+"#), "a link"),
        (rx(#"`+([^`]*)`+"#), "$1"),
        (rx(#"^\s{0,3}#{1,6}\s+"#), ""),
        (rx(#"^\s*>+\s*"#), ""),
        (rx(#"^\s*(?:[-*+]|\d+[.)])\s+"#), ""),
        (rx(#"(\*\*|__|\*|~~)"#), ""),
        (rx(#"\s+"#), " "),
    ]
    private static let speakableRx = rx(#"[\p{L}\p{N}]"#)

    /// One raw sentence of markdown to plain speakable text ("" when there is nothing to say).
    static func clean(_ raw: String) -> String {
        var t = raw
        for (r, repl) in cleanRules {
            t = r.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: repl)
        }
        t = trim(t)
        return matches(speakableRx, t) ? t : ""
    }
}
