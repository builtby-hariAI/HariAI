// Built by Hari - MIT License
import Foundation

/// Minimal HTTP/1.1 request-head parser and response writer for the Nearby receiver (portable, no sockets).
public struct NearbyHTTPHead: Equatable, Sendable {
    public var method: String
    public var path: String
    public var query: [String: String]
    public var headers: [String: String]   // names lowercased
    public var contentLength: Int { Int(headers["content-length"] ?? "") ?? 0 }

    public static let maxHead = 32 * 1024

    /// Index just past the blank line that ends the head, or nil if it has not arrived yet.
    public static func headEnd(in data: Data) -> Int? {
        let b = [UInt8](data)
        if b.count < 4 { return nil }
        for i in 0...(b.count - 4) where b[i] == 13 && b[i + 1] == 10 && b[i + 2] == 13 && b[i + 3] == 10 { return i + 4 }
        return nil
    }

    /// Parse the head bytes (including the terminating blank line). nil when malformed.
    public static func parse(_ data: Data) -> NearbyHTTPHead? {
        guard data.count <= maxHead, let text = String(data: data, encoding: .utf8) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ", omittingEmptySubsequences: true)
        guard first.count == 3, first[2].hasPrefix("HTTP/1.") else { return nil }
        let target = String(first[1])
        guard target.hasPrefix("/") else { return nil }
        var path = target, query: [String: String] = [:]
        if let q = target.firstIndex(of: "?") {
            path = String(target[..<q])
            for pair in target[target.index(after: q)...].split(separator: "&") {
                let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                guard let k = String(kv[0]).removingPercentEncoding else { continue }
                query[k] = (kv.count > 1 ? String(kv[1]).removingPercentEncoding : "") ?? ""
            }
        }
        var headers: [String: String] = [:]
        for l in lines.dropFirst() where !l.isEmpty {
            guard let c = l.firstIndex(of: ":") else { return nil }
            headers[l[..<c].lowercased()] = l[l.index(after: c)...].trimmingCharacters(in: .whitespaces)
        }
        return NearbyHTTPHead(method: String(first[0]).uppercased(), path: path, query: query, headers: headers)
    }

    public static func reason(_ code: Int) -> String {
        switch code {
        case 200: return "OK"; case 204: return "No Content"; case 400: return "Bad Request"; case 401: return "Unauthorized"
        case 403: return "Forbidden"; case 404: return "Not Found"; case 409: return "Conflict"; case 413: return "Payload Too Large"
        case 422: return "Unprocessable Entity"; case 429: return "Too Many Requests"; case 499: return "Client Closed Request"
        default: return code >= 500 ? "Internal Server Error" : "Status"
        }
    }

    /// Serialise a response; always `Connection: close`.
    public static func response(_ r: NearbyResponse) -> Data {
        let body = (try? r.json?.serialized()) ?? Data()
        var head = "HTTP/1.1 \(r.status) \(reason(r.status))\r\n"
        if r.json != nil { head += "Content-Type: application/json\r\n" }
        head += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        return Data(head.utf8) + body
    }
}
