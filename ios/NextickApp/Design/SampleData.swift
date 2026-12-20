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
      {"id":"t1","name":"해외여행 준비 체크리스트","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계 · 출국일 기준","downloads":120,"isOfficial":true},
      {"id":"t2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","categoryId":"saving","summary":"120회 · 매월 반복","downloads":90,"isOfficial":true},
      {"id":"t3","name":"영어 단어 300","emoji":"📖","kind":"list","categoryId":"study","summary":"30일 · 매일 10개","downloads":80,"isOfficial":true}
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
      {"id":"t1","name":"해외여행 준비 체크리스트","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계 · 출국일 기준","downloads":1200,"isOfficial":true},
      {"id":"t2","name":"10년 내집마련 적금","emoji":"🏠","kind":"cycle","categoryId":"saving","summary":"120회 · 매월 반복","downloads":860,"isOfficial":false,"authorNickname":"짠테크왕"},
      {"id":"t3","name":"영어 단어 300","emoji":"📖","kind":"list","categoryId":"study","summary":"30일 · 매일 10개","downloads":80,"isOfficial":true}
    ],"nextCursor":null}
    """)

    static let templateDetail: TemplateDetail = decode("""
    {"id":"t1","name":"해외여행 준비 체크리스트","emoji":"✈️","kind":"date","categoryId":"travel","summary":"8단계 · 출국일 기준",
     "downloads":1200,"isOfficial":true,"description":"출국일만 넣으면 단계별로 알려드려요","dateLabel":"출국일","buttonLabel":"완료",
     "items":[{"position":0,"title":"항공권 예약","offsetDays":120},{"position":1,"title":"숙소 예약","offsetDays":90},
      {"position":2,"title":"여권 만료일 확인","offsetDays":45},{"position":3,"title":"비자/입국 서류 확인","offsetDays":30},
      {"position":4,"title":"환전","offsetDays":7},{"position":5,"title":"짐 싸기","offsetDays":2},
      {"position":6,"title":"온라인 체크인","offsetDays":1},{"position":7,"title":"출국","offsetDays":0}]}
    """)

    private static func decode<T: Decodable>(_ json: String) -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(T.self, from: Data(json.utf8))
    }
}
#endif
