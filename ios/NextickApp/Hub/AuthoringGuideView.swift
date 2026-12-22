import NextickKit
import SwiftUI

/// ㉙ 루틴 만드는 법. The official examples are fetched by slug; a slug the server does not serve (a draft) is simply not shown.
struct AuthoringGuideView: View {
    let session: SessionStore
    let onOpenTemplate: (String) -> Void

    private static let exampleSlugs = ["travel-abroad", "home-savings-10y", "english-words-300"]
    private static let steps: [(title: LocalizedStringKey, detail: LocalizedStringKey)] = [
        ("어떤 종류인지 고르기", "기준 날짜, 주기, 목록"),
        ("항목과 버튼 문구 쓰기", "\"외웠어요\"처럼 행동이 보이게"),
        ("공식 데이터 연결하기", "환율 같은 값을 알림에 넣기"),
        ("출처 적고 공개하기", "저작권이 있는 자료는 쓰지 않기"),
    ]

    @State private var examples: [TemplateDetail] = []

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("3분이면 충분해요").font(.system(size: 13)).foregroundStyle(.white.opacity(0.8))
                    Text("좋은 루틴 만들기").font(.system(size: 22, weight: .bold))
                }
                .foregroundStyle(.white)
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.cardGradients[3], in: RoundedRectangle(cornerRadius: 18))

                ForEach(Array(Self.steps.enumerated()), id: \.offset) { index, step in
                    HStack(spacing: 14) {
                        Text(verbatim: "\(index + 1)").font(.system(size: 20, weight: .bold))
                            .frame(width: 44, height: 44)
                            .background(Theme.secondaryButton, in: RoundedRectangle(cornerRadius: 14))
                        VStack(alignment: .leading, spacing: 4) {
                            Text(step.title).font(.system(size: 16, weight: .bold))
                            Text(step.detail).font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
                        }
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(.white)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
                }

                if !examples.isEmpty {
                    Text("공식 예시 보면서 만들기")
                        .font(.system(size: 15, weight: .bold)).foregroundStyle(.white)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, 8)
                    ForEach(examples) { detail in
                        Button { onOpenTemplate(detail.id) } label: { exampleCard(detail) }
                            .buttonStyle(.plain)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Theme.background)
        .navigationTitle("루틴 만드는 법")
        .navigationBarTitleDisplayMode(.inline)
        .task { await loadExamples() }
    }

    private func exampleCard(_ detail: TemplateDetail) -> some View {
        HStack(spacing: 14) {
            Text(verbatim: detail.emoji)
                .font(.system(size: 28))
                .frame(width: 56, height: 56)
                .background(Theme.cardGradient(for: detail.id), in: RoundedRectangle(cornerRadius: 16))
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: detail.name).font(.system(size: 16, weight: .bold)).lineLimit(1)
                Text(verbatim: detail.description)
                    .font(.system(size: 13)).foregroundStyle(Theme.tertiaryText).lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .foregroundStyle(.white)
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
    }

    /// Every slug is tried; one that fails (not published yet, or offline) just leaves its card out.
    private func loadExamples() async {
        var found: [String: TemplateDetail] = [:]
        for slug in Self.exampleSlugs {
            if let detail = try? await session.call({ try await $0.template(id: slug) }) { found[slug] = detail }
        }
        examples = Self.exampleSlugs.compactMap { found[$0] }
    }
}
