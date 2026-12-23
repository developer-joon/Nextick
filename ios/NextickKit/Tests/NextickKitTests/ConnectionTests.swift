import XCTest
import UserNotifications
@testable import NextickKit

final class ConnectionTests: XCTestCase {
    private let seoul = TimeZone(identifier: "Asia/Seoul")!

    private func makeClient() -> APIClient {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        return APIClient(baseURL: URL(string: "https://example.test")!, accessToken: "tok",
                         session: URLSession(configuration: cfg))
    }

    private func stub(_ status: Int, _ json: String = "") {
        StubProtocol.lastRequest = nil
        StubProtocol.lastBody = nil
        StubProtocol.handler = { _ in (status, Data(json.utf8)) }
    }

    private func bodyJSON() throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: XCTUnwrap(StubProtocol.lastBody)) as! [String: Any]
    }

    private func assertRequest(_ method: String, _ path: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, method, file: file, line: line)
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, path, file: file, line: line)
    }

    // MARK: Display rules

    func testCodeDisplay() {
        XCTAssertEqual(ConnectionCode.display("427913"), "427-913")
        XCTAssertEqual(ConnectionCode.display("000001"), "000-001")
        XCTAssertEqual(ConnectionCode.display("4279"), "4279")
    }

    func testCodeNormalize() {
        XCTAssertEqual(ConnectionCode.normalize("427 913"), "427913")
        XCTAssertEqual(ConnectionCode.normalize("427-913"), "427913")
        XCTAssertNil(ConnectionCode.normalize("12345"))
        XCTAssertNil(ConnectionCode.normalize("1234567"))
        XCTAssertNil(ConnectionCode.normalize("４２７９１３"))
    }

    func testScheduleText() {
        XCTAssertEqual(ReminderSchedule.once(date: "2026-12-24", minutes: 940).text, "12월 24일 15:40")
        XCTAssertEqual(ReminderSchedule.weekly(weekdays: [1, 3, 5], minutes: 940).text, "월·수·금 15:40")
        XCTAssertEqual(ReminderSchedule.weekly(weekdays: [1, 2, 3, 4, 5, 6, 7], minutes: 425).text, "매일 07:05")
        // 서버 안내 푸시와 같이 '평일'·'주말'로 줄이지 않는다.
        XCTAssertEqual(ReminderSchedule.weekly(weekdays: [6, 7], minutes: 0).text, "토·일 00:00")
    }

    func testResponseLabel() {
        let at = Date(timeIntervalSince1970: 1_798_008_120) // 2026-12-23T06:42:00Z
        func label(_ s: ResponseState, _ completedAt: Date? = nil, _ zone: TimeZone? = nil) -> String {
            s.label(completedAt: completedAt, buttonLabel: "출발했어요", timeZone: zone ?? seoul)
        }
        XCTAssertEqual(label(.done, at), "15:42 출발했어요")
        XCTAssertEqual(label(.done, at, TimeZone(identifier: "UTC")), "06:42 출발했어요")
        XCTAssertEqual(label(.waiting), "기다리는 중")
        XCTAssertEqual(label(.missed), "응답 없음")
        XCTAssertEqual(label(.undelivered), "전달되지 않음")
    }

    func testPushLinkConnection() {
        XCTAssertEqual(PushLink(userInfo: ["link": ["type": "connection", "id": "c1"]]), .connection("c1"))
        XCTAssertEqual(PushLink(userInfo: ["link": ["type": "routine", "id": "r1"]]), .routine("r1"))
        XCTAssertEqual(PushLink(userInfo: ["link": ["type": "connection"]]), PushLink.none)
    }

    func testReportTargetSentReminder() {
        XCTAssertEqual(ReportTarget.Kind.sentReminder.rawValue, "sent_reminder")
    }

    // MARK: Sender

    private func summaryJSON(_ sender: String) -> String {
        """
        {"id":"r","name":"출근","emoji":"💌","kind":"cycle","status":"active","dateLabel":null,"baseDate":null,
         "next":null,"ddays":null,"progress":{"done":0,"total":1},"streak":null\(sender)}
        """
    }

    func testRoutineSenderDecodes() throws {
        func decode<T: Decodable>(_: T.Type, _ json: String) throws -> T {
            try JSONDecoder().decode(T.self, from: Data(json.utf8))
        }
        let sent = summaryJSON(#","sender":{"id":"u1","nickname":"민수"}"#)
        XCTAssertEqual(try decode(RoutineSummary.self, sent).sender, PersonRef(id: "u1", nickname: "민수"))
        XCTAssertNil(try decode(RoutineSummary.self, summaryJSON("")).sender)
        XCTAssertNil(try decode(RoutineSummary.self, summaryJSON(#","sender":null"#)).sender)

        let extra = #","notifyTime":"15:40","timeZone":"Asia/Seoul","buttonLabel":"확인","units":[],"items":[]"#
        let detail = summaryJSON(#","sender":{"id":"u1","nickname":null}"# + extra)
        XCTAssertEqual(try decode(RoutineDetail.self, detail).sender, PersonRef(id: "u1", nickname: nil))
        XCTAssertNil(try decode(RoutineDetail.self, summaryJSON(extra)).sender)
    }

    func testTodaySenderDecodes() async throws {
        stub(200, """
        {"units":[{"routineId":"r","routineName":"출근","emoji":"💌","sender":{"id":"u1","nickname":"민수"},
          "unitKey":"cycle:1","title":"t","buttonLabel":"b","sendAt":"2026-12-23T06:40:00.000Z",
          "state":"upcoming","deliveryId":null}]}
        """)
        let units = try await makeClient().today(timeZone: "Asia/Seoul")
        XCTAssertEqual(units.first?.sender?.nickname, "민수")
    }

    // MARK: Button labels

    func testButtonLabelSnoozeDecodes() async throws {
        stub(200, #"{"labels":[{"label":"완료","categoryId":"nt.1"},{"label":"출발","categoryId":"nt.2","snooze":false},{"label":"외움","categoryId":"nt.3","snooze":true}]}"#)
        let labels = try await makeClient().buttonLabels()
        XCTAssertEqual(labels.map(\.snooze), [true, false, true])
        let round = try JSONDecoder().decode([ButtonLabel].self, from: JSONEncoder().encode(labels))
        XCTAssertEqual(round, labels)
    }

    func testCategoryWithoutSnooze() {
        let c = NotificationCategories.make([ButtonLabel(label: "출발", categoryId: "nt.2", snooze: false)])
        XCTAssertEqual(c.first?.actions.map(\.identifier), [NotificationCategories.completeActionID])
        let d = NotificationCategories.make([ButtonLabel(label: "완료", categoryId: "nt.1")])
        XCTAssertEqual(d.first?.actions.map(\.identifier),
                       [NotificationCategories.completeActionID, NotificationCategories.snoozeActionID])
    }

    // MARK: API

    func testConnectionCodeAPI() async throws {
        stub(201, #"{"code":"427913","expiresAt":"2026-12-23T07:10:00.000Z"}"#)
        let r = try await makeClient().createConnectionCode()
        assertRequest("POST", "/v1/connections/codes")
        XCTAssertEqual(try bodyJSON() as NSDictionary, ["kind": "couple"])
        XCTAssertEqual(r.code, "427913")
        XCTAssertEqual(r.expiresAt, Date(timeIntervalSince1970: 1_798_009_800))

        stub(200, #"{"inviter":{"id":"u1","nickname":"민수"}}"#)
        let inviter = try await makeClient().previewConnectionCode("427-913")
        assertRequest("POST", "/v1/connections/preview")
        XCTAssertEqual(try bodyJSON() as NSDictionary, ["code": "427913"])
        XCTAssertEqual(inviter, PersonRef(id: "u1", nickname: "민수"))
    }

    func testConnectAPIPath() async throws {
        stub(201, #"{"connectionId":"c1"}"#)
        let id = try await makeClient().connect(code: "427-913")
        XCTAssertEqual(id, "c1")
        assertRequest("POST", "/v1/connections")
        XCTAssertEqual(try bodyJSON() as NSDictionary, ["code": "427913", "agreed": true])
    }

    func testMalformedCodeIsNotSent() async throws {
        stub(201, #"{"connectionId":"c1"}"#)
        do {
            _ = try await makeClient().connect(code: "12-345")
            XCTFail("expected throw")
        } catch {
            XCTAssertEqual(error as? APIError, .http(status: 404, code: "invalid_code"))
        }
        XCTAssertNil(StubProtocol.lastRequest)
    }

    func testServerErrorCodesSurface() async throws {
        stub(400, #"{"error":"banned_word","field":"title"}"#)
        do {
            _ = try await makeClient().sendReminder(connectionID: "c1", draft: draft)
            XCTFail("expected throw")
        } catch {
            XCTAssertEqual(error as? APIError, .http(status: 400, code: "banned_word", field: "title"))
        }
    }

    func testConnectionsList() async throws {
        stub(200, """
        {"connections":[{"id":"c1","kind":"couple","partner":{"id":"u2","nickname":"지은"},"createdAt":"2026-12-23T06:40:00.000Z"}],
         "ended":[{"id":"c0","partnerNickname":null,"endedAt":"2026-12-01T00:00:00.000Z"}]}
        """)
        let r = try await makeClient().connections()
        assertRequest("GET", "/v1/connections")
        XCTAssertEqual(r.active.first?.partner, PersonRef(id: "u2", nickname: "지은"))
        XCTAssertEqual(r.active.first?.kind, "couple")
        XCTAssertEqual(r.ended.first?.id, "c0")
        XCTAssertNil(r.ended.first?.partnerNickname)
    }

    func testConnectionDetail() async throws {
        stub(200, """
        {"id":"c1","kind":"couple","partner":{"id":"u2","nickname":"지은"},
         "sent":[{"routineId":"r1","title":"출근","body":"","buttonLabel":"출발했어요","responseMinutes":15,
                  "schedule":{"type":"weekly","weekdays":[1,3],"minutes":940},"active":true,"stoppedBy":null}],
         "received":[{"routineId":"r2","title":"약","body":"b","buttonLabel":"했어요","responseMinutes":5,
                  "schedule":{"type":"once","date":"2026-12-24","minutes":425},"active":false,"stoppedBy":"recipient"}],
         "history":[{"deliveryId":"d1","routineId":"r1","title":"출근","buttonLabel":"출발했어요",
                  "sendAt":"2026-12-23T06:40:00.000Z","sentAt":"2026-12-23T06:40:01.000Z","state":"done",
                  "completedAt":"2026-12-23T06:42:00.000Z"},
                 {"deliveryId":"d2","routineId":"r1","title":"출근","buttonLabel":"출발했어요",
                  "sendAt":"2026-12-21T06:40:00.000Z","sentAt":null,"state":"undelivered","completedAt":null}]}
        """)
        let d = try await makeClient().connection(id: "c1")
        assertRequest("GET", "/v1/connections/c1")
        XCTAssertEqual(d.sent.first?.schedule, .weekly(weekdays: [1, 3], minutes: 940))
        XCTAssertEqual(d.sent.first?.active, true)
        XCTAssertEqual(d.received.first?.schedule, .once(date: "2026-12-24", minutes: 425))
        XCTAssertEqual(d.received.first?.stoppedBy, "recipient")
        XCTAssertEqual(d.history.map(\.state), [.done, .undelivered])
        XCTAssertEqual(d.history.first?.completedAt, Date(timeIntervalSince1970: 1_798_008_120))
        XCTAssertNil(d.history.last?.sentAt)
    }

    private var draft: ReminderDraft {
        ReminderDraft(title: "출근", body: "", buttonLabel: "출발했어요", responseMinutes: 15,
                      schedule: .once(date: "2026-12-24", minutes: 940))
    }

    func testReminderAPI() async throws {
        stub(201, #"{"routineId":"r1"}"#)
        let sent = try await makeClient().sendReminder(connectionID: "c1", draft: draft)
        XCTAssertEqual(sent, "r1")
        assertRequest("POST", "/v1/connections/c1/reminders")
        XCTAssertEqual(try bodyJSON() as NSDictionary, [
            "title": "출근", "body": "", "buttonLabel": "출발했어요", "responseMinutes": 15,
            "schedule": ["type": "once", "date": "2026-12-24", "minutes": 940],
        ])

        stub(200, #"{"routineId":"r2"}"#)
        var weekly = draft
        weekly.schedule = .weekly(weekdays: [1, 7], minutes: 0)
        let replaced = try await makeClient().replaceReminder(connectionID: "c1", routineID: "r1", draft: weekly)
        XCTAssertEqual(replaced, "r2")
        assertRequest("PUT", "/v1/connections/c1/reminders/r1")
        XCTAssertEqual(try bodyJSON()["schedule"] as? NSDictionary, ["type": "weekly", "weekdays": [1, 7], "minutes": 0])

        stub(204)
        try await makeClient().stopReminder(connectionID: "c1", routineID: "r1")
        assertRequest("DELETE", "/v1/connections/c1/reminders/r1")

        stub(204)
        try await makeClient().muteReceived(routineID: "r1")
        assertRequest("POST", "/v1/routines/r1/mute")

        stub(204)
        try await makeClient().endConnection(id: "c1")
        assertRequest("DELETE", "/v1/connections/c1")
    }
}
