import Foundation

enum DesktopStartupPolicy {
    static func shouldAutoStart(
        configuration: DesktopConfiguration,
        tokenConfigured: Bool,
        runtimeAvailable: Bool,
    ) -> Bool {
        !configuration.roots.isEmpty && tokenConfigured && runtimeAvailable
    }
}
