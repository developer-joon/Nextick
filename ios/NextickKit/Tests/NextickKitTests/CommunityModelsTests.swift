import XCTest
@testable import NextickKit

final class CommunityModelsTests: XCTestCase {
    private func makeClient() -> APIClient {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        return APIClient(baseURL: URL(string: "https://example.test")!, accessToken: "tok", session: URLSession(configuration: cfg))
    }

    private func body() throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: XCTUnwrap(StubProtocol.lastBody)) as! [String: Any]
    }

    private let summaryJSON = #"{"id":"t1","name":"여행","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계","downloads":3,"isOfficial":false,"authorId":"u2","authorNickname":"별","likes":2}"#

    func testCommentPageAndRequest() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"comments":[{"id":"c1","userId":"u1","nickname":"별","color":3,"body":"좋아요","createdAt":"2027-03-01T09:00:00.000Z","mine":true}],"nextCursor":"abc"}"#.utf8))
        }
        let page = try await makeClient().comments(templateId: "t1", cursor: "xyz")
        XCTAssertEqual(page.comments.first?.body, "좋아요")
        XCTAssertEqual(page.comments.first?.mine, true)
        XCTAssertEqual(page.comments.first?.createdAt, Date(timeIntervalSince1970: 1_803_891_600))
        XCTAssertEqual(page.nextCursor, "abc")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/templates/t1/comments")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.query, "cursor=xyz")
    }

    func testPostAndDeleteComment() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"id":"c9"}"#.utf8)) }
        let id = try await makeClient().postComment(templateId: "t1", body: "안녕")
        XCTAssertEqual(id, "c9")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "POST")
        XCTAssertEqual(try body()["body"] as? String, "안녕")
        StubProtocol.handler = { _ in (204, Data()) }
        try await makeClient().deleteComment(id: "c9")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "DELETE")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/comments/c9")
    }

    func testBannedWordAndSuspendedErrors() async throws {
        StubProtocol.handler = { _ in (422, Data(#"{"error":"banned_word","field":"body"}"#.utf8)) }
        do { _ = try await makeClient().postComment(templateId: "t1", body: "x"); XCTFail() } catch {
            XCTAssertEqual(error as? APIError, .http(status: 422, code: "banned_word", field: "body"))
        }
        StubProtocol.handler = { _ in (403, Data(#"{"error":"suspended"}"#.utf8)) }
        do { _ = try await makeClient().postComment(templateId: "t1", body: "x"); XCTFail() } catch {
            XCTAssertEqual(error as? APIError, .http(status: 403, code: "suspended", field: nil))
        }
        StubProtocol.handler = { _ in (409, Data(#"{"error":"hidden"}"#.utf8)) }
        do { _ = try await makeClient().setPublished(templateId: "t1", published: true); XCTFail() } catch {
            XCTAssertEqual(error as? APIError, .http(status: 409, code: "hidden", field: nil))
        }
    }

    func testProfileAndFollow() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"id":"u2","nickname":"별","bio":"안녕","color":4,"routines":1,"downloads":3,"followers":5,"following":false,"templates":[\#(self.summaryJSON)]}"#.utf8))
        }
        let p = try await makeClient().profile(userId: "u2")
        XCTAssertEqual(p.followers, 5)
        XCTAssertEqual(p.templates.first?.authorId, "u2")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/users/u2")

        StubProtocol.handler = { _ in (200, Data(#"{"following":true,"followers":6}"#.utf8)) }
        let f = try await makeClient().setFollow(userId: "u2", following: true)
        XCTAssertTrue(f.following)
        XCTAssertEqual(f.followers, 6)
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "PUT")
        StubProtocol.handler = { _ in (200, Data(#"{"following":false,"followers":5}"#.utf8)) }
        _ = try await makeClient().setFollow(userId: "u2", following: false)
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "DELETE")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/users/u2/follow")
    }

    func testFollowingBlocksAndBlock() async throws {
        StubProtocol.handler = { _ in (200, Data(#"[{"id":"u2","nickname":"별","color":1,"routines":2}]"#.utf8)) }
        let following = try await makeClient().following()
        XCTAssertEqual(following.first?.routines, 2)
        StubProtocol.handler = { _ in (200, Data(#"[{"id":"u3","nickname":"달","color":2,"blockedAt":"2027-03-01T09:00:00.000Z"}]"#.utf8)) }
        let blocks = try await makeClient().blocks()
        XCTAssertEqual(blocks.first?.blockedAt, Date(timeIntervalSince1970: 1_803_891_600))
        StubProtocol.handler = { _ in (200, Data(#"{"blocked":true}"#.utf8)) }
        let blocked = try await makeClient().setBlock(userId: "u3", blocked: true)
        XCTAssertTrue(blocked)
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/users/u3/block")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "PUT")
    }

    func testReportBodyAndReasons() async throws {
        StubProtocol.handler = { _ in (201, Data(#"{"reported":true}"#.utf8)) }
        try await makeClient().report(ReportTarget(type: .comment, id: "c1"), reason: .falseInfo, detail: "거짓")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/reports")
        let json = try body()
        XCTAssertEqual(json["targetType"] as? String, "comment")
        XCTAssertEqual(json["targetId"] as? String, "c1")
        XCTAssertEqual(json["reason"] as? String, "false_info")
        XCTAssertEqual(json["detail"] as? String, "거짓")
        StubProtocol.handler = { _ in (200, Data(#"{"reported":true}"#.utf8)) }
        try await makeClient().report(ReportTarget(type: .user, id: "u1"), reason: .spam)
        XCTAssertNil(try body()["detail"])
        XCTAssertEqual(ReportReason.allCases.map(\.title), ["욕설 · 혐오 표현", "스팸 · 광고", "거짓 정보", "저작권 침해", "기타"])
    }

    func testMeDecodesNewFieldsAndOldPayload() throws {
        let me = try JSONDecoder().decode(Me.self, from: Data(#"{"id":"u","nickname":"별","provider":"kakao","bio":"안녕","color":2,"followers":4,"following":1}"#.utf8))
        XCTAssertEqual(me.bio, "안녕")
        XCTAssertEqual(me.followers, 4)
        let old = try JSONDecoder().decode(Me.self, from: Data(#"{"id":"u","nickname":"별","provider":null}"#.utf8))
        XCTAssertNil(old.bio)
    }

    func testUpdateProfileBody() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"id":"u","nickname":"새별"}"#.utf8)) }
        let me = try await makeClient().updateProfile(nickname: "새별", bio: nil, color: 5)
        XCTAssertEqual(me.nickname, "새별")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "PATCH")
        let json = try body()
        XCTAssertEqual(json["color"] as? Int, 5)
        XCTAssertNil(json["bio"])
    }

    func testSettingsDecodeAndNullDndEncode() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"notifyRoutine":true,"dnd":{"start":1320,"end":420},"notifyFollowNew":true,"notifyComment":true,"notifyNewFollower":false,"timeZone":null}"#.utf8))
        }
        var s = try await makeClient().settings()
        XCTAssertEqual(s.dnd, QuietHours(start: 1320, end: 420))
        XCTAssertNil(s.timeZone)
        s.dnd = nil
        s.timeZone = "Asia/Seoul"
        _ = try await makeClient().updateSettings(s)
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/me/settings")
        let json = try body()
        XCTAssertTrue(json["dnd"] is NSNull)
        XCTAssertEqual(json["timeZone"] as? String, "Asia/Seoul")
        XCTAssertEqual(json["notifyNewFollower"] as? Bool, false)
    }

    func testMyTemplatesAndMutations() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"{"templates":[{"id":"t1","name":"여행","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계","downloads":3,"isOfficial":false,"authorId":"u1","authorNickname":"나","likes":2,"published":true,"hidden":true,"comments":4,"actionId":"a1"},{"id":"t2","name":"물","emoji":"💧","kind":"cycle","categoryId":"health","summary":"30일","downloads":0,"isOfficial":false,"authorId":"u1","authorNickname":"나","likes":0,"published":false,"hidden":false,"comments":0}]}"#.utf8))
        }
        let list = try await makeClient().myTemplates()
        XCTAssertEqual(list.count, 2)
        XCTAssertEqual(list[0].id, "t1")
        XCTAssertEqual(list[0].summary.name, "여행")
        XCTAssertTrue(list[0].hidden)
        XCTAssertEqual(list[0].actionId, "a1")
        XCTAssertNil(list[1].actionId)

        StubProtocol.handler = { _ in (200, Data(#"{"published":false}"#.utf8)) }
        let pub = try await makeClient().setPublished(templateId: "t1", published: false)
        XCTAssertFalse(pub)
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "PATCH")
        XCTAssertEqual(try body()["published"] as? Bool, false)

        StubProtocol.handler = { _ in (200, Data(#"{"templateId":"t1"}"#.utf8)) }
        let id = try await makeClient().updateTemplate(id: "t1", CreateTemplateRequest(
            name: "물", categoryId: "health", published: false,
            content: .cycle(unit: "day", interval: 1, count: 30, title: "물", body: "")))
        XCTAssertEqual(id, "t1")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "PUT")

        StubProtocol.handler = { _ in (204, Data()) }
        try await makeClient().deleteTemplate(id: "t1")
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "DELETE")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/templates/t1")
    }

    func testActionsAppealAndExport() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"[{"id":"a1","targetType":"template","targetId":"t1","targetName":"여행","action":"hide","reason":"스팸","createdAt":"2027-03-01T09:00:00.000Z","appeal":null,"appealedAt":null,"resolution":null}]"#.utf8))
        }
        let actions = try await makeClient().myActions()
        XCTAssertEqual(actions.first?.targetName, "여행")
        XCTAssertNil(actions.first?.appeal)
        StubProtocol.handler = { _ in (200, Data(#"{"appealed":true}"#.utf8)) }
        try await makeClient().appeal(actionId: "a1", text: "억울해요")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/me/actions/a1/appeal")
        XCTAssertEqual(try body()["text"] as? String, "억울해요")
        StubProtocol.handler = { _ in (200, Data(#"{"exportedAt":"x"}"#.utf8)) }
        let data = try await makeClient().exportData()
        XCTAssertEqual(String(data: data, encoding: .utf8), #"{"exportedAt":"x"}"#)
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/me/export")
    }

    func testTemplateSummaryAndDetailNewFields() throws {
        let s = try JSONDecoder().decode(TemplateSummary.self, from: Data(summaryJSON.utf8))
        XCTAssertEqual(s.authorId, "u2")
        let old = try JSONDecoder().decode(TemplateSummary.self, from: Data(#"{"id":"t1","name":"a","emoji":"x","kind":"date","categoryId":"c","summary":"s","downloads":0,"isOfficial":true,"authorNickname":null,"likes":0}"#.utf8))
        XCTAssertNil(old.authorId)
    }

    func testPushLink() throws {
        func link(_ json: String) -> PushLink {
            let obj = try! JSONSerialization.jsonObject(with: Data(json.utf8))
            return PushLink(userInfo: ["aps": [:], "link": obj])
        }
        XCTAssertEqual(link(#"{"type":"template","id":"t1"}"#), .template("t1"))
        XCTAssertEqual(link(#"{"type":"user","id":"u1"}"#), .user("u1"))
        XCTAssertEqual(link(#"{"type":"my_templates"}"#), .myTemplates)
        XCTAssertEqual(link(#"{"type":"my_actions"}"#), .myActions)
        XCTAssertEqual(link(#"{"type":"none"}"#), .none)
        XCTAssertEqual(link(#"{"type":"future_thing","id":"x"}"#), .none)
        XCTAssertEqual(PushLink(userInfo: [:]), .none)
        XCTAssertEqual(try JSONDecoder().decode(PushLink.self, from: Data(#"{"type":"user","id":"u9"}"#.utf8)), .user("u9"))
    }

    func testRelativeTimeBoundaries() {
        let now = Date(timeIntervalSince1970: 1_803_891_600) // 2027-03-01 09:00 KST... (UTC 09:00)
        func f(_ secondsAgo: Double) -> String { RelativeTime.format(now.addingTimeInterval(-secondsAgo), now: now) }
        XCTAssertEqual(f(59), "방금")
        XCTAssertEqual(f(60), "1분 전")
        XCTAssertEqual(f(59 * 60), "59분 전")
        XCTAssertEqual(f(3600), "1시간 전")
        XCTAssertEqual(f(23 * 3600), "23시간 전")
        XCTAssertEqual(f(6 * 86_400), "6일 전")
        XCTAssertEqual(f(7 * 86_400), "1주 전")
        XCTAssertEqual(f(34 * 86_400), "4주 전")
        // 35 days before 2027-03-01 09:00 UTC = 2027-01-25 09:00 UTC = 18:00 KST.
        XCTAssertEqual(f(35 * 86_400), "2027.01.25")
    }
}
