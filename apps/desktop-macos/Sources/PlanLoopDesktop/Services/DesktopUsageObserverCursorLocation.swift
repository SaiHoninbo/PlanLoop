import Foundation

enum DesktopUsageObserverCursorLocation {
    static func production(
        applicationSupportDirectory: URL? = nil,
        fileManager: FileManager = .default,
    ) -> URL {
        let supportDirectory = applicationSupportDirectory
            ?? fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
                .appendingPathComponent("Library/Application Support", isDirectory: true)

        return supportDirectory
            .appendingPathComponent("PlanLoop", isDirectory: true)
            .appendingPathComponent("CodexUsage", isDirectory: true)
            .appendingPathComponent("observer-cursor.json", isDirectory: false)
    }
}
