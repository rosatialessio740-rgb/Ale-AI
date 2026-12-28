import SwiftUI

enum AleTheme {
    static let cream = Color(red: 0.96, green: 0.91, blue: 0.84)
    static let blue = Color(red: 0.18, green: 0.49, blue: 0.96)
    static let blueSoft = Color(red: 0.92, green: 0.95, blue: 1.0)
    static let ink = Color(red: 0.11, green: 0.13, blue: 0.16)
    static let muted = Color(red: 0.40, green: 0.44, blue: 0.50)
}

enum MascotState: String, CaseIterable, Identifiable {
    case idle, blinking, breathing, listening, thinking, talking
    case walking, running, typing, reading, browsing, celebrating
    case confused, sleeping, waitingPermission = "waiting_permission", error

    var id: String { rawValue }
}
