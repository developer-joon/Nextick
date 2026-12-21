import XCTest
@testable import NextickKit

final class DataModelsTests: XCTestCase {
    private func makeClient() -> APIClient {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        return APIClient(baseURL: URL(string: "https://example.test")!, accessToken: "tok", session: URLSession(configuration: cfg))
    }

    private func json(_ data: Data) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: data) as! [String: Any]
    }

    private let workflowJSON = #"""
    {"source":"fx","inputs":{"currency":{"mode":"pick","value":null}},
     "values":[{"key":"rate","label":"환율"}],
     "condition":{"key":"rate","op":"lte","threshold":1350,"enabled":true},
     "fallback":{"title":"환율 확인","body":""},"detail":"지금 {{환율}}원"}
    """#

    func testSourcesDecode() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"""
            [{"id":"subway","name":"지하철 도착","attribution":"서울특별시 · 지하철 실시간 도착정보",
              "inputs":[{"name":"line","label":"호선","parent":null},{"name":"station","label":"역","parent":"line"}],
              "values":[{"key":"next","label":"다음 열차","numeric":false,"unit":"","sample":"3분 후","grade":false},
                        {"key":"pm10","label":"미세먼지","numeric":true,"unit":"㎍/㎥","sample":"30","grade":true}]}]
            """#.utf8))
        }
        let s = try await makeClient().dataSources()
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/data/sources")
        XCTAssertEqual(s.first?.inputs.last?.parent, "line")
        XCTAssertNil(s.first?.inputs.first?.parent)
        XCTAssertEqual(s.first?.values.last?.grade, true)
        XCTAssertEqual(s.first?.values.first?.sample, "3분 후")
    }

    func testOptionsQuery() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"options":[{"code":"0222","name":"강남"}]}"#.utf8)) }
        let o = try await makeClient().dataOptions(source: "subway", input: "station", query: "강", parent: "2")
        XCTAssertEqual(o, [DataOption(code: "0222", name: "강남")])
        let items = URLComponents(url: StubProtocol.lastRequest!.url!, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") }),
                       ["source": "subway", "input": "station", "q": "강", "parent": "2"])
    }

    func testWorkflowRoundTripAndExplicitNulls() throws {
        let w = try JSONDecoder().decode(Workflow.self, from: Data(workflowJSON.utf8))
        XCTAssertEqual(w.inputs["currency"], InputSetting(mode: .pick, value: nil))
        XCTAssertEqual(w.condition?.op, .lte)
        XCTAssertEqual(w.condition?.threshold, 1350)
        XCTAssertEqual(w.detail, "지금 {{환율}}원")

        let out = try json(JSONEncoder().encode(w))
        XCTAssertEqual(Set(out.keys), ["source", "inputs", "values", "condition", "fallback", "detail"])
        let input = (out["inputs"] as! [String: Any])["currency"] as! [String: Any]
        XCTAssertEqual(input["mode"] as? String, "pick")
        XCTAssertTrue(input["value"] is NSNull)

        let none = Workflow(source: "fx", inputs: [:], values: [WorkflowValue(key: "rate", label: "환율")],
                            fallback: WorkflowFallback(title: "t"))
        let o2 = try json(JSONEncoder().encode(none))
        XCTAssertTrue(o2["condition"] is NSNull)
        XCTAssertEqual((o2["fallback"] as! [String: Any])["body"] as? String, "")
    }

    func testTemplateDetailWithWorkflowsAndWeekdays() throws {
        let item = #"{"position":0,"title":"환율","offsetDays":-1,"fields":[],"workflow":\#(workflowJSON)}"#
        XCTAssertEqual(try JSONDecoder().decode(TemplateItem.self, from: Data(item.utf8)).workflow?.source, "fx")
        let cycle = #"{"unit":"week","interval":1,"count":10,"title":"t","body":"b","weekdays":[1,3,5],"workflow":\#(workflowJSON)}"#
        let c = try JSONDecoder().decode(CycleInfo.self, from: Data(cycle.utf8))
        XCTAssertEqual(c.weekdays, [1, 3, 5])
        XCTAssertEqual(c.workflow?.values.first?.label, "환율")
        let s = try JSONDecoder().decode(TemplateSummary.self, from: Data(#"{"id":"t1","name":"a","emoji":"x","kind":"date","categoryId":"c","summary":"s","downloads":0,"isOfficial":true,"authorNickname":null,"likes":0,"hasData":true,"conditional":false}"#.utf8))
        XCTAssertEqual(s.hasData, true)
        XCTAssertNil(s.sourceName)
        let named = try JSONDecoder().decode(TemplateSummary.self, from: Data(#"{"id":"t1","name":"a","emoji":"x","kind":"date","categoryId":"c","summary":"s","downloads":0,"isOfficial":true,"authorNickname":null,"likes":0,"hasData":true,"conditional":false,"sourceName":"환율"}"#.utf8))
        XCTAssertEqual(named.sourceName, "환율")
        XCTAssertEqual(s.conditional, false)
    }

    func testOldResponsesDecodeWithoutNewKeys() throws {
        let c = try JSONDecoder().decode(CycleInfo.self, from: Data(#"{"unit":"day","interval":1,"count":3,"title":"t","body":null}"#.utf8))
        XCTAssertNil(c.weekdays)
        XCTAssertNil(c.workflow)
        let i = try JSONDecoder().decode(TemplateItem.self, from: Data(#"{"position":0,"title":"a","offsetDays":1,"fields":[]}"#.utf8))
        XCTAssertNil(i.workflow)
        let u = try JSONDecoder().decode(UnitView.self, from: Data(#"{"unitKey":"item:a","title":"t","body":"","buttonLabel":"완료","offsetDays":1,"sendAt":null,"state":"past","deliveryId":null,"completedAt":null}"#.utf8))
        XCTAssertNil(u.hasData)
        XCTAssertNil(u.conditional)
    }

    func testRoutineDetailWithWorkflowsAndSkipped() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"""
            {"id":"r1","name":"환율","emoji":"💱","kind":"date","status":"active","dateLabel":"출발일","baseDate":"2027-03-01",
             "next":null,"ddays":3,"progress":{"done":0,"total":1},"streak":null,
             "startDate":null,"notifyTime":"09:00","timeZone":"Asia/Seoul","buttonLabel":"완료","cycle":null,"list":null,
             "units":[{"unitKey":"item:a","title":"환율","body":"","buttonLabel":"완료","offsetDays":-1,"sendAt":null,"state":"skipped","deliveryId":"d1","completedAt":null,"hasData":true,"conditional":true}],
             "items":[],
             "workflows":[{"target":"a1","source":"fx","sourceName":"환율",
               "inputs":[{"name":"currency","label":"통화","mode":"pick","code":"USD","display":"미국 달러"},
                         {"name":"x","label":"x","mode":"fixed","code":null,"display":null}],
               "condition":{"key":"rate","op":"gte","threshold":1400,"enabled":true,"label":"환율"}}]}
            """#.utf8))
        }
        let d = try await makeClient().routine(id: "r1")
        XCTAssertEqual(d.units.first?.state, .skipped)
        XCTAssertEqual(d.units.first?.hasData, true)
        XCTAssertEqual(d.units.first?.conditional, true)
        let w = try XCTUnwrap(d.workflows?.first)
        XCTAssertEqual(w.target, "a1")
        XCTAssertEqual(w.sourceName, "환율")
        XCTAssertEqual(w.inputs.first?.display, "미국 달러")
        XCTAssertNil(w.inputs.last?.code)
        XCTAssertEqual(w.condition?.label, "환율")
        XCTAssertEqual(w.condition?.op, .gte)
    }

    func testStartRequestDataInputs() throws {
        func enc(_ r: StartRequest) throws -> [String: Any] { try json(JSONEncoder().encode(r)) }
        let none = try enc(StartRequest(baseDate: "2027-03-01", notifyTime: "09:00", timeZone: "Asia/Seoul"))
        XCTAssertNil(none["dataInputs"])
        let empty = try enc(StartRequest(baseDate: "2027-03-01", notifyTime: "09:00", timeZone: "Asia/Seoul", dataInputs: [:]))
        XCTAssertEqual((empty["dataInputs"] as? [String: Any])?.count, 0)
        let some = try enc(StartRequest(startDate: "2027-03-01", notifyTime: "09:00", timeZone: "Asia/Seoul",
                                        dataInputs: ["cycle": ["station": "0222"], "0": ["currency": "USD"]]))
        XCTAssertEqual((some["dataInputs"] as? [String: [String: String]])?["cycle"], ["station": "0222"])
    }

    func testRoutineEditWorkflowsAndWeekdays() throws {
        let edit = RoutineEdit(cycle: .init(weekdays: [1, 3, 5]),
                               workflows: [WorkflowEdit(target: "cycle", inputs: ["station": "0222"], threshold: 30, conditionEnabled: false),
                                           WorkflowEdit(target: "a1")])
        let o = try json(JSONEncoder().encode(edit))
        XCTAssertEqual(Set(o.keys), ["cycle", "workflows"])
        XCTAssertEqual((o["cycle"] as! [String: Any])["weekdays"] as? [Int], [1, 3, 5])
        let ws = o["workflows"] as! [[String: Any]]
        XCTAssertEqual(ws[0]["conditionEnabled"] as? Bool, false)
        XCTAssertEqual(ws[0]["threshold"] as? Double, 30)
        XCTAssertEqual(Set(ws[1].keys), ["target"])
    }

    func testRoutineEditWeekdaysTriState() throws {
        let cleared = try json(JSONEncoder().encode(RoutineEdit(cycle: .init(weekdays: .everyInterval))))
        let c = cleared["cycle"] as! [String: Any]
        XCTAssertEqual(Set(c.keys), ["weekdays"])
        XCTAssertTrue(c["weekdays"] is NSNull)
        let omitted = try json(JSONEncoder().encode(RoutineEdit(cycle: .init(interval: 2))))
        XCTAssertEqual(Set((omitted["cycle"] as! [String: Any]).keys), ["interval"])
        let days = try json(JSONEncoder().encode(RoutineEdit(cycle: .init(weekdays: .days([2, 4])))))
        XCTAssertEqual((days["cycle"] as! [String: Any])["weekdays"] as? [Int], [2, 4])
    }

    func testDeliveryDetail() async throws {
        StubProtocol.handler = { _ in
            (200, Data(#"""
            {"id":"d1","routineId":"r1","routineName":"환율","emoji":"💱","unitKey":"item:a","title":"환율 1,380원","body":"",
             "buttonLabel":"확인","status":"sent","sentAt":"2027-03-01T00:00:00.000Z","skipReason":null,"completedAt":null,
             "data":{"sourceName":"환율","attribution":"한국수출입은행 · 현재환율","fetchedAt":"2027-02-28T02:00:00.000Z","stale":true,
                     "values":[{"label":"환율","display":"1,380.5원"}]},
             "detail":"지금 1,380.5원"}
            """#.utf8))
        }
        let d = try await makeClient().delivery(id: "d1")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/deliveries/d1")
        XCTAssertEqual(d.data?.stale, true)
        XCTAssertEqual(d.data?.values.first?.display, "1,380.5원")
        XCTAssertEqual(d.data?.fetchedAt, ISO8601DateFormatter().date(from: "2027-02-28T02:00:00Z"))
        XCTAssertEqual(d.detail, "지금 1,380.5원")

        StubProtocol.handler = { _ in
            (200, Data(#"{"id":"d2","routineId":"r1","routineName":"n","emoji":"x","unitKey":null,"title":"t","body":"","buttonLabel":"b","status":"skipped","sentAt":null,"skipReason":"condition_unmet","completedAt":null,"data":null,"detail":null}"#.utf8))
        }
        let s = try await makeClient().delivery(id: "d2")
        XCTAssertNil(s.data)
        XCTAssertEqual(s.skipReason, "condition_unmet")
    }

    func testPushDelivery() {
        XCTAssertEqual(PushDelivery(userInfo: ["deliveryId": "d1", "hasData": true]), PushDelivery(userInfo: ["deliveryId": "d1", "hasData": true]))
        XCTAssertEqual(PushDelivery(userInfo: ["deliveryId": "d1", "hasData": true])?.hasData, true)
        XCTAssertEqual(PushDelivery(userInfo: ["deliveryId": "d1"])?.hasData, false)
        XCTAssertNil(PushDelivery(userInfo: [:]))
    }

    func testWeekdaysText() {
        XCTAssertEqual(RoutineFormat.weekdaysText([1, 2, 3, 4, 5]), "평일")
        XCTAssertEqual(RoutineFormat.weekdaysText([6, 7]), "주말")
        XCTAssertEqual(RoutineFormat.weekdaysText([1, 2, 3, 4, 5, 6, 7]), "매일")
        XCTAssertEqual(RoutineFormat.weekdaysText([1, 3, 5]), "월·수·금")
    }

    func testSkipReasonText() {
        XCTAssertEqual(RoutineFormat.skipReasonText("condition_unmet"), "조건에 맞지 않아 건너뛰었어요")
        XCTAssertEqual(RoutineFormat.skipReasonText("data_unavailable"), "데이터를 받지 못해 건너뛰었어요")
        XCTAssertEqual(RoutineFormat.skipReasonText(nil), "")
        XCTAssertEqual(RoutineFormat.skipReasonText("other"), "")
        XCTAssertEqual(RoutineFormat.skipReasonText("holiday"), "공휴일이라 쉬었어요")
    }
}

final class CreateTemplateWorkflowTests: XCTestCase {
    private let wf = Workflow(source: "fx", inputs: ["currency": InputSetting(mode: .pick)],
                              values: [WorkflowValue(key: "rate", label: "환율")], fallback: WorkflowFallback(title: "t"))

    private func encode(_ c: CreateTemplateRequest.Content) throws -> [String: Any] {
        let r = CreateTemplateRequest(name: "n", categoryId: "c", published: false, content: c)
        return try JSONSerialization.jsonObject(with: JSONEncoder().encode(r)) as! [String: Any]
    }

    func testDateItemWorkflow() throws {
        let o = try encode(.date(dateLabel: "출발일", items: [
            .init(title: "a", offsetDays: 1, workflow: wf), .init(title: "b", offsetDays: 2)]))
        let items = o["items"] as! [[String: Any]]
        let w = items[0]["workflow"] as! [String: Any]
        XCTAssertEqual(w["source"] as? String, "fx")
        XCTAssertTrue(w["condition"] is NSNull)
        XCTAssertNil(items[1]["workflow"])
    }

    func testCycleWeekdaysAndWorkflow() throws {
        let o = try encode(.cycle(unit: "week", interval: 2, count: 4, title: "t", body: "", weekdays: [1, 3, 5], workflow: wf))
        let c = o["cycle"] as! [String: Any]
        XCTAssertEqual(c["weekdays"] as? [Int], [1, 3, 5])
        XCTAssertEqual((c["workflow"] as? [String: Any])?["source"] as? String, "fx")
        let plain = try encode(.cycle(unit: "day", interval: 1, count: 3, title: "t", body: ""))
        let p = plain["cycle"] as! [String: Any]
        XCTAssertNil(p["weekdays"])
        XCTAssertNil(p["workflow"])
    }

    func testCycleSkipHolidays() throws {
        let old = try JSONDecoder().decode(CycleInfo.self, from: Data(#"{"unit":"day","interval":1,"count":3,"title":"t","body":null}"#.utf8))
        XCTAssertFalse(old.skipHolidays)
        let on = try JSONDecoder().decode(CycleInfo.self, from: Data(#"{"unit":"day","interval":1,"count":3,"title":"t","body":null,"skipHolidays":true}"#.utf8))
        XCTAssertTrue(on.skipHolidays)
        let created = try encode(.cycle(unit: "day", interval: 1, count: 3, title: "t", body: "", skipHolidays: true))
        XCTAssertEqual((created["cycle"] as! [String: Any])["skipHolidays"] as? Bool, true)
        let plain = try encode(.cycle(unit: "day", interval: 1, count: 3, title: "t", body: ""))
        XCTAssertEqual((plain["cycle"] as! [String: Any])["skipHolidays"] as? Bool, false)
        let patch = try JSONSerialization.jsonObject(with: JSONEncoder().encode(RoutineEdit.Cycle(skipHolidays: true))) as! [String: Any]
        XCTAssertEqual(patch.count, 1)
        XCTAssertEqual(patch["skipHolidays"] as? Bool, true)
    }
}
