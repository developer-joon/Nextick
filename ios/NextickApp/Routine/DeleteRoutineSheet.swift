import SwiftUI

/// ⑤ 루틴 삭제 확인 시트.
struct DeleteRoutineSheet: View {
    let upcomingCount: Int
    let onDelete: () async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var isDeleting = false
    @State private var failed = false

    var body: some View {
        VStack(spacing: 0) {
            Text(verbatim: "🗑️").font(.system(size: 44))
            Text("루틴을 삭제할까요?").font(.system(size: 19, weight: .heavy)).padding(.top, 10)
            VStack(spacing: 2) {
                Text("남은 알림 \(upcomingCount)개가 모두 취소돼요.")
                Text("완료한 기록은 히스토리에 남아요.")
            }
            .font(.system(size: 14))
            .foregroundStyle(Theme.secondaryText)
            .multilineTextAlignment(.center)
            .padding(.top, 6)
            .padding(.bottom, 20)
            if failed {
                Text("삭제하지 못했어요. 다시 시도해 주세요.").font(.system(size: 13)).foregroundStyle(.red).padding(.bottom, 8)
            }
            Button { Task { await delete() } } label: {
                Group { if isDeleting { ProgressView() } else { Text("삭제") } }
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.destructive, in: RoundedRectangle(cornerRadius: 14))
            }
            .disabled(isDeleting)
            Button { dismiss() } label: {
                Text("취소")
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.secondaryButton, in: RoundedRectangle(cornerRadius: 14))
            }
            .padding(.top, 8)
        }
        .font(.system(size: 16, weight: .bold))
        .foregroundStyle(.white)
        .buttonStyle(.plain)
        .padding(20)
        .presentationDetents([.height(340)])
        .presentationBackground(Theme.surface)
        .interactiveDismissDisabled(isDeleting)
        .preferredColorScheme(.dark)
    }

    private func delete() async {
        failed = false
        isDeleting = true
        defer { isDeleting = false }
        do {
            try await onDelete()
            dismiss()
        } catch {
            failed = true
        }
    }
}

#if DEBUG
#Preview("삭제 확인") {
    Theme.background.ignoresSafeArea()
        .sheet(isPresented: .constant(true)) { DeleteRoutineSheet(upcomingCount: 5) {} }
}
#endif
