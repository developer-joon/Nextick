import Foundation

/// Notification sounds bundled with the iPhone app. Raw values match the server's `SOUND_IDS`;
/// a routine without one uses the system default sound.
public enum RoutineSound: String, CaseIterable, Sendable {
    case drop, bell, marimba, chirp, knock, harp, pulse, rise

    /// File in the app bundle, also the name the server puts in the push.
    public var fileName: String { rawValue + ".caf" }
}
