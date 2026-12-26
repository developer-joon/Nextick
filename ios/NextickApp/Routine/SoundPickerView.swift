import AVFoundation
import NextickKit
import SwiftUI

extension RoutineSound {
    var title: LocalizedStringKey {
        switch self {
        case .drop: "물방울"
        case .bell: "종"
        case .marimba: "마림바"
        case .chirp: "새소리"
        case .knock: "노크"
        case .harp: "하프"
        case .pulse: "두근두근"
        case .rise: "해돋이"
        }
    }

    /// Unknown ids play the system default sound, so they read as the default.
    static func title(for id: String?) -> LocalizedStringKey {
        id.flatMap(RoutineSound.init(rawValue:))?.title ?? "기본음"
    }
}

/// 알림 소리 고르기. Tapping a row selects it and plays it once.
struct SoundPickerView: View {
    @Binding var sound: String?
    @State private var player: AVAudioPlayer?

    var body: some View {
        Form {
            Section {
                row("기본음", isSelected: sound.flatMap(RoutineSound.init(rawValue:)) == nil) {
                    sound = nil
                    player?.stop()
                }
                ForEach(RoutineSound.allCases, id: \.self) { item in
                    row(item.title, isSelected: sound == item.rawValue) {
                        sound = item.rawValue
                        play(item)
                    }
                }
            } footer: {
                Text("고르면 바로 들려드려요. 무음 모드에서는 소리가 나지 않아요.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .navigationTitle("알림 소리")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear { player?.stop() }
    }

    private func row(_ title: LocalizedStringKey, isSelected: Bool, select: @escaping () -> Void) -> some View {
        Button(action: select) {
            HStack {
                Text(title).foregroundStyle(.white)
                Spacer()
                if isSelected { Image(systemName: "checkmark").foregroundStyle(Theme.link) }
            }
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func play(_ item: RoutineSound) {
        guard let url = Bundle.main.url(forResource: item.rawValue, withExtension: "caf") else { return }
        // Ambient follows the silent switch like the notification itself and does not stop other audio.
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
        player = try? AVAudioPlayer(contentsOf: url)
        player?.play()
    }
}
