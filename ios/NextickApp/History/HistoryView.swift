import NextickKit
import SwiftUI

/// ⑨ 루틴 히스토리.
struct HistoryView: View {
    let session: SessionStore
    let routines: RoutineStore
    @State private var store: HistoryStore
    @State private var ads = NativeAdSlotStore(placement: .history)

    init(session: SessionStore, routines: RoutineStore, store: HistoryStore? = nil) {
        self.session = session
        self.routines = routines
        _store = State(initialValue: store ?? HistoryStore(session: session))
    }

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.background)
                .navigationTitle("히스토리")
                .navigationDestination(for: HistoryItem.self) { item in
                    HistoryDetailView(item: item, session: session, routines: routines) { await store.reload() }
                }
        }
        .onChange(of: routines.selectedTab, initial: true) { _, tab in
            if tab == .history { Task { await store.reload() } }
        }
    }

    @ViewBuilder private var content: some View {
        if let items = store.items {
            if items.isEmpty {
                Text("아직 끝낸 루틴이 없어요")
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.tertiaryText)
            } else {
                list
            }
        } else if store.loadFailed {
            LoadFailedView(isOffline: store.isOffline) { Task { await store.reload() } }
        } else {
            ProgressView()
        }
    }

    private var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    stat("끝낸 루틴", value: "\(store.items?.count ?? 0)")
                    stat("평균 달성률", value: store.averageRate.map { "\($0)%" } ?? "-")
                }
                let groups = store.groups
                let total = groups.reduce(0) { $0 + $1.items.count }
                ForEach(Array(groups.enumerated()), id: \.element.year) { groupIndex, group in
                    Text(verbatim: String(group.year))
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.tertiaryText)
                        .padding(.top, 8)
                    // Cards are counted across year groups.
                    let offset = groups[..<groupIndex].reduce(0) { $0 + $1.items.count }
                    ForEach(Array(group.items.enumerated()), id: \.element.id) { index, item in
                        NavigationLink(value: item) { HistoryCard(item: item) }
                            .buttonStyle(.plain)
                            .loadsAd(ads, afterIndex: offset + index, count: total)
                        if let slot = AdSlots.slotNumber(afterIndex: offset + index),
                           AdSlots.isAdAfter(index: offset + index, count: total),
                           let ad = ads.ad(slot: slot) {
                            NativeAdCard(ad: ad)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .refreshable {
            await store.reload()
            ads.reset()
        }
    }

    private func stat(_ label: LocalizedStringKey, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
            Text(verbatim: value).font(.system(size: 22, weight: .heavy))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
    }
}

private struct HistoryCard: View {
    let item: HistoryItem

    var body: some View {
        HStack(spacing: 12) {
            Text(verbatim: item.emoji)
                .font(.system(size: 22))
                .frame(width: 44, height: 44)
                .background(Theme.cardGradient(for: item.id), in: RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: item.name).font(.system(size: 15, weight: .bold)).lineLimit(1)
                Text("\(HistoryFormat.date(item.endedAt)) 종료 · \(item.progress.done)/\(item.progress.total) 완료")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.tertiaryText)
            }
            Spacer(minLength: 8)
            if item.rate == 100 {
                Text(verbatim: "🏆").font(.system(size: 18))
            } else {
                Text(verbatim: item.rate.map { "\($0)%" } ?? "-")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.warning)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
        .contentShape(Rectangle())
    }
}

enum HistoryFormat {
    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .autoupdatingCurrent
        f.dateFormat = "yyyy.MM.dd"
        return f
    }()

    static func date(_ date: Date) -> String { dayFormatter.string(from: date) }
}

#if DEBUG
enum HistorySample {
    static let items: [HistoryItem] = decode("""
    [
      {"id":"h1","name":"오사카 여행 준비","emoji":"✈️","kind":"date","status":"completed","endedAt":"2026-08-02T03:00:00Z","progress":{"done":8,"total":8},"rate":100},
      {"id":"h2","name":"토익 단어 30일","emoji":"📖","kind":"list","status":"completed","endedAt":"2026-06-30T03:00:00Z","progress":{"done":26,"total":30},"rate":87},
      {"id":"h3","name":"이사 D-30","emoji":"📦","kind":"date","status":"completed","endedAt":"2026-03-15T03:00:00Z","progress":{"done":9,"total":12},"rate":75},
      {"id":"h4","name":"상견례 준비","emoji":"💍","kind":"date","status":"completed","endedAt":"2025-11-20T03:00:00Z","progress":{"done":0,"total":0},"rate":null}
    ]
    """)

    /// ㉝ 오사카 여행 준비 in the server's shape.
    static let detail: RoutineDetail = decode("""
    {"id":"h1","name":"오사카 여행 준비","emoji":"✈️","kind":"date","status":"completed","dateLabel":"출국일","baseDate":"2026-08-02",
     "progress":{"done":3,"total":3},"notifyTime":"09:00","timeZone":"Asia/Seoul","buttonLabel":"완료",
     "units":[
      {"unitKey":"item:a","title":"오사카 여행 준비 · D-90","body":"","buttonLabel":"완료","offsetDays":90,"sendAt":"2026-05-04T00:00:00Z","state":"done","deliveryId":null,"completedAt":"2026-05-04T01:00:00Z"},
      {"unitKey":"item:b","title":"오사카 여행 준비 · D-45","body":"","buttonLabel":"완료","offsetDays":45,"sendAt":"2026-06-18T00:00:00Z","state":"done","deliveryId":null,"completedAt":"2026-06-18T02:00:00Z"},
      {"unitKey":"item:c","title":"오사카 여행 준비 · D-3","body":"","buttonLabel":"완료","offsetDays":3,"sendAt":"2026-07-30T00:00:00Z","state":"done","deliveryId":null,"completedAt":"2026-07-30T05:00:00Z"}],
     "items":[
      {"id":"a","position":1,"title":"항공권 예약","body":"","buttonLabel":null,"offsetDays":90},
      {"id":"b","position":2,"title":"여권 만료일 확인","body":"","buttonLabel":null,"offsetDays":45},
      {"id":"c","position":3,"title":"환전하기","body":"","buttonLabel":null,"offsetDays":3}]}
    """)

    private static func decode<T: Decodable>(_ json: String) -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(T.self, from: Data(json.utf8))
    }
}

@MainActor private func previewRoutines() -> RoutineStore {
    let store = RoutineStore(loadRoutines: { [] }, loadRecommended: { [] })
    store.selectedTab = .history
    return store
}

#Preview("히스토리") {
    HistoryView(session: .shared, routines: previewRoutines(), store: HistoryStore(loadItems: { HistorySample.items }))
        .preferredColorScheme(.dark)
}

#Preview("히스토리 · 비어 있음") {
    HistoryView(session: .shared, routines: previewRoutines(), store: HistoryStore(loadItems: { [] }))
        .preferredColorScheme(.dark)
}
#endif
