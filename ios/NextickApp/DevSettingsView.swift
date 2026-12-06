import SwiftUI

struct DevSettingsView: View {
    @Bindable var store: SessionStore
    @State private var buttonLabel = "외웠어요"

    var body: some View {
        NavigationStack {
            Form {
                Section("서버 주소") {
                    TextField("서버 주소", text: $store.serverURL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                }
                Section("세션") {
                    Button("개발 세션 만들기") { Task { await store.createSession() } }
                    Group {
                        if store.accessToken == nil { Text("세션 없음") } else { Text("세션 있음") }
                    }
                    .foregroundStyle(.secondary)
                }
                Section("알림") {
                    Button("알림 허용") { Task { await store.requestNotifications() } }
                }
                Section("테스트 루틴") {
                    TextField("버튼 문구", text: $buttonLabel)
                    Button("테스트 루틴 만들기") { Task { await store.createTestRoutine(buttonLabel: buttonLabel) } }
                }
                Section("결과") {
                    LabeledContent("마지막 결과", value: store.lastResult.isEmpty ? "-" : store.lastResult)
                    if !store.lastError.isEmpty {
                        LabeledContent("오류", value: store.lastError).foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("Nextick 검증")
        }
    }
}
