import SwiftUI

struct ContentView: View {
    @ObservedObject private var store = WatchSessionStore.shared

    var body: some View {
        List {
            Section("세션") {
                Text(store.hasToken ? "세션 있음" : "세션 없음")
            }
            Section("버튼 문구") {
                if store.labels.isEmpty {
                    Text("-")
                } else {
                    ForEach(store.labels, id: \.categoryId) { Text($0.label) }
                }
            }
            Section("마지막 결과") {
                Text(store.lastResult.isEmpty ? "-" : store.lastResult)
            }
        }
    }
}
