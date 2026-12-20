import NextickKit
import SwiftUI
import UIKit

/// 약관 · 개인정보, with 내 데이터 받기.
struct PrivacyView: View {
    let store: SessionStore

    @State private var exporting = false
    @State private var exportedFile: ExportedFile?
    @State private var failed = false

    private struct ExportedFile: Identifiable {
        let url: URL
        var id: URL { url }
    }

    var body: some View {
        List {
            Section {
                link("이용약관", "https://breadlab.ai/nextick/terms/")
                link("개인정보처리방침", "https://breadlab.ai/nextick/privacy/")
            }
            Section {
                Button {
                    Task { await export() }
                } label: {
                    HStack {
                        Text("내 데이터 받기")
                        if exporting { Spacer(); ProgressView() }
                    }
                }
                .disabled(exporting)
            }
        }
        .navigationTitle("약관 · 개인정보")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $exportedFile) { file in
            ActivityView(url: file.url).presentationDetents([.medium, .large])
        }
        .alert("데이터를 받지 못했어요. 잠시 후 다시 시도해 주세요.", isPresented: $failed) {
            Button("확인", role: .cancel) {}
        }
    }

    private func link(_ title: LocalizedStringKey, _ address: String) -> some View {
        Link(destination: URL(string: address)!) {
            HStack {
                Text(title)
                Spacer()
                Image(systemName: "arrow.up.right").font(.footnote).foregroundStyle(Theme.tertiaryText)
            }
        }
    }

    private func export() async {
        exporting = true
        defer { exporting = false }
        do {
            let data = try await store.call { try await $0.exportData() }
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("nextick-export.json")
            try data.write(to: url, options: .atomic)
            exportedFile = ExportedFile(url: url)
        } catch {
            if case APIError.signedOut = error { return }
            failed = true
        }
    }
}

/// Share sheet for the exported file. The temp file holds personal data, so it is deleted once the sheet closes.
private struct ActivityView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url) }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

#if DEBUG
#Preview("약관 · 개인정보") {
    NavigationStack { PrivacyView(store: .shared) }.preferredColorScheme(.dark)
}
#endif
