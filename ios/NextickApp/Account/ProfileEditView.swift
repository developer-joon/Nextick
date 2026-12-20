import NextickKit
import SwiftUI

/// ㉟ 프로필 수정. Sent as a sheet from ㉞.
struct ProfileEditView: View {
    let store: SessionStore
    /// Preview seam; defaults to the signed-in user.
    var initial: Me?

    private enum Field { case nickname, bio }
    private static let bioLimit = 60

    @Environment(\.dismiss) private var dismiss
    @State private var nickname = ""
    @State private var bio = ""
    @State private var color = 0
    @State private var original: Me?
    @State private var error: (field: Field, message: String)?
    @State private var saving = false
    @State private var saveFailed = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 10) {
                        Avatar(nickname: nickname.isEmpty ? "?" : nickname, color: color, size: 64)
                        Text("색상 변경").font(.system(size: 12)).foregroundStyle(Theme.link)
                        HStack(spacing: 10) {
                            ForEach(0..<8, id: \.self) { index in
                                Button { color = index } label: {
                                    Circle().fill(Avatar.fill(index)).frame(width: 28, height: 28)
                                        .overlay(Circle().stroke(.white, lineWidth: color == index ? 2.5 : 0))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("색상 \(index + 1)")
                                .accessibilityAddTraits(color == index ? .isSelected : [])
                            }
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                }
                Section {
                    TextField("닉네임", text: $nickname)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                } header: {
                    Text("닉네임")
                } footer: {
                    if let error, error.field == .nickname {
                        Text(verbatim: error.message).foregroundStyle(Theme.destructive)
                    } else {
                        Text("2~12자, 한글·영문·숫자")
                    }
                }
                Section {
                    TextField("소개", text: $bio, axis: .vertical).lineLimit(1...3)
                        .onChange(of: bio) { _, new in if new.count > Self.bioLimit { bio = String(new.prefix(Self.bioLimit)) } }
                } header: {
                    Text("소개")
                } footer: {
                    if let error, error.field == .bio {
                        Text(verbatim: error.message).foregroundStyle(Theme.destructive)
                    } else {
                        Text(verbatim: "\(bio.count)/\(Self.bioLimit)")
                    }
                }
                Section("연결된 계정") {
                    LabeledContent(providerName, value: String(localized: "연결됨"))
                }
            }
            .navigationTitle("프로필 수정")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("저장") { Task { await save() } }
                        .disabled(saving || nickname.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .alert("저장하지 못했어요. 잠시 후 다시 시도해 주세요.", isPresented: $saveFailed) {
                Button("확인", role: .cancel) {}
            }
            .onAppear {
                let me = initial ?? store.me
                original = me
                nickname = me?.nickname ?? ""
                bio = me?.bio ?? ""
                color = me?.color ?? 0
            }
        }
        .interactiveDismissDisabled(saving)
    }

    private var providerName: String {
        switch (initial ?? store.me)?.provider {
        case .apple: String(localized: "Apple")
        case .kakao: String(localized: "카카오")
        case .google: String(localized: "Google")
        case nil: "-"
        }
    }

    /// Only changed fields are sent, so an unchanged nickname cannot collide with itself.
    private func save() async {
        let trimmed = nickname.trimmingCharacters(in: .whitespaces)
        let newNickname = trimmed != original?.nickname ? trimmed : nil
        let newBio = bio != (original?.bio ?? "") ? bio : nil
        let newColor = color != (original?.color ?? 0) ? color : nil
        guard newNickname != nil || newBio != nil || newColor != nil else { dismiss(); return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            try await store.updateProfile(nickname: newNickname, bio: newBio, color: newColor)
            dismiss()
        } catch APIError.http(status: 409, code: "nickname_taken", field: _) {
            error = (.nickname, String(localized: "이미 쓰는 닉네임이에요"))
        } catch APIError.http(status: 422, code: "banned_word", field: let field) {
            error = (field == "bio" ? .bio : .nickname, CommunityFailure.bannedWord.message)
        } catch APIError.http(status: 400, code: "nickname_invalid", field: _) {
            error = (.nickname, String(localized: "2~12자 한글, 영문, 숫자만 쓸 수 있어요"))
        } catch APIError.signedOut {
            // Local state was cleared; the root view shows the login screen.
        } catch {
            saveFailed = true
        }
    }
}

#if DEBUG
#Preview("프로필 수정") {
    ProfileEditView(store: .shared, initial: SampleData.me).preferredColorScheme(.dark)
}
#endif
