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
}

/// 알림 소리 고르기. Tapping a row selects it and plays it once.
struct SoundPickerView: View {
    @Binding var sound: String?
    /// The server must know which imported sounds this iPhone has.
    var onImportsChanged: () -> Void = {}
    @State private var player: AVAudioPlayer?
    @State private var mine = CustomSounds.all
    @State private var choosesFile = false
    @State private var source: SoundImportView.Source?
    @State private var showsUnreadable = false

    /// Unknown ids play the system default sound, so they read as the default.
    static func title(for id: String?) -> Text {
        if let item = CustomSounds.all.first(where: { $0.id == id }) { return Text(verbatim: item.name) }
        return Text(id.flatMap(RoutineSound.init(rawValue:))?.title ?? "기본음")
    }

    private var isStandard: Bool {
        sound.flatMap(RoutineSound.init(rawValue:)) == nil && !mine.contains { $0.id == sound }
    }

    var body: some View {
        Form {
            Section {
                row(Text("기본음"), isSelected: isStandard) {
                    sound = nil
                    player?.stop()
                }
                ForEach(RoutineSound.allCases, id: \.self) { item in
                    row(Text(item.title), isSelected: sound == item.rawValue) {
                        sound = item.rawValue
                        play(Bundle.main.url(forResource: item.rawValue, withExtension: "caf"))
                    }
                }
            } footer: {
                Text("고르면 바로 들려드려요. 무음 모드에서는 소리가 나지 않아요.")
            }
            Section {
                ForEach(mine) { item in
                    row(Text(verbatim: item.name), isSelected: sound == item.id) {
                        sound = item.id
                        play(CustomSounds.file(for: item.id))
                    }
                }
                .onDelete { offsets in
                    player?.stop()
                    for item in offsets.map({ mine[$0] }) { CustomSounds.remove(item) }
                    mine = CustomSounds.all
                    onImportsChanged()
                }
                Button("파일에서 가져오기", systemImage: "square.and.arrow.down") { choosesFile = true }
                    .disabled(mine.count >= CustomSounds.maxCount)
            } header: {
                Text("내 소리")
            } footer: {
                Text("이 iPhone에만 저장돼요. 다른 기기에서는 기본음이 나고, 지우면 그 소리를 쓰던 루틴은 기본음으로 돌아가요.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .navigationTitle("알림 소리")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear { player?.stop() }
        .fileImporter(isPresented: $choosesFile, allowedContentTypes: [.audio]) { result in
            guard case .success(let url) = result else { return }
            player?.stop()
            source = SoundImportView.Source(picked: url)
            showsUnreadable = source == nil
        }
        .sheet(item: $source) { source in
            SoundImportView(source: source) { item in
                mine = CustomSounds.all
                sound = item.id
                onImportsChanged()
            }
        }
        .alert("이 파일은 쓸 수 없어요", isPresented: $showsUnreadable) {
            Button("확인", role: .cancel) {}
        } message: {
            Text("복사 방지가 걸린 음악이거나 읽을 수 없는 오디오 파일이에요.")
        }
    }

    private func row(_ title: Text, isSelected: Bool, select: @escaping () -> Void) -> some View {
        Button(action: select) {
            HStack {
                title.foregroundStyle(.white)
                Spacer()
                if isSelected { Image(systemName: "checkmark").foregroundStyle(Theme.link) }
            }
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func play(_ url: URL?) {
        guard let url else { return }
        // Ambient follows the silent switch like the notification itself and does not stop other audio.
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
        player = try? AVAudioPlayer(contentsOf: url)
        player?.play()
    }
}
