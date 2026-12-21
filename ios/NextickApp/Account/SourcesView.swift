import SwiftUI

/// ㊵ 자료 출처 · 문의. Official data providers are all listed, whichever sources the server has on.
struct SourcesView: View {
    var body: some View {
        List {
            Section {
                source("New General Service List", "영어 단어 목록 · CC BY-SA 4.0")
                source("Tatoeba", "예문 · CC BY 2.0 FR")
                source(String(localized: "환율"), "한국수출입은행 · 현재환율")
                source(String(localized: "날씨"), "기상청 · 단기예보")
                source(String(localized: "미세먼지"), "한국환경공단 에어코리아 · 실시간 측정 자료(미확인 자료일 수 있어요)")
                source(String(localized: "지하철 도착"), "서울특별시 · 지하철 실시간 도착정보")
                source(String(localized: "주가"), "금융위원회 · 주식시세정보")
                source(String(localized: "버스 도착"), "서울특별시·경기도 · 버스 도착 정보")
                source(String(localized: "자외선"), "기상청 · 생활기상지수")
                source(String(localized: "꽃가루"), "기상청 · 보건기상지수")
                source(String(localized: "유가"), "한국석유공사 오피넷 · 지역별 평균 가격")
            }
            Section("문의하기") {
                Link(destination: URL(string: "mailto:nextick.support@gmail.com")!) {
                    HStack {
                        Text("운영자에게 메일 보내기")
                        Spacer()
                        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.tertiaryText)
                    }
                }
            }
        }
        .navigationTitle("자료 출처")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func source(_ name: String, _ detail: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: name).font(.system(size: 16, weight: .bold))
            Text(detail).font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
        }
    }
}

#if DEBUG
#Preview("자료 출처") {
    NavigationStack { SourcesView() }.preferredColorScheme(.dark)
}
#endif
