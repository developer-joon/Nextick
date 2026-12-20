import NextickKit
import SwiftUI

/// ㊸ 전체 카테고리.
struct CategoryListView: View {
    let categories: [NextickKit.Category]
    var onSelect: (NextickKit.Category) -> Void = { _ in }
    /// Pick mode (for creation screens): the tapped category is handed over and the screen closes.
    var onPick: ((NextickKit.Category) -> Void)?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(categories, id: \.id) { category in
                    Button {
                        if let onPick {
                            onPick(category)
                            dismiss()
                        } else {
                            onSelect(category)
                        }
                    } label: {
                        Text(verbatim: "\(category.emoji) \(category.name)")
                            .font(.system(size: 15, weight: .bold))
                            .foregroundStyle(.white)
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(16)
        }
        .background(Theme.background)
        .navigationTitle("전체 카테고리")
        .navigationBarTitleDisplayMode(.inline)
    }
}

#if DEBUG
#Preview("전체 카테고리") {
    NavigationStack { CategoryListView(categories: SampleData.categories) { _ in } }
        .preferredColorScheme(.dark)
}
#endif
