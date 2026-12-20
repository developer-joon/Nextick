import XCTest
@testable import NextickKit

final class RoutineAPITests: XCTestCase {
    private func makeClient() -> APIClient {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        return APIClient(baseURL: URL(string: "https://example.test")!, accessToken: "tok", session: URLSession(configuration: cfg))
    }

    private func body() throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: XCTUnwrap(StubProtocol.lastBody)) as! [String: Any]
    }

    func testStartPostsNotifyTimeAndTimeZone() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"routineId":"r1"}"#.utf8)) }
        let id = try await makeClient().start(templateId: "t1",
            StartRequest(baseDate: "2027-03-01", notifyTime: "09:00", timeZone: "Asia/Seoul"))
        XCTAssertEqual(id, "r1")
        let req = try XCTUnwrap(StubProtocol.lastRequest)
        XCTAssertEqual(req.httpMethod, "POST")
        XCTAssertEqual(req.url?.path, "/v1/templates/t1/start")
        let json = try body()
        XCTAssertEqual(json["notifyTime"] as? String, "09:00")
        XCTAssertEqual(json["timeZone"] as? String, "Asia/Seoul")
        XCTAssertEqual(json["baseDate"] as? String, "2027-03-01")
        XCTAssertNil(json["startDate"])
    }

    func testTemplatesQuery() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"templates":[{"id":"t1","name":"여행","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계 · 출발일 기준","downloads":3,"isOfficial":true,"authorNickname":null,"likes":2}],"nextCursor":"abc"}"#.utf8))
        }
        let page = try await makeClient().templates(category: "travel", query: "일본", sort: "latest", cursor: "c1")
        XCTAssertEqual(page.templates.first?.name, "여행")
        XCTAssertEqual(page.nextCursor, "abc")
        let url = try XCTUnwrap(StubProtocol.lastRequest?.url)
        XCTAssertEqual(url.path, "/v1/templates")
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") }),
                       ["category": "travel", "q": "일본", "sort": "latest", "cursor": "c1"])
    }

    func testPlusInQueryIsPercentEncoded() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"templates":[],"nextCursor":null}"#.utf8)) }
        _ = try await makeClient().templates(query: "C++")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.query, "q=C%2B%2B")
    }

    func testTodayDecodesAndSendsTimeZone() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"units":[{"routineId":"r1","routineName":"여행","emoji":"✈️","unitKey":"item:0","title":"짐 싸기","buttonLabel":"완료","sendAt":"2027-03-01T00:00:00.000Z","state":"upcoming","deliveryId":null}]}"#.utf8))
        }
        let units = try await makeClient().today(timeZone: "Asia/Seoul")
        XCTAssertEqual(units.first?.state, .upcoming)
        XCTAssertNil(units.first?.deliveryId)
        XCTAssertEqual(units.first?.sendAt, ISO8601DateFormatter().date(from: "2027-03-01T00:00:00Z"))
        XCTAssertEqual(StubProtocol.lastRequest?.url?.query, "timeZone=Asia/Seoul")
    }

    func testRoutineDetailDecodes() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"""
            {"id":"r1","name":"여행","emoji":"✈️","kind":"date","status":"active","dateLabel":"출발일","baseDate":"2027-03-01",
             "next":{"title":"여권","sendAt":"2027-02-01T00:00:00.000Z"},"ddays":45,"progress":{"done":3,"total":8},"streak":null,
             "startDate":null,"notifyTime":"09:00","timeZone":"Asia/Seoul","buttonLabel":"완료","cycle":null,"list":null,
             "units":[{"unitKey":"item:a","title":"여권","body":"","buttonLabel":"완료","offsetDays":30,"sendAt":null,"state":"past","deliveryId":null,"completedAt":null}],
             "items":[{"id":"a","position":1,"title":"여권 확인","body":"","buttonLabel":null,"offsetDays":30}]}
            """#.utf8))
        }
        let d = try await makeClient().routine(id: "r1")
        XCTAssertEqual(d.baseDate, "2027-03-01")
        XCTAssertEqual(d.ddays, 45)
        XCTAssertEqual(d.units.first?.state, .past)
        XCTAssertEqual(d.next?.title, "여권")
        XCTAssertEqual(d.items.first?.title, "여권 확인")
        XCTAssertNil(d.items.first?.buttonLabel)
    }

    func testSnoozeReturnsDeliveryId() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"deliveryId":"d2"}"#.utf8)) }
        let id = try await makeClient().snooze(deliveryId: "d1")
        XCTAssertEqual(id, "d2")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/deliveries/d1/snooze")
    }

    func testSnoozeConflictThrows() async {
        StubProtocol.handler = { _ in (409, Data(#"{"error":"already_completed"}"#.utf8)) }
        do {
            _ = try await makeClient().snooze(deliveryId: "d1")
            XCTFail("expected throw")
        } catch {
            XCTAssertEqual(error as? APIError, .http(status: 409, code: "already_completed"))
        }
    }

    func testDeleteAndEdit() async throws {
        StubProtocol.handler = { _ in (204, Data()) }
        try await makeClient().deleteRoutine(id: "r1")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "DELETE")
        StubProtocol.handler = { _ in
            (200, Data(#"{"id":"r1","name":"새 이름","emoji":"✈️","kind":"cycle","status":"active","dateLabel":null,"baseDate":null,"next":null,"ddays":null,"progress":{"done":0,"total":0},"streak":null,"startDate":"2027-03-01","notifyTime":"21:30","timeZone":"Asia/Seoul","buttonLabel":"완료","cycle":{"unit":"day","interval":1,"count":10,"title":"t","body":null},"list":null,"units":[],"items":[]}"#.utf8))
        }
        let d = try await makeClient().editRoutine(id: "r1", RoutineEdit(name: "새 이름"))
        XCTAssertEqual(d.name, "새 이름")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "PATCH")
        XCTAssertEqual(try body().keys.sorted(), ["name"])
    }
}
