import NextickKit
import SwiftUI

/// Screens the hub stack can push: ⑦ a routine, ⑬ an author.
enum HubRoute: Hashable {
    case template(String)
    case profile(String)
}

/// ⑥ 루틴 허브.
struct HubView: View {
    let session: SessionStore
    let routines: RoutineStore
    @State private var hub: HubStore
    @State private var path: [HubRoute] = []
    @State private var showsCategories = false
    @State private var showsCreate = false
    @State private var showsGuide = false
    @State private var ads = NativeAdSlotStore(placement: .hub)

    init(session: SessionStore, routines: RoutineStore, hub: HubStore? = nil) {
        self.session = session
        self.routines = routines
        _hub = State(initialValue: hub ?? HubStore(session: session))
    }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(spacing: 12) {
                    searchField
                    controls
                    list
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.background)
            .navigationTitle("루틴 허브")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("루틴 만드는 법") { showsGuide = true }
                        .foregroundStyle(Theme.link)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("✎ 만들기") { showsCreate = true }
                        .foregroundStyle(Theme.link)
                }
            }
            .navigationDestination(for: HubRoute.self) { route in
                switch route {
                case .template(let id):
                    TemplateDetailView(templateID: id, session: session, routines: routines,
                                       onStarted: { path = [] },
                                       onLikesChanged: { hub.setLikes(templateID: $0, likes: $1) },
                                       onHidden: { path = []; Task { await hub.reload() } },
                                       onHubStale: { Task { await hub.reload() } },
                                       onOpenProfile: { if !$0.isEmpty { path.append(.profile($0)) } })
                case .profile(let id):
                    ProfileView(userID: id, session: session,
                                onOpenTemplate: { path.append(.template($0)) },
                                onHidden: { path = []; Task { await hub.reload() } })
                }
            }
            .navigationDestination(isPresented: $showsGuide) {
                AuthoringGuideView(session: session, onOpenTemplate: { id in
                    showsGuide = false
                    path.append(.template(id))
                })
            }
            .navigationDestination(isPresented: $showsCategories) {
                CategoryListView(categories: hub.categories) { category in
                    hub.categoryID = category.id
                    showsCategories = false
                }
            }
        }
        .fullScreenCover(isPresented: $showsCreate) {
            CreateFlowView(session: session, routines: routines)
        }
        .task { await hub.start() }
        .task(id: hub.query) { await hub.search() }
        .onChange(of: hub.sort) { Task { await hub.reload() } }
        .onChange(of: hub.categoryID) { Task { await hub.reload() } }
        // A reload (search, sort, category, refresh) replaces the list: drop its ads. Paging only appends.
        .onChange(of: hub.templates.map(\.id)) { old, new in
            if !new.starts(with: old) { ads.reset() }
        }
        .onChange(of: routines.openTemplateID, initial: true) { _, id in
            guard let id else { return }
            path = [.template(id)]
            routines.openTemplateID = nil
        }
        .onChange(of: routines.openProfileID, initial: true) { _, id in
            guard let id else { return }
            path = [.profile(id)]
            routines.openProfileID = nil
        }
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Theme.tertiaryText)
            TextField("여행, 적금, 이사, 영어…", text: $hub.query)
                .submitLabel(.search)
                .autocorrectionDisabled()
        }
        .padding(12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
    }

    private var controls: some View {
        VStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    Chip(title: "인기", isOn: hub.sort == .popular) { hub.sort = .popular }
                    Chip(title: "최신", isOn: hub.sort == .latest) { hub.sort = .latest }
                    Chip(title: "전체", isOn: hub.categoryID == nil) { hub.categoryID = nil }
                    ForEach(hub.chipCategories, id: \.id) { category in
                        Chip(title: "\(category.emoji) \(category.name)", isOn: hub.categoryID == category.id) {
                            hub.categoryID = category.id
                        }
                    }
                }
            }
            HStack {
                if let selected = hub.categories.first(where: { $0.id == hub.categoryID }),
                   !hub.chipCategories.contains(selected) {
                    Chip(title: "\(selected.emoji) \(selected.name)", isOn: true) { hub.categoryID = nil }
                }
                Spacer()
                Button("전체 카테고리 ›") { showsCategories = true }
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.link)
            }
        }
    }

    @ViewBuilder private var list: some View {
        if hub.loadFailed, hub.templates.isEmpty {
            LoadFailedView(isOffline: false) { Task { await hub.reload() } }
                .padding(.top, 40)
        } else if hub.templates.isEmpty, !hub.isLoading {
            Text("맞는 루틴이 없어요")
                .foregroundStyle(Theme.secondaryText)
                .padding(.top, 40)
        } else {
            ForEach(Array(hub.templates.enumerated()), id: \.element.id) { index, template in
                Button { path.append(.template(template.id)) } label: { HubCard(template: template, likes: hub.likes(for: template)) }
                    .buttonStyle(.plain)
                    .task { await hub.loadMoreIfNeeded(current: template) }
                    .loadsAd(ads, afterIndex: index, count: hub.templates.count)
                if let slot = AdSlots.slotNumber(afterIndex: index),
                   AdSlots.isAdAfter(index: index, count: hub.templates.count),
                   let ad = ads.ad(slot: slot) {
                    NativeAdCard(ad: ad)
                }
            }
            if hub.isLoading { ProgressView().padding() }
        }
    }
}

struct Chip: View {
    let title: String
    let isOn: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: title)
                .font(.system(size: 14, weight: .semibold))
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .foregroundStyle(isOn ? .white : Theme.secondaryText)
                .background(isOn ? Theme.accent : Theme.surface, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

struct HubCard: View {
    let template: TemplateSummary
    let likes: Int

    var body: some View {
        HStack(spacing: 14) {
            Text(verbatim: template.emoji)
                .font(.system(size: 28))
                .frame(width: 56, height: 56)
                .background(Theme.cardGradient(for: template.id), in: RoundedRectangle(cornerRadius: 16))
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: template.name).font(.system(size: 16, weight: .bold)).lineLimit(1)
                Text(verbatim: HubFormat.meta(summary: template.summary, downloads: template.downloads, likes: likes))
                    .font(.system(size: 13)).foregroundStyle(Theme.tertiaryText).lineLimit(1)
                Text(verbatim: HubFormat.author(isOfficial: template.isOfficial, nickname: template.authorNickname)).font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
                DataBadges(hasData: template.hasData ?? false, conditional: template.conditional ?? false,
                           sourceName: template.sourceName)
            }
            Spacer(minLength: 0)
        }
        .foregroundStyle(.white)
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
    }
}

enum HubFormat {
    static func meta(summary: String, downloads: Int, likes: Int) -> String {
        var text = "\(summary) · ⬇ \(RoutineFormat.compactCount(downloads))"
        if likes > 0 { text += " · ♥ \(RoutineFormat.compactCount(likes))" }
        return text
    }

    static func author(isOfficial: Bool, nickname: String?) -> String {
        isOfficial ? "by Nextick 공식" : "by \(nickname ?? "")"
    }
}

#if DEBUG
#Preview("허브") {
    let hub = HubStore(
        loadPage: { _, _, _, _ in SampleData.templatePage },
        loadCategories: { SampleData.categories })
    return HubView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), hub: hub)
        .preferredColorScheme(.dark)
}
#endif
