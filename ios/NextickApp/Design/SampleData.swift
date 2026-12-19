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

    private static func decode<T: Decodable>(_ json: String) -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(T.self, from: Data(json.utf8))
    }
}
#endif
