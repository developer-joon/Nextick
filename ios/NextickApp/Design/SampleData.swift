#if DEBUG
import Foundation
import NextickKit

/// Preview data matching mockups ② and ㉔.
enum SampleData {
    static let routines: [RoutineSummary] = decode("""
    [
      {"id":"r1","name":"도쿄 여행 준비","emoji":"✈️","kind":"date","status":"active","dateLabel":"출국일","baseDate":"2027-02-03",
       "next":{"title":"여권 확인","sendAt":"2026-12-21T00:00:00Z"},"ddays":45,"progress":{"done":3,"total":8}},
      {"id":"r2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","status":"active",
       "next":{"title":"적금 넣기","sendAt":"2027-01-25T00:00:00Z"},"progress":{"done":14,"total":120}},
      {"id":"r3","name":"영어 단어 하루 10개","emoji":"📖","kind":"list","status":"active",
       "next":{"title":"apple","sendAt":"2026-12-21T00:00:00Z"},"progress":{"done":18,"total":30},"streak":12},
      {"id":"r4","name":"결혼 준비","emoji":"💍","kind":"date","status":"active","dateLabel":"결혼식","baseDate":"2027-06-18",
       "next":{"title":"웨딩홀 투어","sendAt":"2027-01-10T00:00:00Z"},"ddays":180,"progress":{"done":2,"total":10}}
    ]
    """)

    static let templates: [TemplateSummary] = decode("""
    [
      {"id":"t1","name":"해외여행 준비 체크리스트","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계 · 출국일 기준","downloads":120,"isOfficial":true,"likes":0},
      {"id":"t2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","categoryId":"saving","summary":"120회 · 매월 반복","downloads":90,"isOfficial":true,"likes":12},
      {"id":"t3","name":"영어 단어 300","emoji":"📖","kind":"list","categoryId":"study","summary":"30일 · 매일 10개","downloads":80,"isOfficial":true,"likes":0}
    ]
    """)

    static let categories: [NextickKit.Category] = decode("""
    [{"id":"travel","name":"여행","emoji":"✈️"},{"id":"health","name":"건강·운동","emoji":"💪"},
     {"id":"diet","name":"식단·다이어트","emoji":"🥗"},{"id":"mind","name":"마음·수면","emoji":"🧘"},
     {"id":"saving","name":"돈·저축","emoji":"💰"},{"id":"invest","name":"투자·재테크","emoji":"📈"},
     {"id":"study","name":"공부·어학","emoji":"📖"},{"id":"exam","name":"시험·자격증","emoji":"🎓"}]
    """)

    static let templatePage: TemplatePage = decode("""
    {"templates":[
      {"id":"t1","name":"해외여행 준비 체크리스트","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계 · 출국일 기준","downloads":1200,"isOfficial":true,"likes":340},
      {"id":"t2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","categoryId":"saving","summary":"120회 · 매월 반복","downloads":860,"isOfficial":false,"authorNickname":"짠테크왕","likes":1500},
      {"id":"t3","name":"영어 단어 300","emoji":"📖","kind":"list","categoryId":"study","summary":"30일 · 매일 10개","downloads":80,"isOfficial":true,"likes":0}
    ],"nextCursor":null}
    """)

    static let templateDetail: TemplateDetail = decode("""
    {"id":"t1","name":"해외여행 준비 체크리스트","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계 · 출국일 기준",
     "downloads":1200,"isOfficial":true,"comments":24,"likes":340,"liked":false,"sourceNote":"외교부 해외안전여행 · 항공사 안내","originAuthorNickname":"여행러","description":"출국일만 넣으면 단계별로 알려드려요","dateLabel":"출국일","buttonLabel":"완료",
     "items":[{"position":0,"title":"항공권 예약","offsetDays":120},{"position":1,"title":"숙소 예약","offsetDays":90},
      {"position":2,"title":"여권 만료일 확인","offsetDays":45},{"position":3,"title":"비자/입국 서류 확인","offsetDays":30},
      {"position":4,"title":"환전","offsetDays":7},{"position":5,"title":"짐 싸기","offsetDays":2},
      {"position":6,"title":"온라인 체크인","offsetDays":1},{"position":7,"title":"출국","offsetDays":0}]}
    """)

    static let profile: Profile = decode("""
    {"id":"u1","nickname":"짠테크왕","bio":"10년째 내집마련 준비 중","color":1,"routines":12,"followers":1240,"downloads":3100,"following":false,
     "templates":[
      {"id":"t2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","categoryId":"saving","summary":"120회 · 매월 반복","downloads":860,"isOfficial":false,"authorId":"u1","authorNickname":"짠테크왕","likes":0},
      {"id":"t4","name":"연말정산 준비","emoji":"💳","kind":"date","categoryId":"saving","summary":"6단계 · 1월 15일 기준","downloads":210,"isOfficial":false,"authorId":"u1","authorNickname":"짠테크왕","likes":0},
      {"id":"t5","name":"비상금 6개월 모으기","emoji":"💰","kind":"cycle","categoryId":"saving","summary":"26회 · 격주 반복","downloads":150,"isOfficial":false,"authorId":"u1","authorNickname":"짠테크왕","likes":0}
     ]}
    """)

    /// ㊲ rows: public, public, private, hidden.
    static let myTemplates: [MyTemplate] = decode("""
    [
      {"id":"t2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","categoryId":"saving","summary":"120회 · 매월 반복","downloads":860,"isOfficial":false,"likes":210,"published":true,"hidden":false,"comments":12},
      {"id":"t4","name":"연말정산 준비","emoji":"💳","kind":"date","categoryId":"saving","summary":"6단계 · 1월 15일 기준","downloads":210,"isOfficial":false,"likes":40,"published":true,"hidden":false,"comments":3},
      {"id":"t5","name":"비상금 모으기","emoji":"💰","kind":"cycle","categoryId":"saving","summary":"26회 · 격주 반복","downloads":0,"isOfficial":false,"likes":0,"published":false,"hidden":false,"comments":0},
      {"id":"t9","name":"주식 공부","emoji":"⚠️","kind":"list","categoryId":"invest","summary":"30일 · 매일 1개","downloads":12,"isOfficial":false,"likes":1,"published":true,"hidden":true,"actionId":"a1","comments":0}
    ]
    """)

    /// 사유 보기 for the hidden ㊲ row, in its three states.
    static func moderationAction(appealed: Bool = false, resolution: String? = nil) -> ModerationAction {
        let day = Calendar(identifier: .gregorian).date(from: DateComponents(
            timeZone: TimeZone(identifier: "Asia/Seoul"), year: 2026, month: 12, day: 18, hour: 12))!
        return ModerationAction(id: "a1", targetType: "template", targetId: "t9", targetName: "주식 공부", action: "hide",
                                reason: "특정 종목 매수를 권유하는 내용이 있어요.", createdAt: day,
                                appeal: appealed || resolution != nil ? "종목 추천이 아니라 공부 기록이에요." : nil,
                                appealedAt: appealed || resolution != nil ? day.addingTimeInterval(86_400) : nil,
                                resolution: resolution)
    }

    static let me = Me(id: "u1", nickname: "짠테크왕", provider: .kakao, bio: "10년째 내집마련 준비 중", color: 1,
                       followers: 1240, following: 8)

    static let notificationSettings = NotificationSettings(
        notifyRoutine: true, dnd: QuietHours(start: 22 * 60, end: 7 * 60), notifyFollowNew: true,
        notifyComment: true, notifyNewFollower: false, timeZone: "Asia/Seoul")

    static let followingUsers: [FollowingUser] = [
        FollowingUser(id: "u1", nickname: "짠테크왕", color: 1, routines: 12),
        FollowingUser(id: "u2", nickname: "이사고수", color: 2, routines: 5),
        FollowingUser(id: "u3", nickname: "하늘", color: 3, routines: 2),
    ]

    static let blockedUsers: [BlockedUser] = [
        BlockedUser(id: "u9", nickname: "익명의 광고왕", color: 5,
                    blockedAt: Calendar(identifier: .gregorian).date(from: DateComponents(
                        timeZone: TimeZone(identifier: "Asia/Seoul"), year: 2026, month: 10, day: 12, hour: 12))!),
    ]

    static let commentPage: CommentPage = {
        let now = Date()
        func ago(_ days: Double) -> Date { now.addingTimeInterval(-days * 86_400) }
        return CommentPage(comments: [
            Comment(id: "c1", userId: "u1", nickname: "짠테크왕", color: 1, body: "비자 단계가 D-30이면 미국은 늦어요. ESTA는 더 일찍 하세요!", createdAt: ago(2), mine: false),
            Comment(id: "c2", userId: "me", nickname: "나", color: 2, body: "덕분에 여권 만료 놓칠 뻔한 걸 잡았어요 감사합니다 🙏", createdAt: ago(5), mine: true),
            Comment(id: "c3", userId: "u3", nickname: "하늘", color: 3, body: "eSIM은 D-3이면 충분했어요.", createdAt: ago(8), mine: false),
        ], nextCursor: nil)
    }()

    /// ISO time `days` from today at `hour:minute` local, so "오늘" rows show in previews.
    private static func at(_ days: Int, _ hour: Int = 9, _ minute: Int = 0) -> String {
        let day = Calendar.current.date(byAdding: .day, value: days, to: Date())!
        let date = Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: day)!
        return ISO8601DateFormatter().string(from: date)
    }

    private static func unit(_ key: String, _ title: String, _ state: String, sendAt: String?, offset: Int? = nil,
                             body: String? = nil) -> String {
        let send = sendAt.map { "\"\($0)\"" } ?? "null"
        let delivery = sendAt == nil ? "null" : "\"d-\(key)\""
        return """
        {"unitKey":"\(key)","title":"\(title)","body":"\(body ?? title)","buttonLabel":"완료","offsetDays":\(offset.map(String.init) ?? "null"),
         "sendAt":\(send),"state":"\(state)","deliveryId":\(delivery)}
        """
    }

    /// ③ 도쿄 여행 준비, in the server's shape: unit titles are push titles, step names live in `items`.
    static var dateDetail: RoutineDetail {
        let steps: [(String, Int, String, Int)] = [
            ("항공권 예약", 120, "past", -75), ("숙소 예약", 90, "done", -45), ("휴가 신청", 60, "missed", -15),
            ("여권 만료일 확인", 45, "upcoming", 0), ("비자/입국 서류 확인", 30, "upcoming", 15),
            ("여행자 보험 가입", 14, "upcoming", 31), ("환전 · eSIM", 3, "upcoming", 42), ("짐 싸기", 1, "upcoming", 44),
        ]
        let units = steps.enumerated().map { i, s in
            unit("item:i\(i)", "도쿄 여행 준비 · \(RoutineFormat.dday(s.1))", s.2, sendAt: s.2 == "past" ? nil : at(s.3),
                 offset: s.1, body: "\(s.0) 할 때예요")
        }
        let items = steps.enumerated().map { i, s in
            #"{"id":"i\#(i)","position":\#(i + 1),"title":"\#(s.0)","body":"\#(s.0) 할 때예요","buttonLabel":null,"offsetDays":\#(s.1)}"#
        }
        return decode("""
        {"id":"r1","name":"도쿄 여행 준비","emoji":"✈️","kind":"date","status":"active","dateLabel":"출국일","baseDate":"2027-02-03",
         "ddays":45,"progress":{"done":1,"total":7},"notifyTime":"09:00","timeZone":"Asia/Seoul","buttonLabel":"완료",
         "units":[\(units.joined(separator: ","))],"items":[\(items.joined(separator: ","))]}
        """)
    }

    /// ㉕ 영어 단어 하루 10개 (4 a day here, 30 minutes apart).
    static var listDetail: RoutineDetail {
        let words = ["deadline · 마감 기한", "budget · 예산", "receipt · 영수증", "agree · 동의하다",
                     "invoice · 청구서", "refund · 환불", "schedule · 일정", "venue · 장소"]
        let units = words.enumerated().map { i, w in
            unit("item:w\(i)", w, i < 2 ? "done" : "upcoming", sendAt: at(i / 4, 8 + (i % 4) / 2, (i % 2) * 30))
        }
        return decode("""
        {"id":"r3","name":"영어 단어 하루 10개","emoji":"📖","kind":"list","status":"active","progress":{"done":120,"total":300},
         "streak":12,"startDate":"2026-09-01","notifyTime":"08:00","timeZone":"Asia/Seoul","buttonLabel":"외웠어요",
         "list":{"perDay":4,"sendMode":"each","spacingMinutes":30},"units":[\(units.joined(separator: ","))],
         "items":[\(words.enumerated().map { #"{"id":"w\#($0)","position":\#($0 + 1),"title":"\#($1)","body":"","buttonLabel":null,"offsetDays":null}"# }.joined(separator: ","))]}
        """)
    }

    /// ㉖ 10년 내집마련 적금.
    static var cycleDetail: RoutineDetail {
        let rows: [(Int, String, Int)] = [(12, "missed", -88), (13, "done", -57), (14, "done", -26), (15, "upcoming", 5), (16, "upcoming", 35)]
        let units = rows.map { unit("cycle:\($0.0)", "\($0.0)회차 납입", $0.1, sendAt: at($0.2)) }
        return decode("""
        {"id":"r2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","status":"active","progress":{"done":14,"total":120},
         "startDate":"2025-09-25","notifyTime":"09:00","timeZone":"Asia/Seoul","buttonLabel":"넣었어요",
         "cycle":{"unit":"month","interval":1,"count":120,"title":"{{회차}}회차 납입","body":"적금 넣을 날이에요"},
         "units":[\(units.joined(separator: ","))],"items":[]}
        """)
    }

    /// ㉗
    static var stoppedDetail: RoutineDetail {
        decode("""
        {"id":"r9","name":"해외 투자 비법 루틴","emoji":"📈","kind":"date","status":"stopped","dateLabel":"시작일","baseDate":"2027-01-10",
         "ddays":20,"progress":{"done":2,"total":6},"notifyTime":"09:00","timeZone":"Asia/Seoul","buttonLabel":"완료","units":[],"items":[]}
        """)
    }

    private static func decode<T: Decodable>(_ json: String) -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(T.self, from: Data(json.utf8))
    }
}
#endif
