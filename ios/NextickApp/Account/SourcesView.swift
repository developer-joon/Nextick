import SwiftUI

/// ㊵ 자료 출처 · 문의. The official data provider row is added later (step 6).
struct SourcesView: View {
    var body: some View {
        List {
            Section {
                source("New General Service List", "영어 단어 목록 · CC BY-SA 4.0")
                source("Tatoeba", "예문 · CC BY 2.0 FR")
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
