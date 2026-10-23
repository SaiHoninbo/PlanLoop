import Foundation
import CodexUsageStatusCore
import Testing
@testable import PlanLoopDesktop

@Suite
struct DisposableDesktopStagingProfileTests {
    private let stagingCloudURL = "https://planloop-cloud-e2e-staging.up.railway.app"

    @Test
    func defaultLaunchStillSelectsProductionAndStagingMustBeExplicit() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }

        let defaultSelection = try DisposableDesktopStagingProfile.resolveLaunchSelection(
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: DisposableDesktopStagingProfile.productionBundleIdentifier,
            infoDictionary: ["CFBundleIdentifier": DisposableDesktopStagingProfile.productionBundleIdentifier],
            temporaryDirectory: fixture.temporaryDirectory,
            productionProfileDirectory: fixture.productionProfileDirectory,
        )
        if case .production = defaultSelection {
            // The production path is intentionally still DesktopStore() in the app entry point.
        } else {
            Issue.record("A launch without staging flags must select the existing production profile.")
        }

        do {
            _ = try DisposableDesktopStagingProfile.resolveLaunchSelection(
                arguments: ["PlanLoopDesktop", DisposableDesktopStagingProfile.profileIDArgument, UUID().uuidString],
                bundleIdentifier: DisposableDesktopStagingProfile.productionBundleIdentifier,
                infoDictionary: ["CFBundleIdentifier": DisposableDesktopStagingProfile.productionBundleIdentifier],
                temporaryDirectory: fixture.temporaryDirectory,
                productionProfileDirectory: fixture.productionProfileDirectory,
            )
            Issue.record("A staging profile ID without a Cloud URL must fail closed.")
        } catch DesktopLaunchProfileError.incompleteStagingArguments {
            // Expected.
        }
    }

    @Test
    func stagingVerificationBundleUsesOnlyItsPinnedEmbeddedProfileWithoutArguments() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let bundleIdentifier = DisposableDesktopStagingProfile.stagingVerificationBundleIdentifier
        let infoDictionary: [String: Any] = [
            "CFBundleIdentifier": bundleIdentifier,
            DisposableDesktopStagingProfile.stagingVerificationProfileIDInfoKey:
                DisposableDesktopStagingProfile.stagingVerificationProfileID,
            DisposableDesktopStagingProfile.stagingVerificationCloudURLInfoKey:
                DisposableDesktopStagingProfile.stagingVerificationCloudURL,
        ]

        let selection = try DisposableDesktopStagingProfile.resolveLaunchSelection(
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: bundleIdentifier,
            infoDictionary: infoDictionary,
            temporaryDirectory: fixture.temporaryDirectory,
            productionProfileDirectory: fixture.productionProfileDirectory,
        )

        guard case .staging(let profile) = selection else {
            Issue.record("The dedicated verification bundle must select its pinned Staging profile.")
            return
        }
        #expect(profile.profileID.uuidString.lowercased() == DisposableDesktopStagingProfile.stagingVerificationProfileID)
        #expect(profile.cloudBaseURL.absoluteString == DisposableDesktopStagingProfile.stagingVerificationCloudURL)
        #expect(!overlaps(profile.profileRootURL, fixture.productionProfileDirectory))
    }

    @Test
    func stagingVerificationBundleRejectsMissingMismatchedOrProductionConfiguration() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let stagingBundleIdentifier = DisposableDesktopStagingProfile.stagingVerificationBundleIdentifier
        let productionBundleIdentifier = DisposableDesktopStagingProfile.productionBundleIdentifier
        let pinnedInfo: [String: Any] = [
            "CFBundleIdentifier": stagingBundleIdentifier,
            DisposableDesktopStagingProfile.stagingVerificationProfileIDInfoKey:
                DisposableDesktopStagingProfile.stagingVerificationProfileID,
            DisposableDesktopStagingProfile.stagingVerificationCloudURLInfoKey:
                DisposableDesktopStagingProfile.stagingVerificationCloudURL,
        ]

        expectResolutionError(
            .invalidStagingVerificationConfiguration,
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: stagingBundleIdentifier,
            infoDictionary: ["CFBundleIdentifier": stagingBundleIdentifier],
            fixture: fixture,
        )
        var wrongProfile = pinnedInfo
        wrongProfile[DisposableDesktopStagingProfile.stagingVerificationProfileIDInfoKey] = UUID().uuidString
        expectResolutionError(
            .invalidStagingVerificationConfiguration,
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: stagingBundleIdentifier,
            infoDictionary: wrongProfile,
            fixture: fixture,
        )
        var wrongCloud = pinnedInfo
        wrongCloud[DisposableDesktopStagingProfile.stagingVerificationCloudURLInfoKey] = "https://planloop-staging.up.railway.app"
        expectResolutionError(
            .invalidStagingVerificationConfiguration,
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: stagingBundleIdentifier,
            infoDictionary: wrongCloud,
            fixture: fixture,
        )
        var productionURL = pinnedInfo
        productionURL[DisposableDesktopStagingProfile.stagingVerificationCloudURLInfoKey] = DesktopConfiguration.defaultCloudBaseURL
        expectResolutionError(
            .invalidStagingVerificationConfiguration,
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: stagingBundleIdentifier,
            infoDictionary: productionURL,
            fixture: fixture,
        )
        var productionIdentity = pinnedInfo
        productionIdentity["CFBundleIdentifier"] = productionBundleIdentifier
        expectResolutionError(
            .invalidApplicationIdentity,
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: stagingBundleIdentifier,
            infoDictionary: productionIdentity,
            fixture: fixture,
        )
    }

    @Test
    func stagingVerificationBundleRejectsLaunchOverridesAndURLRegistrations() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let bundleIdentifier = DisposableDesktopStagingProfile.stagingVerificationBundleIdentifier
        let infoDictionary: [String: Any] = [
            "CFBundleIdentifier": bundleIdentifier,
            DisposableDesktopStagingProfile.stagingVerificationProfileIDInfoKey:
                DisposableDesktopStagingProfile.stagingVerificationProfileID,
            DisposableDesktopStagingProfile.stagingVerificationCloudURLInfoKey:
                DisposableDesktopStagingProfile.stagingVerificationCloudURL,
        ]

        expectResolutionError(
            .invalidStagingArguments,
            arguments: ["PlanLoopDesktop", DisposableDesktopStagingProfile.profileIDArgument, UUID().uuidString],
            bundleIdentifier: bundleIdentifier,
            infoDictionary: infoDictionary,
            fixture: fixture,
        )
        var registeredScheme = infoDictionary
        registeredScheme["CFBundleURLTypes"] = [[
            "CFBundleURLSchemes": ["planloop"],
        ]]
        expectResolutionError(
            .invalidStagingVerificationConfiguration,
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: bundleIdentifier,
            infoDictionary: registeredScheme,
            fixture: fixture,
        )
        expectResolutionError(
            .invalidApplicationIdentity,
            arguments: ["PlanLoopDesktop"],
            bundleIdentifier: "com.example.unknown",
            infoDictionary: ["CFBundleIdentifier": "com.example.unknown"],
            fixture: fixture,
        )
    }

    @Test
    func stagingConfigurationRuntimeDiagnosticsSocketsAndWorkspaceStayUnderProfileRoot() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let profile = try makeProfile(fixture: fixture)

        try profile.prepare()

        #expect(profile.localStateURLs
            .filter { $0 != profile.accountQuotaBridgeSocketURL }
            .allSatisfy { isWithin($0, root: profile.profileRootURL) })
        #expect(profile.localStateURLs.allSatisfy { !overlaps($0, fixture.productionProfileDirectory) })
        #expect(profile.configurationURL.path.contains("Application Support/PlanLoop Desktop/configuration.json"))
        #expect(profile.runtimeDirectory.path.contains(profile.profileRootURL.path))
        #expect(profile.diagnosticsDirectory.path.contains(profile.profileRootURL.path))
        #expect(profile.usageObserverCursorURL.path.contains("PlanLoop Desktop/CodexUsage/observer-cursor.json"))
        #expect(profile.accountQuotaBridgeSocketURL.path.utf8.count < 104)
        #expect(profile.accountQuotaBridgeSocketURL.path.contains(
            profile.profileID.uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        ))
        #expect(!overlaps(profile.accountQuotaBridgeSocketURL, fixture.productionProfileDirectory))
        let productionRuntimeDirectory = fixture.productionProfileDirectory
            .appendingPathComponent("runtime", isDirectory: true)
        #expect(profile.authorityBrokerSocketURL != productionRuntimeDirectory.appendingPathComponent("authority.sock"))
        #expect(profile.ownerCapabilitySocketURL != productionRuntimeDirectory.appendingPathComponent("owner-capability.sock"))
        #expect(profile.managedCompanionWorkspaceURL.path.contains("Managed Companion/workspaces"))
        #expect(profile.codexHomeURL.path.contains("Managed Companion/codex-home"))

        let savedConfiguration = try JSONDecoder().decode(
            DesktopConfiguration.self,
            from: Data(contentsOf: profile.configurationURL),
        )
        #expect(savedConfiguration.cloudBaseURL == stagingCloudURL)
        #expect(savedConfiguration.tunnelHostname == URL(string: stagingCloudURL)?.host)
    }

    @Test
    @MainActor
    func productionCursorKeepsLegacyPathAndStagingCursorsAreIsolated() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }

        let applicationSupportDirectory = fixture.root
            .appendingPathComponent("production/Library/Application Support", isDirectory: true)
        let productionCursor = DesktopUsageObserverCursorLocation.production(
            applicationSupportDirectory: applicationSupportDirectory,
        )
        let firstProfile = try makeProfile(fixture: fixture)
        let secondProfile = try DisposableDesktopStagingProfile(
            profileID: UUID().uuidString,
            cloudBaseURL: stagingCloudURL,
            temporaryDirectory: fixture.temporaryDirectory,
            productionProfileDirectory: fixture.productionProfileDirectory,
        )

        #expect(productionCursor == applicationSupportDirectory
            .appendingPathComponent("PlanLoop", isDirectory: true)
            .appendingPathComponent("CodexUsage", isDirectory: true)
            .appendingPathComponent("observer-cursor.json", isDirectory: false))
        #expect(isWithin(firstProfile.usageObserverCursorURL, root: firstProfile.profileRootURL))
        #expect(!overlaps(firstProfile.usageObserverCursorURL, productionCursor))
        #expect(firstProfile.usageObserverCursorURL != secondProfile.usageObserverCursorURL)

        let productionBridgeSocket = CodexUsageAccountQuotaBridgePaths.production(
            applicationSupportDirectory: applicationSupportDirectory,
        )
        #expect(!overlaps(firstProfile.accountQuotaBridgeSocketURL, productionBridgeSocket))
        #expect(firstProfile.accountQuotaBridgeSocketURL != secondProfile.accountQuotaBridgeSocketURL)

        let sharedObservationRoot = fixture.root.appendingPathComponent("codex-home", isDirectory: true)
        try FileManager.default.createDirectory(at: sharedObservationRoot, withIntermediateDirectories: true)
        let firstObservationRoot = CodexUsageProjectionProvider.resolvedObservationRoot(customRootURL: sharedObservationRoot)
        let secondObservationRoot = CodexUsageProjectionProvider.resolvedObservationRoot(customRootURL: sharedObservationRoot)
        #expect(firstObservationRoot == sharedObservationRoot)
        #expect(secondObservationRoot == firstObservationRoot)
        #expect(firstProfile.usageObserverCursorURL != secondProfile.usageObserverCursorURL)
    }

    @Test
    func stagingUsageHUDPreferencesAndLedgerAreProfileScoped() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }

        let firstProfile = try makeProfile(fixture: fixture)
        let secondProfile = try DisposableDesktopStagingProfile(
            profileID: UUID().uuidString,
            cloudBaseURL: stagingCloudURL,
            temporaryDirectory: fixture.temporaryDirectory,
            productionProfileDirectory: fixture.productionProfileDirectory,
        )

        #expect(firstProfile.codexUsageHUDPreferencesSuiteName.contains(firstProfile.profileID.uuidString.lowercased()))
        #expect(firstProfile.codexUsageHUDPreferencesSuiteName != secondProfile.codexUsageHUDPreferencesSuiteName)
        #expect(isWithin(firstProfile.codexUsagePreviewStorageRoot, root: firstProfile.profileRootURL))
        #expect(isWithin(firstProfile.codexUsageLocalTokenLedgerURL, root: firstProfile.profileRootURL))
        #expect(firstProfile.codexUsageLocalTokenLedgerURL != secondProfile.codexUsageLocalTokenLedgerURL)
        #expect(!overlaps(firstProfile.codexUsagePreviewStorageRoot, fixture.productionProfileDirectory))
        #expect(!overlaps(firstProfile.codexUsageLocalTokenLedgerURL, fixture.productionProfileDirectory))
    }

    @Test
    func productionAndPerProfileBridgeSocketPathsStayIsolated() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }

        let firstProfile = try makeProfile(fixture: fixture)
        let secondProfile = try makeProfile(fixture: fixture)
        try firstProfile.prepare()
        try secondProfile.prepare()

        let productionSupport = fixture.root.appendingPathComponent("production-support", isDirectory: true)
        let productionSocket = CodexUsageAccountQuotaBridgePaths.production(
            applicationSupportDirectory: productionSupport,
        )
        #expect(firstProfile.accountQuotaBridgeSocketURL != productionSocket)
        #expect(secondProfile.accountQuotaBridgeSocketURL != productionSocket)
        #expect(firstProfile.accountQuotaBridgeSocketURL != secondProfile.accountQuotaBridgeSocketURL)
        #expect(firstProfile.accountQuotaBridgeSocketURL.path.contains(
            firstProfile.profileID.uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        ))
        #expect(secondProfile.accountQuotaBridgeSocketURL.path.contains(
            secondProfile.profileID.uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        ))
    }

    @Test
    @MainActor
    func stagingStoreLoadsTheExactStagingCloudBinding() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let profile = try makeProfile(fixture: fixture)

        let store = try profile.makeStore(security: TestKeychainSecurityAPI())

        #expect(store.configuration.cloudBaseURL == stagingCloudURL)
        #expect(FileManager.default.fileExists(atPath: profile.lifecycleTraceURL.path))
        #expect(profile.localStateURLs
            .filter { $0 != profile.accountQuotaBridgeSocketURL }
            .allSatisfy { isWithin($0, root: profile.profileRootURL) })
    }

    @Test
    func stagingDeviceOAuthGoogleAndTunnelKeychainServicesNeverUseProductionNamespaces() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let profile = try makeProfile(fixture: fixture)
        let namespace = profile.keychainNamespace
        let productionServices: Set<String> = [
            "com.planloop.desktop.device",
            "com.planloop.desktop.oauth",
            "com.planloop.desktop.google.oauth",
            "com.planloop.desktop.cloudflare",
        ]

        #expect(Set(namespace.allServices).count == 4)
        #expect(Set(namespace.allServices).isDisjoint(with: productionServices))
        #expect(namespace.allServices.allSatisfy { $0.hasPrefix("com.planloop.desktop.staging.") })
    }

    @Test
    func productionCloudURLAndProductionProfileStorageAreRejected() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }

        do {
            _ = try DisposableDesktopStagingProfile(
                profileID: UUID().uuidString,
                cloudBaseURL: DesktopConfiguration.defaultCloudBaseURL,
                temporaryDirectory: fixture.temporaryDirectory,
                productionProfileDirectory: fixture.productionProfileDirectory,
            )
            Issue.record("A production Cloud URL must never be accepted by staging mode.")
        } catch DesktopLaunchProfileError.invalidStagingCloudURL {
            // Expected.
        }

        do {
            _ = try DisposableDesktopStagingProfile(
                profileID: UUID().uuidString,
                cloudBaseURL: stagingCloudURL,
                temporaryDirectory: fixture.productionProfileDirectory,
                productionProfileDirectory: fixture.productionProfileDirectory,
            )
            Issue.record("A profile rooted under production Application Support must be rejected.")
        } catch DesktopLaunchProfileError.profileRootOverlapsProduction {
            // Expected.
        }
    }

    @Test
    func cleanupRemovesStagingFilesAndKeychainServicesWithoutTouchingProduction() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let profile = try makeProfile(fixture: fixture)
        try profile.prepare()

        let fileManager = FileManager.default
        try fileManager.createDirectory(
            at: profile.accountQuotaBridgeSocketURL.deletingLastPathComponent(),
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        let stagingSentinel = profile.runtimeDirectory.appendingPathComponent("staging-sentinel")
        try fileManager.createDirectory(at: profile.runtimeDirectory, withIntermediateDirectories: true)
        try Data("staging".utf8).write(to: stagingSentinel)
        try fileManager.createDirectory(
            at: profile.usageObserverCursorURL.deletingLastPathComponent(),
            withIntermediateDirectories: true,
        )
        try Data("cursor".utf8).write(to: profile.usageObserverCursorURL)
        try Data("temporary bridge socket".utf8).write(to: profile.accountQuotaBridgeSocketURL)
        try fileManager.createDirectory(
            at: fixture.productionProfileDirectory,
            withIntermediateDirectories: true,
        )
        let productionSentinel = fixture.productionProfileDirectory.appendingPathComponent("production-sentinel")
        try Data("production".utf8).write(to: productionSentinel)

        let security = TestKeychainSecurityAPI()
        let keychain = KeychainStore(security: security)
        for service in profile.keychainNamespace.allServices {
            try keychain.saveData(Data("staging-keychain-item".utf8), service: service, account: "sentinel")
        }
        try keychain.saveData(
            Data("production-keychain-item".utf8),
            service: "com.planloop.desktop.device",
            account: "sentinel",
        )

        try DisposableDesktopStagingProfile.cleanup(
            profileID: profile.profileID,
            temporaryDirectory: fixture.temporaryDirectory,
            productionProfileDirectory: fixture.productionProfileDirectory,
            keychain: keychain,
        )

        #expect(!fileManager.fileExists(atPath: profile.profileRootURL.path))
        #expect(!fileManager.fileExists(atPath: profile.usageObserverCursorURL.path))
        #expect(!fileManager.fileExists(atPath: profile.accountQuotaBridgeSocketURL.path))
        #expect(fileManager.fileExists(atPath: productionSentinel.path))
        #expect(try keychain.readData(service: "com.planloop.desktop.device", account: "sentinel") != nil)
        #expect(Set(security.deleteAllServices) == Set(profile.keychainNamespace.allServices))
    }

    private func makeFixture() throws -> (root: URL, temporaryDirectory: URL, productionProfileDirectory: URL) {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-staging-profile-tests-\(UUID().uuidString.lowercased())", isDirectory: true)
        let temporaryDirectory = root.appendingPathComponent("temporary", isDirectory: true)
        let productionProfileDirectory = root.appendingPathComponent("production/Application Support/PlanLoop Desktop", isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryDirectory, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: productionProfileDirectory, withIntermediateDirectories: true)
        return (root, temporaryDirectory, productionProfileDirectory)
    }

    private func makeProfile(
        fixture: (root: URL, temporaryDirectory: URL, productionProfileDirectory: URL),
    ) throws -> DisposableDesktopStagingProfile {
        try DisposableDesktopStagingProfile(
            profileID: UUID().uuidString,
            cloudBaseURL: stagingCloudURL,
            temporaryDirectory: fixture.temporaryDirectory,
            productionProfileDirectory: fixture.productionProfileDirectory,
        )
    }

    private func expectResolutionError(
        _ expectedError: DesktopLaunchProfileError,
        arguments: [String],
        bundleIdentifier: String?,
        infoDictionary: [String: Any],
        fixture: (root: URL, temporaryDirectory: URL, productionProfileDirectory: URL),
    ) {
        do {
            _ = try DisposableDesktopStagingProfile.resolveLaunchSelection(
                arguments: arguments,
                bundleIdentifier: bundleIdentifier,
                infoDictionary: infoDictionary,
                temporaryDirectory: fixture.temporaryDirectory,
                productionProfileDirectory: fixture.productionProfileDirectory,
            )
            Issue.record("The invalid launch identity/configuration should fail closed.")
        } catch let actualError as DesktopLaunchProfileError {
            #expect(actualError == expectedError)
        } catch {
            Issue.record("Unexpected launch-selection error: \(error)")
        }
    }

    private func isWithin(_ url: URL, root: URL) -> Bool {
        let path = url.standardizedFileURL.path
        let rootPath = root.standardizedFileURL.path
        return path == rootPath || path.hasPrefix(rootPath + "/")
    }

    private func overlaps(_ lhs: URL, _ rhs: URL) -> Bool {
        let left = lhs.standardizedFileURL.path
        let right = rhs.standardizedFileURL.path
        return left == right || left.hasPrefix(right + "/") || right.hasPrefix(left + "/")
    }
}
