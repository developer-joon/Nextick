import AVFoundation
import NextickKit
import SwiftUI

/// Picks the piece of an audio file to use as a notification sound and saves it on this iPhone.
struct SoundImportView: View {
    /// A readable copy of the chosen file.
    struct Source: Identifiable {
        let id = UUID()
        let url: URL
        let name: String
        let seconds: Double

        /// `nil` when iOS cannot read the file, which includes copy-protected music.
        init?(picked: URL) {
            let access = picked.startAccessingSecurityScopedResource()
            defer { if access { picked.stopAccessingSecurityScopedResource() } }
            let copy = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString).appendingPathExtension(picked.pathExtension)
            guard (try? FileManager.default.copyItem(at: picked, to: copy)) != nil else { return nil }
            guard let length = try? SoundImport.seconds(of: copy), length > 0 else {
                try? FileManager.default.removeItem(at: copy)
                return nil
            }
            url = copy
            name = picked.deletingPathExtension().lastPathComponent
            seconds = length
        }
    }

    let source: Source
    let onSaved: (CustomSounds.Item) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var start = 0.0
    @State private var length: Double
    @State private var player: AVAudioPlayer?
    @State private var failed = false

    init(source: Source, onSaved: @escaping (CustomSounds.Item) -> Void) {
        self.source = source
        self.onSaved = onSaved
        _name = State(initialValue: String(source.name.prefix(30)))
        _length = State(initialValue: min(5, source.seconds))
    }

    private var maxLength: Double { min(SoundImport.maxSeconds, source.seconds) }
    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Section("이름") { TextField("이름", text: $name) }
                Section {
                    if maxLength > 1 {
                        LabeledContent("길이") { Text("\(length, specifier: "%.1f")초") }
                        Slider(value: $length, in: 1...maxLength) { Text("길이") }
                    }
                    if source.seconds - length > 0.1 {
                        LabeledContent("시작") { Text("\(start, specifier: "%.1f")초") }
                        Slider(value: $start, in: 0...(source.seconds - length)) { Text("시작") }
                    }
                    Button("미리 듣기", systemImage: "play.fill", action: preview)
                } header: {
                    Text("쓸 구간")
                } footer: {
                    Text("알림 소리는 30초보다 짧아야 해요. 파일은 이 iPhone에만 저장돼요.")
                }
                if failed { Section { Text("이 파일은 소리로 바꿀 수 없어요.").foregroundStyle(.red) } }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle("내 소리 만들기")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("저장", action: save).disabled(trimmedName.isEmpty)
                }
            }
            .onChange(of: length) { start = min(start, max(0, source.seconds - length)) }
            .onDisappear {
                player?.stop()
                try? FileManager.default.removeItem(at: source.url)
            }
        }
        .preferredColorScheme(.dark)
    }

    private func convert() -> URL? {
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).caf")
        do {
            try SoundImport.convert(source.url, start: start, length: length, to: out)
            failed = false
            return out
        } catch {
            failed = true
            return nil
        }
    }

    private func preview() {
        guard let file = convert() else { return }
        defer { try? FileManager.default.removeItem(at: file) }
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
        player = try? AVAudioPlayer(data: Data(contentsOf: file))
        player?.play()
    }

    private func save() {
        guard let file = convert() else { return }
        do {
            onSaved(try CustomSounds.add(file, name: trimmedName))
            dismiss()
        } catch {
            failed = true
        }
    }
}
