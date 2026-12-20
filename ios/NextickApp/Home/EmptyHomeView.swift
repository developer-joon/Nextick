import NextickKit
import SwiftUI

/// ㉔ 빈 홈: popular official templates as recommendations.
struct EmptyHomeView: View {
    let store: RoutineStore

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                Text(verbatim: "🧭").font(.system(size: 56)).padding(.top, 28)
                Text("아직 진행 중인 루틴이 없어요")
                    .font(.system(size: 20, weight: .heavy))
                    .padding(.top, 14)
                    .padding(.bottom, 6)
                Text("많이 쓰는 루틴으로 시작해 보세요")
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.secondaryText)
                    .padding(.bottom, 20)
                VStack(spacing: 12) {
                    ForEach(store.recommended) { template in
                        Button { store.openTemplateID = template.id; store.selectedTab = .hub } label: { TemplateRow(template: template) }
                            .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 16)
            }
            .frame(maxWidth: .infinity)
        }
        .refreshable { await store.reload() }
    }
}

private struct TemplateRow: View {
    let template: TemplateSummary

    var body: some View {
        HStack(spacing: 14) {
            Text(verbatim: template.emoji)
                .font(.system(size: 28))
                .frame(width: 56, height: 56)
                .background(Theme.cardGradient(for: template.id), in: RoundedRectangle(cornerRadius: 16))
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: template.name).font(.system(size: 16, weight: .bold))
                Text(verbatim: template.summary).font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
            }
            .lineLimit(1)
            Spacer(minLength: 0)
        }
        .foregroundStyle(.white)
        .padding(14)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
    }
}

#if DEBUG
#Preview("빈 홈") {
    let store = RoutineStore(loadRoutines: { [] }, loadRecommended: { SampleData.templates })
    return HomeView(store: store, session: .shared).task { await store.reload() }.preferredColorScheme(.dark)
}
#endif
