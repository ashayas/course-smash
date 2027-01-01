import os
import XCTest
@testable import CourseSmash

/// Answers the app's requests by hand, so a test decides when each response lands and in what order.
/// Nothing leaves the test process.
final class StubServer: @unchecked Sendable {
    /// One request the app has made and is waiting on.
    final class Call: @unchecked Sendable {
        let method: String
        let path: String
        let body: [String: Any]?
        private let loader: StubProtocol

        init(_ loader: StubProtocol) {
            self.loader = loader
            method = loader.request.httpMethod ?? ""
            path = loader.request.url?.path ?? ""
            body = loader.request.bodyData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        }

        func reply(_ json: [String: Any], status: Int = 200) {
            let response = HTTPURLResponse(url: loader.request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            loader.client?.urlProtocol(loader, didReceive: response, cacheStoragePolicy: .notAllowed)
            loader.client?.urlProtocol(loader, didLoad: try! JSONSerialization.data(withJSONObject: json))
            loader.client?.urlProtocolDidFinishLoading(loader)
        }

        func refuse(_ message: String, status: Int = 409) { reply(["error": message], status: status) }

        func drop() { loader.client?.urlProtocol(loader, didFailWithError: URLError(.networkConnectionLost)) }
    }

    private let lock = NSLock()
    private var waiting: [Call] = []
    let api: APIClient

    init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        // A host of its own, so a request left over from another test can't end up here.
        let host = "\(UUID().uuidString.lowercased()).invalid"
        api = APIClient(baseURL: URL(string: "http://\(host)")!, configuration: configuration)
        StubProtocol.servers.withLock { $0[host] = self }
    }

    fileprivate func add(_ call: Call) { lock.withLock { waiting.append(call) } }

    /// The oldest unanswered request to this path, waiting for it to arrive.
    @MainActor
    func call(_ method: String, _ path: String, file: StaticString = #filePath, line: UInt = #line) async throws -> Call {
        for _ in 0..<600 {
            if let found = take(method, path) { return found }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("The app never asked for \(method) \(path)", file: file, line: line)
        throw URLError(.timedOut)
    }

    private func take(_ method: String, _ path: String) -> Call? {
        lock.withLock {
            guard let index = waiting.firstIndex(where: { $0.method == method && $0.path == path }) else { return nil }
            return waiting.remove(at: index)
        }
    }

    /// The requests nobody has answered yet.
    var unanswered: [String] { lock.withLock { waiting.map { "\($0.method) \($0.path)" } } }
}

final class StubProtocol: URLProtocol {
    static let servers = OSAllocatedUnfairLock<[String: StubServer]>(initialState: [:])

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let host = request.url?.host() ?? ""
        Self.servers.withLock { $0[host] }?.add(StubServer.Call(self))
    }
    override func stopLoading() {}
}

private extension URLRequest {
    /// URLSession hands a protocol the body as a stream.
    var bodyData: Data? {
        if let httpBody { return httpBody }
        guard let stream = httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(buffer, count: count) }
        return data
    }
}

/// Waits for something the app does on its own time.
@MainActor
func eventually(_ what: String, file: StaticString = #filePath, line: UInt = #line, _ done: () -> Bool) async throws {
    for _ in 0..<600 {
        if done() { return }
        try await Task.sleep(for: .milliseconds(5))
    }
    XCTFail("Never happened: \(what)", file: file, line: line)
}

/// Long enough for a response already sent to be taken in, for checking that it changed nothing.
func settle() async throws { try await Task.sleep(for: .milliseconds(80)) }

/// The Worker's JSON, with only what a test cares about filled in.
enum Reply {
    static func streak(_ current: Int = 3) -> [String: Any] {
        ["day": "2026-01-01", "current": current, "longest": 9, "label": "3 days in a row",
         "today": ["answered": 0, "needed": 5, "counted": false], "week": [Any](), "calendar": [Any]()]
    }

    /// `question` is the id of the one to ask next, or nil when the set is finished.
    static func recall(_ question: String?, scope: String = "day", source: String = "All your courses") -> [String: Any] {
        var recall: [String: Any] = ["status": question == nil ? "done" : "ready", "lead": "", "total": 3, "answered": 0, "correct": 0,
                                     "marks": ["open", "open", "open"], "moreAvailable": true, "comingBack": [Any](), "scope": scope,
                                     "source": ["label": source]]
        if let question {
            recall["question"] = ["id": question, "kind": "choice", "prompt": "Question \(question)", "options": ["a", "b"], "detail": "", "number": 1] as [String: Any]
        }
        if scope != "day" { recall["session"] = "s1" }
        return recall
    }

    static func today(_ question: String?, source: String = "All your courses", streak: Int = 3) -> [String: Any] {
        ["streak": Self.streak(streak), "recall": recall(question, source: source), "picks": [Any]()]
    }

    static func state(_ question: String?, scope: String = "day") -> [String: Any] {
        ["streak": streak(), "recall": recall(question, scope: scope)]
    }

    static func answer(next: String?) -> [String: Any] {
        state(next).merging(["result": ["response": "0", "verdict": "correct", "feedback": ""]]) { $1 }
    }

    static func entry(_ id: String?, _ name: String?, _ courses: [String], daily: Bool = false) -> [String: Any] {
        var entry: [String: Any] = ["label": name ?? "All your courses", "course_ids": courses, "daily": daily,
                                    "courses": "\(courses.count) courses", "recall": ["available": true, "label": ""] as [String: Any]]
        entry["id"] = id
        entry["name"] = name
        return entry
    }

    /// Courses a and b share a topic, and c is alone in its own.
    static func curricula(_ saved: [[String: Any]] = []) -> [String: Any] {
        func course(_ id: String) -> [String: Any] { ["id": id, "title": "Course \(id)", "included": true, "detail": ""] }
        let daily = saved.first { $0["daily"] as? Bool == true }
        let source = daily.map { ["id": $0["id"]!, "label": $0["label"]!] } ?? ["label": "All your courses"]
        return ["source": source, "all": entry(nil, nil, ["a", "b", "c"], daily: daily == nil), "curricula": saved,
                "groups": [["title": "Two", "courses": [course("a"), course("b")]], ["title": "One", "courses": [course("c")]]] as [[String: Any]]]
    }

    static func saved(_ id: String, _ list: [[String: Any]]) -> [String: Any] {
        curricula(list).merging(["id": id]) { $1 }
    }
}
