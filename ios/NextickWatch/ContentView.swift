import NextickKit
import SwiftUI

/// ⑩ Today list: tap to complete, long press for `내일 다시` (not on received reminders).
struct ContentView: View {
    @ObservedObject private var store = WatchSessionStore.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var snoozing: TodayUnit?

    var body: some View {
        NavigationStack {
            content.navigationTitle("오늘")
        }
        .task(id: store.hasToken) { await store.refresh() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await store.refresh() } }
        }
        .confirmationDialog(Text(snoozing?.title ?? ""), isPresented: Binding(
            get: { snoozing != nil }, set: { if !$0 { snoozing = nil } }
        ), titleVisibility: .visible, presenting: snoozing) { unit in
            Button("내일 다시") { snooze(unit) }
        }
    }

    @ViewBuilder private var content: some View {
        if !store.hasToken {
            Text("세션 없음")
        } else if let units = store.today {
            List {
                if units.isEmpty { Text("오늘 할 일이 없어요") }
                ForEach(units, id: \.self) { row($0) }
                if !store.lastResult.isEmpty {
                    Text(store.lastResult).font(.caption2).foregroundStyle(.secondary)
                }
            }
        } else if !store.lastResult.isEmpty {
            Text(store.lastResult)
        } else {
            ProgressView()
        }
    }

    private func row(_ unit: TodayUnit) -> some View {
        let done = unit.state == .done || unit.deliveryId.map(store.doneLocally.contains) == true
        let actionable = !done && unit.deliveryId != nil && (unit.state == .upcoming || unit.state == .missed)
        let skipped = unit.state == .skipped
        // 보낸 알림에는 미루기가 없다.
        let snoozable = actionable && unit.sender == nil
        return HStack(spacing: 6) {
            Image(systemName: done ? "checkmark.circle.fill" : "circle").opacity(skipped ? 0 : 1)
            Text(unit.title).lineLimit(2).strikethrough(done)
            Spacer(minLength: 4)
            if skipped { Text("건너뜀").font(.caption2) } else { Text(Self.time(unit.sendAt)).font(.caption2) }
        }
        .font(.footnote)
        .foregroundStyle(.white)
        .opacity(unit.state == .past || skipped ? 0.45 : 1)
        .contentShape(Rectangle())
        .onTapGesture { if actionable { complete(unit) } }
        .onLongPressGesture { if snoozable { snoozing = unit } }
        .accessibilityAddTraits(actionable ? .isButton : [])
        .accessibilityAction { if actionable { complete(unit) } }
        .accessibilityActions { if snoozable { Button("내일 다시") { snooze(unit) } } }
        .listRowBackground(Theme.cardGradient(for: unit.routineId).clipShape(RoundedRectangle(cornerRadius: 12)))
    }

    private func complete(_ unit: TodayUnit) {
        guard let id = unit.deliveryId else { return }
        Task { await store.complete(deliveryId: id) }
    }

    private func snooze(_ unit: TodayUnit) {
        guard let id = unit.deliveryId else { return }
        Task { await store.snooze(deliveryId: id) }
    }

    private static func time(_ date: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: date)
        return RoutineFormat.timeText(minutes: (c.hour ?? 0) * 60 + (c.minute ?? 0))
    }
}
