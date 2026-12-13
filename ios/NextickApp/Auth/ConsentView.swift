import SwiftUI

struct ConsentView: View {
    let onAgree: () -> Void
    let onCancel: () -> Void

    @State private var termsAccepted = false
    @State private var ageConfirmed = false

    private let termsURL = URL(string: "https://breadlab.ai/nextick/terms/")!
    private let privacyURL = URL(string: "https://breadlab.ai/nextick/privacy/")!

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("시작하기 전에 확인해 주세요").font(.title2.bold())
            HStack {
                Toggle("[필수] 이용약관에 동의합니다", isOn: $termsAccepted)
                Link("보기", destination: termsURL)
            }
            Toggle("[필수] 만 16세 이상입니다", isOn: $ageConfirmed)
            Link("개인정보처리방침 보기", destination: privacyURL)
            Spacer()
            Button(action: onAgree) {
                Text("동의하고 시작하기").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(!(termsAccepted && ageConfirmed))
            Button("취소", action: onCancel)
                .frame(maxWidth: .infinity)
        }
        .padding(24)
        .presentationDetents([.medium])
    }
}
