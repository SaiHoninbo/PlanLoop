import Darwin
import Foundation

/// An optional local-only profile used to inspect the packaged UI without
/// writing the user's normal Desktop configuration, cursor, or preferences.
/// It is available only with the existing No-Poll validation launch mode.
struct DesktopUIValidationProfile: Equatable {
    static let environmentKey = "PLANLOOP_UI_VALIDATION_DIRECTORY"
    let directory: URL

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
    }
}

final class VolatileDesktopPreferences: DesktopPreferenceStorage {
    private var values: [String: Any] = [:]

    func object(forKey key: String) -> Any? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value }
}
