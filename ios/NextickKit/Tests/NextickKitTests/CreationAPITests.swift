import XCTest
@testable import NextickKit

final class CreationAPITests: XCTestCase {
    private func makeClient() -> APIClient {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        return APIClient(baseURL: URL(string: "https://example.test")!, accessToken: "tok", session: URLSession(configuration: cfg))
    }

    private func body() throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: XCTUnwrap(StubProtocol.lastBody)) as! [String: Any]
    }

    func testCreateListTemplatePostsServerShape() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"templateId":"t9"}"#.utf8)) }
        let req = CreateTemplateRequest(name: "토익", emoji: "🔤", categoryId: "study", description: "d", sourceNote: "",
                                        published: true, buttonLabel: "완료",
                                        content: .list(format: .vocab, columns: nil, perDay: 3, sendMode: .each,
                                                       items: [["deadline", "마감", ""]]))
        let id = try await makeClient().createTemplate(req)
        XCTAssertEqual(id, "t9")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "POST")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/templates")
        let json = try body()
        XCTAssertEqual(json["kind"] as? String, "list")
        XCTAssertEqual(json["published"] as? Bool, true)
        XCTAssertEqual(json["categoryId"] as? String, "study")
        let list = try XCTUnwrap(json["list"] as? [String: Any])
        XCTAssertEqual(list["format"] as? String, "vocab")
        XCTAssertEqual(list["perDay"] as? Int, 3)
        XCTAssertEqual(list["sendMode"] as? String, "each")
        let items = try XCTUnwrap(list["items"] as? [[String: Any]])
        XCTAssertEqual(items[0]["fields"] as? [String], ["deadline", "마감", ""])
    }

    func testCreateDateAndCycleShapes() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"templateId":"t1"}"#.utf8)) }
        _ = try await makeClient().createTemplate(CreateTemplateRequest(
            name: "여행", categoryId: "travel", published: false,
            content: .date(dateLabel: "출발일", items: [.init(title: "짐", body: "", buttonLabel: nil, offsetDays: 3)])))
        var json = try body()
        XCTAssertEqual(json["kind"] as? String, "date")
        XCTAssertEqual(json["dateLabel"] as? String, "출발일")
        XCTAssertEqual((json["items"] as? [[String: Any]])?.first?["offsetDays"] as? Int, 3)
        _ = try await makeClient().createTemplate(CreateTemplateRequest(
            name: "물", categoryId: "health", published: false,
            content: .cycle(unit: "day", interval: 1, count: 30, title: "물 마시기", body: "")))
        json = try body()
        XCTAssertEqual(json["kind"] as? String, "cycle")
        XCTAssertEqual((json["cycle"] as? [String: Any])?["count"] as? Int, 30)
    }

    func testBannedWordSurfacesCodeAndField() async throws {
        StubProtocol.handler = { _ in (422, Data(#"{"error":"banned_word","field":"name"}"#.utf8)) }
        do {
            _ = try await makeClient().createTemplate(CreateTemplateRequest(
                name: "x", categoryId: "c", published: true, content: .cycle(unit: "day", interval: 1, count: 1, title: "t", body: "")))
            XCTFail("expected throw")
        } catch let APIError.http(status, code, field) {
            XCTAssertEqual(status, 422); XCTAssertEqual(code, "banned_word"); XCTAssertEqual(field, "name")
        }
    }

    func testShareRoutine() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"templateId":"t2"}"#.utf8)) }
        let id = try await makeClient().shareRoutine(id: "r1",
            ShareRoutineRequest(name: "내 루틴", description: nil, categoryId: "study", sourceNote: "책"))
        XCTAssertEqual(id, "t2")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/routines/r1/share")
        let json = try body()
        XCTAssertEqual(json["name"] as? String, "내 루틴")
        XCTAssertEqual(json["sourceNote"] as? String, "책")
        XCTAssertNil(json["description"])
    }

    func testSetLike() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"liked":false,"likes":4}"#.utf8)) }
        let r = try await makeClient().setLike(templateId: "t1", liked: false)
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "DELETE")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/templates/t1/like")
        XCTAssertEqual(r.liked, false); XCTAssertEqual(r.likes, 4)
        StubProtocol.handler = { _ in (200, Data(#"{"liked":true,"likes":5}"#.utf8)) }
        _ = try await makeClient().setLike(templateId: "t1", liked: true)
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "PUT")
    }

    func testTemplateDetailDecodesNewFields() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"id":"t1","name":"토익","emoji":"🔤","kind":"list","categoryId":"study","summary":"s","downloads":3,"isOfficial":false,"authorNickname":"a","likes":7,"sourceNote":"책","originAuthorNickname":"원작","liked":true,"description":"","dateLabel":null,"buttonLabel":"완료","items":[{"position":1,"title":"a · b","offsetDays":null,"fields":["a","b"]}],"cycle":null,"list":{"format":"vocab","columns":["단어","뜻","예문"],"perDay":3,"sendMode":"each","itemCount":10}}"#.utf8))
        }
        let d = try await makeClient().template(id: "t1")
        XCTAssertNil(StubProtocol.lastRequest?.url?.query)
        XCTAssertEqual(d.likes, 7); XCTAssertTrue(d.liked)
        XCTAssertEqual(d.sourceNote, "책"); XCTAssertEqual(d.originAuthorNickname, "원작")
        XCTAssertEqual(d.list?.format, .vocab); XCTAssertEqual(d.list?.columns, ["단어", "뜻", "예문"])
        XCTAssertEqual(d.items.first?.fields, ["a", "b"])
        XCTAssertNil(d.published); XCTAssertNil(d.items.first?.body)
    }

    func testTemplateDetailDecodesAuthorEditFields() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"id":"t1","name":"이사","emoji":"📦","kind":"date","categoryId":"travel","summary":"s","downloads":0,"isOfficial":false,"likes":0,"sourceNote":"","liked":false,"description":"","dateLabel":"이사일","buttonLabel":"완료","items":[{"position":1,"title":"예약","offsetDays":30,"fields":[],"body":"견적","buttonLabel":"했어요"}],"cycle":null,"list":null,"published":false}"#.utf8))
        }
        let d = try await makeClient().template(id: "t1", edit: true)
        XCTAssertEqual(StubProtocol.lastRequest?.url?.query, "edit=1")
        XCTAssertEqual(d.published, false)
        XCTAssertEqual(d.items.first?.body, "견적"); XCTAssertEqual(d.items.first?.buttonLabel, "했어요")
    }
}
