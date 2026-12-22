import SwiftUI

/// ㊻ 광고 추적 안내, shown after the first routine start and before the system tracking prompt.
struct TrackingPrimerView: View {
    let proceed: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            Text(verbatim: "🎯").font(.system(size: 72))
            Text("Nextick은 광고로\n무료로 운영돼요")
                .font(.system(size: 26, weight: .heavy))
                .padding(.top, 20)
                .padding(.bottom, 12)
            Text("다음 화면에서 허용하면 관심사에 맞는 광고가 나와요. 거절해도 모든 기능을 그대로 쓸 수 있어요.")
                .font(.system(size: 16))
                .foregroundStyle(Theme.secondaryText)
                .lineSpacing(4)
                .padding(.horizontal, 24)
            Spacer()
            Spacer()
            Button(action: proceed) {
                Text("계속")
                    .font(.system(size: 17, weight: .bold))
                    .frame(maxWidth: .infinity, minHeight: 56)
                    .foregroundStyle(.white)
                    .background(Theme.accent, in: RoundedRectangle(cornerRadius: 16))
            }
        }
        .multilineTextAlignment(.center)
        .foregroundStyle(.white)
        .padding(.horizontal, 24)
        .padding(.bottom, 16)
        .background(Theme.background)
    }
}

#if DEBUG
#Preview("광고 추적 안내") {
    TrackingPrimerView(proceed: {}).preferredColorScheme(.dark)
}
#endif
