import Foundation

public enum AdPlacement: Sendable { case hub, history }

public enum AdUnits {
    public static func unitID(_ placement: AdPlacement, production: Bool) -> String {
        guard production else { return "ca-app-pub-3940256099942544/3986624511" }
        switch placement {
        case .hub: return "ca-app-pub-2281035356217685/1742335698"
        case .history: return "ca-app-pub-2281035356217685/8498694585"
        }
    }
}

public enum AdSlots {
    private static let slots: [Int: Int] = [2: 0, 12: 1, 22: 2]

    public static func isAdAfter(index: Int, count: Int) -> Bool {
        index < count && slotNumber(afterIndex: index) != nil
    }

    public static func slotNumber(afterIndex: Int) -> Int? {
        slots[afterIndex]
    }
}

public enum TrackingPrimerRule {
    public static func shouldShow(trackingUndetermined: Bool, alreadyShown: Bool, otherPrimerShowing: Bool) -> Bool {
        trackingUndetermined && !alreadyShown && !otherPrimerShowing
    }
}
