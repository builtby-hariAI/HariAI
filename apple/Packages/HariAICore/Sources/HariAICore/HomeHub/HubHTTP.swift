// Built by Hari - MIT License
import Foundation

/// A tiny HTTP/1.1 reader and writer for the hub, so the same code runs on the Network.framework listener and in tests.
/// One request per connection (`Connection: close`). No chunked uploads, no keep-alive, no upgrades.
public enum HubHTTP {
    public enum Parsed: Sendable {
        case needMore
        case request(HubRequest)
        /// Answer this and close.
        case reject(status: Int, code: HubErrorCode)
    }

    /// Parse as much as `buffer` holds. Call again with more bytes on `.needMore`.
    public static func parse(_ buffer: Data, remoteAddress: String) -> Parsed {
        let sep = Data("\r\n\r\n".utf8)
        guard let end = buffer.range(of: sep) else {
            return buffer.count > HubLimits.maxHeaderBytes ? .reject(status: 431, code: .badRequest) : .needMore
        }
        if end.lowerBound > HubLimits.maxHeaderBytes { return .reject(status: 431, code: .badRequest) }
        let head = String(decoding: buffer[buffer.startIndex..<end.lowerBound], as: UTF8.self)
        var lines = head.components(separatedBy: "\r\n")
        let first = lines.removeFirst().split(separator: " ", omittingEmptySubsequences: true).map(String.init)
        guard first.count == 3, first[2].hasPrefix("HTTP/1.") else { return .reject(status: 400, code: .badRequest) }

        var headers: [String: String] = [:]
        for l in lines where !l.isEmpty {
            guard let c = l.firstIndex(of: ":") else { return .reject(status: 400, code: .badRequest) }
            headers[l[..<c].lowercased().trimmingCharacters(in: .whitespaces)] = l[l.index(after: c)...].trimmingCharacters(in: .whitespaces)
        }
        if headers["transfer-encoding"] != nil { return .reject(status: 411, code: .badRequest) }
        var length = 0
        if let cl = headers["content-length"] {
            guard let n = Int(cl), n >= 0 else { return .reject(status: 400, code: .badRequest) }
            length = n
        }
        if length > HubLimits.maxBody { return .reject(status: 413, code: .tooLarge) }
        let bodyStart = end.upperBound
        guard buffer.count - bodyStart >= length else { return .needMore }
        let body = Data(buffer[bodyStart..<(bodyStart + length)])

        let target = first[1]
        var path = target
        var query: [String: String] = [:]
        if let q = target.firstIndex(of: "?") {
            path = String(target[..<q])
            for pair in target[target.index(after: q)...].split(separator: "&") {
                let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                let k = String(kv[0]).removingPercentEncoding ?? String(kv[0])
                query[k] = kv.count > 1 ? (String(kv[1]).removingPercentEncoding ?? String(kv[1])) : ""
            }
        }
        path = path.removingPercentEncoding ?? path
        return .request(HubRequest(method: first[0].uppercased(), path: path, query: query, headers: headers,
                                   body: body, remoteAddress: remoteAddress))
    }

    static let reasons: [Int: String] = [200: "OK", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
        411: "Length Required", 413: "Payload Too Large", 421: "Misdirected Request", 429: "Too Many Requests",
        431: "Request Header Fields Too Large", 500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway",
        503: "Service Unavailable"]

    private static func head(_ status: Int, _ headers: [String: String]) -> String {
        var s = "HTTP/1.1 \(status) \(reasons[status] ?? "Status")\r\n"
        let base = ["cache-control": "no-store", "x-content-type-options": "nosniff", "connection": "close"]
        for (k, v) in base.merging(headers, uniquingKeysWith: { $1 }).sorted(by: { $0.key < $1.key }) { s += "\(k): \(v)\r\n" }
        return s + "\r\n"
    }

    /// A complete JSON response.
    public static func serialize(status: Int, body: JSONValue, headers: [String: String] = [:]) -> Data {
        let payload = (try? body.serialized()) ?? Data("{}".utf8)
        var h = headers
        h["content-type"] = "application/json; charset=utf-8"
        h["content-length"] = String(payload.count)
        return Data(head(status, h).utf8) + payload
    }

    /// The head of a streamed NDJSON answer (body follows, ends when the connection closes).
    public static func streamHead() -> Data {
        Data(head(200, ["content-type": "application/x-ndjson; charset=utf-8"]).utf8)
    }
}
