import SwiftUI

/// ㊶ 회원 탈퇴. This screen is the confirmation; `deleteAccount()` does the work.
struct DeleteAccountView: View {
    let store: SessionStore
    /// Pops back to ㉞ on cancel.
    var onCancel: () -> Void = {}

    @State private var deleting = false
    @State private var failed = false

    var body: some View {
        VStack(spacing: 0) {
            Text(verbatim: "🥲").font(.system(size: 36)).padding(.top, 10)
            Text("정말 탈퇴할까요?").font(.system(size: 16, weight: .heavy)).padding(.top, 8).padding(.bottom, 14)
            VStack(spacing: 0) {
                line("진행 중인 루틴과 기록이 삭제돼요")
                line("남은 알림이 모두 취소돼요")
                line("내 댓글이 삭제돼요")
                line("공개한 루틴은 \"탈퇴한 사용자\"로 남아요")
            }
            .padding(.horizontal, 16)
            Spacer()
            VStack(spacing: 10) {
                Button { Task { await delete() } } label: {
                    Text("탈퇴하기").font(.system(size: 16, weight: .bold)).foregroundStyle(.white)
                        .frame(maxWidth: .infinity).padding(.vertical, 14)
                        .background(Theme.destructive, in: RoundedRectangle(cornerRadius: 14))
                }
                Button(action: onCancel) {
                    Text("취소").font(.system(size: 16, weight: .bold)).foregroundStyle(.white)
                        .frame(maxWidth: .infinity).padding(.vertical, 14)
                        .background(Theme.secondaryButton, in: RoundedRectangle(cornerRadius: 14))
                }
            }
            .buttonStyle(.plain)
            .disabled(deleting)
            .padding(16)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("회원 탈퇴")
        .navigationBarTitleDisplayMode(.inline)
        .alert("탈퇴하지 못했어요. 잠시 후 다시 시도해 주세요.", isPresented: $failed) {
            Button("확인", role: .cancel) {}
        }
    }

    private func line(_ text: LocalizedStringKey) -> some View {
        HStack {
            Text(text).font(.system(size: 14))
            Spacer(minLength: 0)
        }
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.divider).frame(height: 1) }
    }

    private func delete() async {
        deleting = true
        defer { deleting = false }
        do { try await store.deleteAccount() } catch {
            // A signed-out error already returned the app to the login screen.
            if store.isSignedIn { failed = true }
        }
    }
}

#if DEBUG
#Preview("회원 탈퇴") {
    NavigationStack { DeleteAccountView(store: .shared) }.preferredColorScheme(.dark)
}
#endif
