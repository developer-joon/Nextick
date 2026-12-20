import NextickKit
import SwiftUI

/// ㉘ 신고 사유. Shared by routines, comments and users.
struct ReportSheet: View {
    let target: ReportTarget
    let session: SessionStore
    /// Called after the report is accepted, with the sheet already asking to close.
    var onSent: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @State private var reason: ReportReason?
    @State private var detail = ""
    @State private var sending = false
    @State private var failure: CommunityFailure?

    private let detailLimit = 500

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    label("사유를 골라 주세요")
                    VStack(spacing: 0) {
                        ForEach(ReportReason.allCases, id: \.self) { item in
                            Button { reason = item } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: reason == item ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(reason == item ? Theme.accent : Theme.tertiaryText)
                                    Text(verbatim: item.title).foregroundStyle(.primary)
                                    Spacer()
                                }
                                .padding(.vertical, 13).padding(.horizontal, 16)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(reason == item ? .isSelected : [])
                            if item != ReportReason.allCases.last { Divider().overlay(Theme.divider) }
                        }
                    }
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                    .padding(.horizontal, 16)

                    label("자세한 내용 (선택)")
                    TextEditor(text: $detail)
                        .scrollContentBackground(.hidden)
                        .limit($detail, detailLimit)
                        .frame(height: 90)
                        .padding(8)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                        .overlay(alignment: .topLeading) {
                            if detail.isEmpty {
                                Text("내용을 적어 주세요").foregroundStyle(Theme.tertiaryText)
                                    .padding(.horizontal, 13).padding(.top, 16).allowsHitTesting(false)
                            }
                        }
                        .padding(.horizontal, 16)

                    Text("신고한 콘텐츠는 내 화면에서 바로 숨겨져요.")
                        .font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
                        .padding(.horizontal, 16).padding(.top, 10)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.background)
            .navigationTitle("신고하기")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("보내기") { Task { await send() } }
                        .disabled(reason == nil || sending)
                }
            }
            .failureAlert($failure)
        }
        .presentationDetents([.large])
        .interactiveDismissDisabled(sending)
    }

    private func label(_ key: LocalizedStringKey) -> some View {
        Text(key).font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
            .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 8)
    }

    private func send() async {
        guard let reason, !sending else { return }
        sending = true
        defer { sending = false }
        let text = detail.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await session.call { try await $0.report(target, reason: reason, detail: text.isEmpty ? nil : text) }
            dismiss()
            onSent()
        } catch {
            if isGone(error) { dismiss(); onSent() } else { failure = CommunityFailure(error) == .suspended ? .suspended : .other }
        }
    }
}

#if DEBUG
#Preview("신고 사유") {
    ReportSheet(target: ReportTarget(type: .comment, id: "c1"), session: .shared)
        .preferredColorScheme(.dark)
}
#endif
