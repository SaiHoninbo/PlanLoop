import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopUIValidationProfileTests {
    @Test
    func composerActionsRequireExplicitIsolatedNoWriterOptIn() throws {
        let directory = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("planloop-ui-actions-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: 0o700],
        )
        defer { try? FileManager.default.removeItem(at: directory) }
        let resolved = try DesktopUIValidationProfile.resolve(
            environment: [DesktopUIValidationProfile.environmentKey: directory.path],
            mode: .m2cIdentityValidationNoWriter,
        )
        let profile = try #require(resolved)
        #expect(!DesktopUIValidationProfile.allowsComposerActions(
            profile: nil, isValidationOnlyBundle: true,
            mode: .m2cIdentityValidationNoWriter,
            arguments: [DesktopUIValidationProfile.allowComposerActionsArgument],
        ))
        #expect(!DesktopUIValidationProfile.allowsComposerActions(
            profile: profile, isValidationOnlyBundle: false,
            mode: .m2cIdentityValidationNoWriter,
            arguments: [DesktopUIValidationProfile.allowComposerActionsArgument],
        ))
        #expect(!DesktopUIValidationProfile.allowsComposerActions(
            profile: profile, isValidationOnlyBundle: true,
            mode: .standard,
            arguments: [DesktopUIValidationProfile.allowComposerActionsArgument],
        ))
        #expect(!DesktopUIValidationProfile.allowsComposerActions(
            profile: profile, isValidationOnlyBundle: true,
            mode: .m2cIdentityValidationNoWriter,
            arguments: [],
        ))
        #expect(DesktopUIValidationProfile.allowsComposerActions(
            profile: profile, isValidationOnlyBundle: true,
            mode: .m2cIdentityValidationNoWriter,
            arguments: [DesktopUIValidationProfile.allowComposerActionsArgument],
        ))
    }

    @MainActor
    @Test
    func isolatedPreferencesCannotRegisterLoginItemsOrRequestNotifications() async {
        let preferences = DesktopPreferences(
            storage: VolatileDesktopPreferences(),
            loginItemManager: IsolatedDesktopLoginItemManager(),
            notificationCenter: IsolatedDesktopNotificationCenter(),
        )
        preferences.setLaunchAtLogin(true)
        await preferences.setNotificationsEnabled(true)
        #expect(preferences.loginItemStatus == .unavailable)
        #expect(!preferences.notificationsEnabled)
        #expect(preferences.notificationAuthorization == .unavailable)
    }

    @Test
    func temporaryAndMarkedBundlesCannotRelaunchWithoutIsolation() throws {
        let temporaryApp = URL(fileURLWithPath: "/private/tmp/planloop-test/PlanLoop Desktop.app")
        let installedApp = URL(fileURLWithPath: "/Applications/PlanLoop Desktop.app")
        #expect(throws: DesktopUIValidationProfile.ValidationError.self) {
            try DesktopUIValidationProfile.validateLaunch(
                bundleURL: temporaryApp, isValidationOnlyBundle: false, environment: [:], mode: .standard,
            )
        }
        #expect(throws: DesktopUIValidationProfile.ValidationError.self) {
            try DesktopUIValidationProfile.validateLaunch(
                bundleURL: URL(fileURLWithPath: "/tmp/planloop-test/PlanLoop Desktop.app"),
                isValidationOnlyBundle: false, environment: [:], mode: .standard,
            )
        }
        #expect(throws: DesktopUIValidationProfile.ValidationError.self) {
            try DesktopUIValidationProfile.validateLaunch(
                bundleURL: installedApp, isValidationOnlyBundle: true, environment: [:], mode: .standard,
            )
        }
        #expect(try DesktopUIValidationProfile.validateLaunch(
            bundleURL: installedApp, isValidationOnlyBundle: false, environment: [:], mode: .standard,
        ) == nil)
        #expect(try DesktopUIValidationProfile.validateLaunch(
            bundleURL: URL(fileURLWithPath: "/private/tmp-other/PlanLoop Desktop.app"),
            isValidationOnlyBundle: false, environment: [:], mode: .standard,
        ) == nil)
    }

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
        let temporaryApp = URL(fileURLWithPath: "/private/tmp/planloop-test/PlanLoop Desktop.app")
        #expect(try DesktopUIValidationProfile.validateLaunch(
            bundleURL: temporaryApp, isValidationOnlyBundle: true,
            environment: environment, mode: .m2cIdentityValidationNoWriter,
        ) == profile)
        #expect(throws: DesktopUIValidationProfile.ValidationError.self) {
            try DesktopUIValidationProfile.validateLaunch(
                bundleURL: temporaryApp, isValidationOnlyBundle: true,
                environment: environment, mode: .standard,
            )
        }

        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: directory.path)
        #expect(throws: DesktopUIValidationProfile.ValidationError.self) {
            try DesktopUIValidationProfile.resolve(environment: environment, mode: .m2cIdentityValidationNoWriter)
        }
    }
}
