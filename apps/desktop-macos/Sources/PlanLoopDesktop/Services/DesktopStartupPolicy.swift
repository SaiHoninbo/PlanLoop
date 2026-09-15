import Foundation

enum DesktopStartupPolicy {
    static func shouldAutoStart(
        configuration: DesktopConfiguration,
        runtimeAvailable: Bool,
    ) -> Bool {
        // Transport credentials are an internal adapter concern.  Product
        // readiness is established by the Cloud-authoritative identity
        // lifecycle and managed runtime gate, never by a local token flag.
        !configuration.roots.isEmpty && runtimeAvailable
    }
}
