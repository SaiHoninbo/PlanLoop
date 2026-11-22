import Darwin
import Foundation

/// An optional local-only profile used to inspect the packaged UI without
/// writing the user's normal Desktop configuration, cursor, or preferences.
/// It is available only with the existing No-Poll validation launch mode.
struct DesktopUIValidationProfile: Equatable {
    static let environmentKey = "PLANLOOP_UI_VALIDATION_DIRECTORY"
    static let validationOnlyMarker = "planloop-ui-validation-only"
    static let allowComposerActionsArgument = "--allow-isolated-composer-actions"
    let directory: URL

    static func allowsComposerActions(
        profile: Self?,
        isValidationOnlyBundle: Bool,
        mode: DesktopRuntimeLaunchMode,
        arguments: [String]
    ) -> Bool {
        profile != nil && isValidationOnlyBundle
            && mode == .m2cIdentityValidationNoWriter
            && arguments.contains(allowComposerActionsArgument)
    }

    /// A temporary or explicitly marked acceptance bundle must never fall
    /// back to the user's normal Desktop state when a UI tool relaunches it
    /// without its original arguments or environment. This check is performed
    /// before SwiftUI constructs any stores or starts any services.
    static func validateLaunch(
        bundleURL: URL,
        isValidationOnlyBundle: Bool,
        environment: [String: String],
        mode: DesktopRuntimeLaunchMode,
        temporaryDirectory: URL = FileManager.default.temporaryDirectory,
    ) throws -> Self? {
        let profile = try resolve(environment: environment, mode: mode)
        let bundle = bundleURL.standardizedFileURL
        let bundlePaths = [bundle.path, bundle.resolvingSymlinksInPath().path]
        // Foundation can canonicalize /private/tmp to /tmp even when a
        // not-yet-existing child keeps its original spelling. Compare both.
        let temporaryPaths = ["/private/tmp", "/tmp"] + [temporaryDirectory].flatMap { root -> [String] in
            let normalized = root.standardizedFileURL
            return [normalized.path, normalized.resolvingSymlinksInPath().path]
        }
        let isTemporaryBundle = bundlePaths.contains { path in
            temporaryPaths.contains { root in
                path == root || path.hasPrefix(root.hasSuffix("/") ? root : root + "/")
            }
        }
        guard !isValidationOnlyBundle && !isTemporaryBundle || profile != nil else {
            throw ValidationError.isolatedProfileRequired
        }
        return profile
    }

    static func resolve(
        environment: [String: String],
        mode: DesktopRuntimeLaunchMode,
    ) throws -> Self? {
        guard let path = environment[environmentKey], !path.isEmpty else { return nil }
        guard mode == .m2cIdentityValidationNoWriter else { throw ValidationError.noPollRequired }
        guard path.hasPrefix("/private/tmp/"),
              !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }),
              !path.hasSuffix("/") else { throw ValidationError.insecureDirectory }
        var resolved = [CChar](repeating: 0, count: Int(PATH_MAX))
        guard realpath(path, &resolved) != nil,
              String(cString: resolved) == path else { throw ValidationError.insecureDirectory }
        let url = URL(fileURLWithPath: path, isDirectory: true)
        var info = stat()
        guard lstat(path, &info) == 0,
              info.st_mode & S_IFMT == S_IFDIR,
              info.st_uid == getuid(),
              info.st_mode & 0o077 == 0 else { throw ValidationError.insecureDirectory }
        return Self(directory: url)
    }

    func file(_ name: String) -> URL {
        directory.appendingPathComponent(name, isDirectory: false)
    }

    enum ValidationError: Error {
        case noPollRequired
        case insecureDirectory
        case isolatedProfileRequired
    }
}

final class VolatileDesktopPreferences: DesktopPreferenceStorage {
    private var values: [String: Any] = [:]

    func object(forKey key: String) -> Any? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value }
}

/// UI acceptance must not register persistent login items or request/emit
/// operating-system notifications, even if a test clicks those controls.
@MainActor
struct IsolatedDesktopLoginItemManager: DesktopLoginItemManaging {
    var status: DesktopLoginItemStatus { .unavailable }
    func setEnabled(_ enabled: Bool) throws { throw DesktopLoginItemError.temporaryBundle }
    func openSystemSettings() {}
}

@MainActor
struct IsolatedDesktopNotificationCenter: DesktopNotificationCenterManaging {
    func authorizationStatus() async -> DesktopNotificationAuthorization { .unavailable }
    func requestAuthorization() async throws { throw DesktopNotificationError.unavailable }
    func postSessionCompletion(_ session: DesktopCompletedSessionNotice) async throws {
        throw DesktopNotificationError.unavailable
    }
}
