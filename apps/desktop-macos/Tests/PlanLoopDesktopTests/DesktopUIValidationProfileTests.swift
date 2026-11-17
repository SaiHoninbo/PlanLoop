import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopUIValidationProfileTests {
    @Test
    func validationProfileRequiresNoPollAndPrivateOwnedDirectory() throws {
        let directory = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("planloop-ui-profile-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: 0o700],
        )
        defer { try? FileManager.default.removeItem(at: directory) }
        let environment = [DesktopUIValidationProfile.environmentKey: directory.path]

        #expect(throws: DesktopUIValidationProfile.ValidationError.self) {
            try DesktopUIValidationProfile.resolve(environment: environment, mode: .standard)
        }
        let resolved = try DesktopUIValidationProfile.resolve(
            environment: environment,
            mode: .m2cIdentityValidationNoWriter,
        )
        let profile = try #require(resolved)
        #expect(profile.file("configuration.json").deletingLastPathComponent() == directory)
        #expect(try DesktopUIValidationProfile.resolve(environment: [:], mode: .standard) == nil)

        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: directory.path)
        #expect(throws: DesktopUIValidationProfile.ValidationError.self) {
            try DesktopUIValidationProfile.resolve(environment: environment, mode: .m2cIdentityValidationNoWriter)
        }
    }
}
