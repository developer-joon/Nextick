import SwiftUI

/// ㉓ 알림 권한 안내, shown before the system permission alert.
struct NotificationPrimerView: View {
    let enable: () -> Void
    let later: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            Text(verbatim: "🔔").font(.system(size: 72))
            Text("알림을 켜야\n제때 알려드릴 수 있어요")
                .font(.system(size: 26, weight: .heavy))
                .padding(.top, 20)
                .padding(.bottom, 12)
            Text("출국 며칠 전 할 일, 납입일, 오늘의 단어를 놓치지 않게 알려드려요.")
                .font(.system(size: 16))
                .foregroundStyle(Theme.secondaryText)
                .lineSpacing(4)
                .padding(.horizontal, 24)
            Spacer()
            Spacer()
            Button(action: enable) {
                Text("알림 켜기")
                    .font(.system(size: 17, weight: .bold))
                    .frame(maxWidth: .infinity, minHeight: 56)
                    .foregroundStyle(.white)
                    .background(Theme.accent, in: RoundedRectangle(cornerRadius: 16))
            }
            Button(action: later) {
                Text("나중에 할게요")
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.tertiaryText)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .padding(.top, 6)
        }
        .multilineTextAlignment(.center)
        .foregroundStyle(.white)
        .padding(.horizontal, 24)
        .padding(.bottom, 16)
        .background(Theme.background)
    }
}

#if DEBUG
#Preview("알림 권한 안내") {
    NotificationPrimerView(enable: {}, later: {}).preferredColorScheme(.dark)
}
#endif
