import SwiftUI

struct RootView: View {
    let store: SessionStore

    var body: some View {
        if store.isSignedIn {
            TabView {
                MyInfoView(store: store)
                    .tabItem { Label("내 정보", systemImage: "person.crop.circle") }
                #if DEBUG
                DevSettingsView(store: store)
                    .tabItem { Label("검증", systemImage: "wrench.and.screwdriver") }
                #endif
            }
        } else {
            LoginView()
        }
    }
}
