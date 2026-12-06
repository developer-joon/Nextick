import XCTest
import UserNotifications
@testable import NextickKit

final class StubProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) -> (Int, Data))?
    nonisolated(unsafe) static var lastRequest: URLRequest?
    nonisolated(unsafe) static var lastBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lastRequest = request
        if let stream = request.httpBodyStream {
            stream.open()
            var data = Data()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buf, maxLength: buf.count)
                if n <= 0 { break }
                data.append(buf, count: n)
            }
            stream.close()
            Self.lastBody = data
        } else {
            Self.lastBody = request.httpBody
        }
        let (status, body) = Self.handler?(request) ?? (500, Data())
        let resp = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class APIClientTests: XCTestCase {
    private func makeClient(token: String? = "tok") -> APIClient {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        return APIClient(baseURL: URL(string: "https://example.test")!, accessToken: token, session: URLSession(configuration: cfg))
    }

    private func bodyJSON() throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: XCTUnwrap(StubProtocol.lastBody)) as! [String: Any]
    }

    func testCompleteSendsBearerAndBody() async throws {
        StubProtocol.handler = { _ in (201, Data()) }
        let at = Date(timeIntervalSince1970: 1_700_000_000)
        try await makeClient().complete(deliveryId: "d1", source: .watch, at: at)
        let req = try XCTUnwrap(StubProtocol.lastRequest)
        XCTAssertEqual(req.httpMethod, "POST")
        XCTAssertEqual(req.url?.path, "/v1/completions")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        let json = try bodyJSON()
        XCTAssertEqual(json["source"] as? String, "watch")
        XCTAssertEqual(json["deliveryId"] as? String, "d1")
        XCTAssertEqual(json["completedAt"] as? String, "2023-11-14T22:13:20Z")
    }

    func testNon2xxThrowsHTTPError() async throws {
        StubProtocol.handler = { _ in (404, Data()) }
        do {
            try await makeClient().complete(deliveryId: "x", source: .app, at: Date())
            XCTFail("expected throw")
        } catch let APIError.http(status) {
            XCTAssertEqual(status, 404)
        }
    }

    func testCreateDevSessionHasNoAuthAndDecodes() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"accessToken":"a","userId":"u"}"#.utf8)) }
        let s = try await makeClient(token: nil).createDevSession()
        XCTAssertEqual(s.accessToken, "a"); XCTAssertEqual(s.userId, "u")
        XCTAssertNil(StubProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/dev/session")
    }

    func testRegisterDeviceBody() async throws {
        StubProtocol.handler = { _ in (204, Data()) }
        try await makeClient().registerDevice(apnsToken: "abc", environment: "sandbox")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/devices")
        let json = try bodyJSON()
        XCTAssertEqual(json["apnsToken"] as? String, "abc")
        XCTAssertEqual(json["environment"] as? String, "sandbox")
    }

    func testCreateTestRoutine() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"routineId":"r","deliveryIds":["a","b"]}"#.utf8)) }
        let ids = try await makeClient().createTestRoutine(name: "n", buttonLabel: "완료", steps: ["s1", "s2"],
            firstSendAt: Date(timeIntervalSince1970: 1_700_000_000), intervalSeconds: 60)
        XCTAssertEqual(ids, ["a", "b"])
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/dev/test-routines")
        let json = try bodyJSON()
        XCTAssertEqual(json["firstSendAt"] as? String, "2023-11-14T22:13:20Z")
        XCTAssertEqual(json["intervalSeconds"] as? Int, 60)
        XCTAssertEqual(json["steps"] as? [String], ["s1", "s2"])
        XCTAssertEqual(json["buttonLabel"] as? String, "완료")
    }

    func testButtonLabels() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"labels":[{"label":"완료","categoryId":"nt.1"}]}"#.utf8)) }
        let labels = try await makeClient().buttonLabels()
        XCTAssertEqual(labels, [ButtonLabel(label: "완료", categoryId: "nt.1")])
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "GET")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/me/button-labels")
    }

    func testCategoriesUseLabelAsActionTitle() {
        let c = NotificationCategories.make([ButtonLabel(label: "외웠어요", categoryId: "nt.544f59751e2d")])
        XCTAssertEqual(c.first?.identifier, "nt.544f59751e2d")
        XCTAssertEqual(c.first?.actions.first?.title, "외웠어요")
        XCTAssertEqual(c.first?.actions.first?.identifier, NotificationCategories.completeActionID)
        XCTAssertEqual(c.first?.actions.first?.options, [])
    }

    func testCategoriesDedupeByCategoryID() {
        let c = NotificationCategories.make([
            ButtonLabel(label: "완료", categoryId: "nt.same"),
            ButtonLabel(label: "완료 ", categoryId: "nt.same"),
            ButtonLabel(label: "다른", categoryId: "nt.other"),
        ])
        XCTAssertEqual(c.count, 2)
        XCTAssertEqual(Set(c.map(\.identifier)), ["nt.same", "nt.other"])
    }
}
