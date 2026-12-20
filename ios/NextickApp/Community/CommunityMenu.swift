import NextickKit
import SwiftUI

/// How a community write failed, in the ways the screens tell the user.
enum CommunityFailure: Equatable {
    case bannedWord, suspended, hidden, other

    init(_ error: Error) {
        if case APIError.http(let status, let code, _) = error {
            if status == 422, code == "banned_word" { self = .bannedWord; return }
            if status == 403, code == "suspended" { self = .suspended; return }
            if status == 409, code == "hidden" { self = .hidden; return }
        }
        self = .other
    }

    var message: String {
        switch self {
        case .bannedWord: "부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요."
        case .suspended: "운영 정책으로 이용이 제한된 계정이에요."
        case .hidden: "운영 정책에 따라 숨겨진 루틴이에요"
        case .other: "잠시 후 다시 시도해 주세요."
        }
    }
}

/// True when the target is already gone or filtered (404), so there is nothing left to hide or delete.
func isGone(_ error: Error) -> Bool {
    if case APIError.http(let status, _, _) = error { return status == 404 }
    return false
}

extension View {
    /// ⑫ block confirmation. `name` is nil for a withdrawn user.
    func blockConfirmation(name: String?, isPresented: Binding<Bool>, onConfirm: @escaping () -> Void) -> some View {
        alert("\(name ?? "이 사용자")님을 차단할까요?", isPresented: isPresented) {
            Button("차단", role: .destructive, action: onConfirm)
            Button("취소", role: .cancel) {}
        } message: {
            Text("차단한 사용자의 루틴과 댓글은 보이지 않아요.")
        }
    }

    /// Alert for a failed write (suspended / generic).
    func failureAlert(_ failure: Binding<CommunityFailure?>) -> some View {
        alert(failure.wrappedValue?.message ?? "", isPresented: Binding(
            get: { failure.wrappedValue != nil }, set: { if !$0 { failure.wrappedValue = nil } })) {
            Button("확인", role: .cancel) {}
        }
    }
}

/// ⑦ top-right ••• menu: report the routine or block its author.
struct TemplateMenu: View {
    var onReport: () -> Void
    var onBlock: () -> Void

    var body: some View {
        Menu {
            Button("🚩 루틴 신고", action: onReport)
            Button("🚫 이 사용자 차단", role: .destructive, action: onBlock)
        } label: {
            Image(systemName: "ellipsis").foregroundStyle(Theme.secondaryText)
        }
        .accessibilityLabel("더보기")
    }
}

/// Where the ⑦ ••• menu is shown: not on official routines, not on my own, not when the author withdrew.
func canReportTemplate(_ detail: TemplateDetail, myID: String?) -> Bool {
    guard !detail.isOfficial, let author = detail.authorId, let myID else { return false }
    return author != myID
}
