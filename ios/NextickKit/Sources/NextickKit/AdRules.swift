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
    public static func isAdAfter(index: Int, count: Int) -> Bool {
        index < count && slotNumber(afterIndex: index) != nil
    }

    public static func slotNumber(afterIndex: Int) -> Int? {
        guard afterIndex >= 2, (afterIndex - 2) % 10 == 0 else { return nil }
        return (afterIndex - 2) / 10
    }
}

/// A failed native ad slot is asked again after these waits, then left empty.
public enum AdRetry {
    public static func delaySeconds(afterFailures failures: Int) -> Int? {
        switch failures {
        case 1: return 10
        case 2: return 30
        default: return nil
        }
    }
}

public enum TrackingPrimerRule {
    public static func shouldShow(trackingUndetermined: Bool, alreadyShown: Bool, otherPrimerShowing: Bool) -> Bool {
        trackingUndetermined && !alreadyShown && !otherPrimerShowing
    }
}
