import NextickKit
import SwiftUI

struct MyInfoView: View {
    let store: SessionStore
    @State private var confirmingDelete = false
    @State private var deleteFailed = false

    var body: some View {
        NavigationStack {
            List {
                NavigationLink {
                    NicknameView(store: store)
                } label: {
                    LabeledContent("닉네임", value: store.me?.nickname ?? "-")
                }
                LabeledContent("로그인 방식", value: providerName)
                Button("로그아웃") { Task { await store.logout() } }
                Button("회원 탈퇴", role: .destructive) { confirmingDelete = true }
            }
            .navigationTitle("내 정보")
            .task { await store.refreshMe() }
            .alert("정말 탈퇴할까요?", isPresented: $confirmingDelete) {
                Button("탈퇴하기", role: .destructive) {
                    Task {
                        do { try await store.deleteAccount() } catch {
                            // A signed-out error already returned the app to the login screen.
                            if store.isSignedIn { deleteFailed = true }
                        }
                    }
                }
                Button("취소", role: .cancel) {}
            } message: {
                Text("내 루틴과 완료 기록이 모두 삭제되고 되돌릴 수 없어요. 백업에 남은 정보도 30일 뒤 삭제돼요.")
            }
            .alert("탈퇴하지 못했어요. 잠시 후 다시 시도해 주세요.", isPresented: $deleteFailed) {
                Button("확인", role: .cancel) {}
            }
        }
    }

    private var providerName: String {
        switch store.me?.provider {
        case .apple: String(localized: "Apple")
        case .kakao: String(localized: "카카오")
        case .google: String(localized: "Google")
        case nil: "-"
        }
    }
}

private struct NicknameView: View {
    let store: SessionStore
    @Environment(\.dismiss) private var dismiss
    @State private var nickname = ""
    @State private var error: String?
    @State private var saving = false

    var body: some View {
        Form {
            Section {
                TextField("닉네임", text: $nickname)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
            } footer: {
                if let error {
                    Text(error).foregroundStyle(.red)
                } else {
                    Text("2~12자, 한글·영문·숫자")
                }
            }
            Button("저장") { Task { await save() } }
                .disabled(saving || nickname.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .navigationTitle("닉네임")
        .onAppear { nickname = store.me?.nickname ?? "" }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            try await store.updateNickname(nickname)
            dismiss()
        } catch APIError.http(status: 409, code: "nickname_taken", field: _) {
            error = String(localized: "이미 쓰는 닉네임이에요")
        } catch APIError.http(status: 400, code: "nickname_invalid", field: _) {
            error = String(localized: "2~12자 한글, 영문, 숫자만 쓸 수 있어요")
        } catch APIError.signedOut {
            // Local state was cleared; the root view shows the login screen.
        } catch {
            self.error = String(localized: "저장하지 못했어요. 잠시 후 다시 시도해 주세요.")
        }
    }
}
