import Darwin
import CodexUsageStatusCore
import Foundation

enum DesktopLaunchProfileError: Error, Equatable, LocalizedError {
    case incompleteStagingArguments
    case invalidStagingArguments
    case invalidApplicationIdentity
    case invalidStagingVerificationConfiguration
    case invalidProfileID
    case invalidStagingCloudURL
    case profileRootOverlapsProduction
    case insecureProfileRoot
    case incompleteProfile
    case profileIdentityMismatch
    case profileCloudURLMismatch

    var errorDescription: String? {
        switch self {
        case .incompleteStagingArguments:
            "Staging launch requires both a profile ID and an explicit staging Cloud URL."
        case .invalidStagingArguments:
            "Staging launch arguments are duplicated or malformed."
        case .invalidApplicationIdentity:
            "The application bundle identity is missing or unsupported."
        case .invalidStagingVerificationConfiguration:
            "The staging verification bundle is missing its pinned identity or Cloud configuration."
        case .invalidProfileID:
            "Staging profile ID must be a UUID."
        case .invalidStagingCloudURL:
            "Staging Cloud URL must be an HTTPS Railway staging host."
        case .profileRootOverlapsProduction:
            "Staging profile storage overlaps the production Desktop profile."
        case .insecureProfileRoot:
            "Staging profile storage is not a private, user-owned directory."
        case .incompleteProfile:
            "Staging profile is incomplete; refusing to fall back to production defaults."
        case .profileIdentityMismatch:
            "Staging profile marker does not match the requested profile ID."
        case .profileCloudURLMismatch:
            "Staging profile is bound to a different Cloud URL."
        }
    }
}

struct DisposableDesktopKeychainNamespace: Equatable {
    let deviceIdentity: String
    let oauth: String
    let googleOAuth: String
    let cloudflareTunnel: String

    init(profileID: UUID) {
        let prefix = "com.planloop.desktop.staging.\(profileID.uuidString.lowercased())"
        deviceIdentity = "\(prefix).device"
        oauth = "\(prefix).oauth"
        googleOAuth = "\(prefix).google.oauth"
        cloudflareTunnel = "\(prefix).cloudflare"
    }

    var allServices: [String] {
        [deviceIdentity, oauth, googleOAuth, cloudflareTunnel]
    }
}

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

    static func staging(appDataDirectory: URL) -> URL {
        appDataDirectory
            .appendingPathComponent("CodexUsage", isDirectory: true)
            .appendingPathComponent("observer-cursor.json", isDirectory: false)
    }
}

struct DisposableDesktopStagingProfile {
    static let productionBundleIdentifier = "com.planloop.desktop"
    static let stagingVerificationBundleIdentifier = "com.planloop.desktop.staging-verification"
    static let stagingVerificationProfileID = "2a7e6afc-2f21-40c5-91a5-b892d659ee14"
    static let stagingVerificationCloudURL = "https://planloop-cloud-e2e-staging.up.railway.app"
    static let stagingVerificationProfileIDInfoKey = "PlanLoopStagingVerificationProfileID"
    static let stagingVerificationCloudURLInfoKey = "PlanLoopStagingVerificationCloudURL"

    static let profileIDArgument = "--planloop-staging-profile-id"
    static let cloudURLArgument = "--planloop-staging-cloud-url"
    static let cleanupArgument = "--planloop-cleanup-staging-profile-id"

    private struct Manifest: Codable {
        let schemaVersion: Int
        let profileID: String
        let cloudBaseURL: String
    }

    let profileID: UUID
    let cloudBaseURL: URL
    let profileRootURL: URL
    let applicationSupportDirectory: URL
    let productionProfileDirectory: URL
    private let fileManager: FileManager

    init(
        profileID rawProfileID: String,
        cloudBaseURL rawCloudBaseURL: String,
        temporaryDirectory: URL = FileManager.default.temporaryDirectory,
        productionProfileDirectory: URL = Self.productionProfileDirectory(),
        fileManager: FileManager = .default,
    ) throws {
        guard let profileID = UUID(uuidString: rawProfileID) else {
            throw DesktopLaunchProfileError.invalidProfileID
        }
        let cloudBaseURL = try Self.canonicalStagingCloudURL(rawCloudBaseURL)
        let resolvedTemporaryDirectory = temporaryDirectory.standardizedFileURL.resolvingSymlinksInPath()
        guard resolvedTemporaryDirectory.isFileURL,
              resolvedTemporaryDirectory.path != "/",
              !Self.isSymbolicLink(resolvedTemporaryDirectory, fileManager: fileManager) else {
            throw DesktopLaunchProfileError.insecureProfileRoot
        }

        let productionDirectory = productionProfileDirectory.standardizedFileURL.resolvingSymlinksInPath()
        let profileRootURL = resolvedTemporaryDirectory
            .appendingPathComponent("PlanLoop Desktop Staging", isDirectory: true)
            .appendingPathComponent(profileID.uuidString.lowercased(), isDirectory: true)
            .standardizedFileURL
        guard !Self.pathsOverlap(profileRootURL, productionDirectory) else {
            throw DesktopLaunchProfileError.profileRootOverlapsProduction
        }

        self.profileID = profileID
        self.cloudBaseURL = cloudBaseURL
        self.profileRootURL = profileRootURL
        self.applicationSupportDirectory = profileRootURL
            .appendingPathComponent("Library", isDirectory: true)
            .appendingPathComponent("Application Support", isDirectory: true)
        self.productionProfileDirectory = productionDirectory
        self.fileManager = fileManager
    }

    static func productionProfileDirectory(fileManager: FileManager = .default) -> URL {
        fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .standardizedFileURL
    }

    static func resolveLaunchSelection(
        arguments: [String],
        bundleIdentifier: String?,
        infoDictionary: [String: Any],
        temporaryDirectory: URL = FileManager.default.temporaryDirectory,
        productionProfileDirectory: URL = Self.productionProfileDirectory(),
        fileManager: FileManager = .default,
    ) throws -> DesktopLaunchSelection {
        guard let bundleIdentifier,
              infoDictionary["CFBundleIdentifier"] as? String == bundleIdentifier else {
            throw DesktopLaunchProfileError.invalidApplicationIdentity
        }

        let launchArguments = Array(arguments.dropFirst())
        let hasStagingVerificationMetadata =
            infoDictionary[stagingVerificationProfileIDInfoKey] != nil
            || infoDictionary[stagingVerificationCloudURLInfoKey] != nil

        if bundleIdentifier == stagingVerificationBundleIdentifier {
            let suppliedProfileID = infoDictionary[stagingVerificationProfileIDInfoKey] as? String
            let suppliedCloudURL = infoDictionary[stagingVerificationCloudURLInfoKey] as? String
            let hasURLSchemeRegistration = infoDictionary["CFBundleURLTypes"] != nil
            let hasPlanLoopLaunchOverride = launchArguments.contains {
                $0.hasPrefix("--planloop-staging") || $0.hasPrefix("--planloop-cleanup-staging")
            }
            guard !hasPlanLoopLaunchOverride else {
                throw DesktopLaunchProfileError.invalidStagingArguments
            }
            guard suppliedProfileID == stagingVerificationProfileID,
                  suppliedCloudURL == stagingVerificationCloudURL,
                  !hasURLSchemeRegistration else {
                throw DesktopLaunchProfileError.invalidStagingVerificationConfiguration
            }
            return .staging(try DisposableDesktopStagingProfile(
                profileID: stagingVerificationProfileID,
                cloudBaseURL: stagingVerificationCloudURL,
                temporaryDirectory: temporaryDirectory,
                productionProfileDirectory: productionProfileDirectory,
                fileManager: fileManager,
            ))
        }

        guard bundleIdentifier == productionBundleIdentifier,
              !hasStagingVerificationMetadata else {
            throw DesktopLaunchProfileError.invalidApplicationIdentity
        }

        let arguments = launchArguments
        let recognized = [profileIDArgument, cloudURLArgument, cleanupArgument]
        let reservedFlags = arguments.filter { $0.hasPrefix("--planloop-staging") || $0.hasPrefix("--planloop-cleanup-staging") }
        guard reservedFlags.allSatisfy(recognized.contains) else {
            throw DesktopLaunchProfileError.invalidStagingArguments
        }

        func values(for flag: String) -> [String] {
            arguments.indices.compactMap { index in
                guard arguments[index] == flag, arguments.index(after: index) < arguments.endIndex else { return nil }
                let value = arguments[arguments.index(after: index)]
                return value.hasPrefix("--") ? nil : value
            }
        }

        let profileIDs = values(for: profileIDArgument)
        let cloudURLs = values(for: cloudURLArgument)
        let cleanupIDs = values(for: cleanupArgument)
        let hasAnyStagingArgument = arguments.contains { recognized.contains($0) }
        guard hasAnyStagingArgument else { return .production }

        if arguments.contains(cleanupArgument) {
            guard cleanupIDs.count == 1, profileIDs.isEmpty, cloudURLs.isEmpty,
                  let profileID = UUID(uuidString: cleanupIDs[0]) else {
                throw DesktopLaunchProfileError.invalidStagingArguments
            }
            return .cleanup(profileID: profileID)
        }

        guard cleanupIDs.isEmpty else { throw DesktopLaunchProfileError.invalidStagingArguments }
        guard profileIDs.count == 1, cloudURLs.count == 1 else {
            throw DesktopLaunchProfileError.incompleteStagingArguments
        }
        return .staging(try DisposableDesktopStagingProfile(
            profileID: profileIDs[0],
            cloudBaseURL: cloudURLs[0],
            temporaryDirectory: temporaryDirectory,
            productionProfileDirectory: productionProfileDirectory,
            fileManager: fileManager,
        ))
    }

    var keychainNamespace: DisposableDesktopKeychainNamespace {
        DisposableDesktopKeychainNamespace(profileID: profileID)
    }

    var appDataDirectory: URL {
        applicationSupportDirectory.appendingPathComponent("PlanLoop Desktop", isDirectory: true)
    }

    var usageObserverCursorURL: URL {
        DesktopUsageObserverCursorLocation.staging(appDataDirectory: appDataDirectory)
    }

    var codexUsageHUDPreferencesSuiteName: String {
        "com.planloop.desktop.staging.\(profileID.uuidString.lowercased()).codex-usage-hud"
    }

    var codexUsagePreviewStorageRoot: URL {
        appDataDirectory
            .appendingPathComponent("CodexUsage", isDirectory: true)
            .appendingPathComponent("PreviewModel", isDirectory: true)
    }

    var codexUsageLocalTokenLedgerURL: URL {
        appDataDirectory
            .appendingPathComponent("CodexUsage", isDirectory: true)
            .appendingPathComponent("local-token-usage-ledger.json", isDirectory: false)
    }

    var configurationURL: URL {
        appDataDirectory.appendingPathComponent("configuration.json")
    }

    var runtimeDirectory: URL {
        appDataDirectory.appendingPathComponent("runtime", isDirectory: true)
    }

    var diagnosticsDirectory: URL {
        appDataDirectory.appendingPathComponent("diagnostics", isDirectory: true)
    }

    var lifecycleTraceURL: URL {
        diagnosticsDirectory.appendingPathComponent("lifecycle-stage-trace.jsonl")
    }

    var chatGPTReadbackTraceURL: URL {
        diagnosticsDirectory.appendingPathComponent("mcp-trace.jsonl")
    }

    var authorityBrokerSocketURL: URL {
        runtimeDirectory.appendingPathComponent("authority.sock")
    }

    var ownerCapabilitySocketURL: URL {
        runtimeDirectory.appendingPathComponent("owner-capability.sock")
    }

    var accountQuotaBridgeSocketURL: URL {
        let temporaryDirectory = profileRootURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        return CodexUsageAccountQuotaBridgePaths.staging(
            profileID: profileID,
            temporaryDirectory: temporaryDirectory,
        )
    }

    var managedCompanionDirectory: URL {
        appDataDirectory.appendingPathComponent("Managed Companion", isDirectory: true)
    }

    var managedCompanionWorkspaceURL: URL {
        managedCompanionDirectory.appendingPathComponent("workspaces", isDirectory: true)
    }

    var codexHomeURL: URL {
        managedCompanionDirectory.appendingPathComponent("codex-home", isDirectory: true)
    }

    var candidateBytesURL: URL {
        managedCompanionDirectory.appendingPathComponent("candidate-bytes-v1", isDirectory: true)
    }

    var mcpCompatibilityURL: URL {
        appDataDirectory.appendingPathComponent("mcp-compatibility.json")
    }

    var onboardingReceiptURL: URL {
        appDataDirectory.appendingPathComponent("chatgpt-onboarding-receipt.json")
    }

    var googleAccountBindingURL: URL {
        runtimeDirectory.appendingPathComponent("google-account-binding.json")
    }

    var cloudflareTokenDirectory: URL {
        appDataDirectory.appendingPathComponent(".runtime", isDirectory: true)
    }

    var localStateURLs: [URL] {
        [
            profileRootURL,
            applicationSupportDirectory,
            appDataDirectory,
            usageObserverCursorURL,
            configurationURL,
            runtimeDirectory,
            diagnosticsDirectory,
            lifecycleTraceURL,
            chatGPTReadbackTraceURL,
            authorityBrokerSocketURL,
            ownerCapabilitySocketURL,
            accountQuotaBridgeSocketURL,
            managedCompanionWorkspaceURL,
            codexHomeURL,
            candidateBytesURL,
            mcpCompatibilityURL,
            onboardingReceiptURL,
            googleAccountBindingURL,
            cloudflareTokenDirectory,
        ]
    }

    func prepare() throws {
        guard !Self.pathsOverlap(profileRootURL, productionProfileDirectory) else {
            throw DesktopLaunchProfileError.profileRootOverlapsProduction
        }
        let rootAlreadyExisted = fileManager.fileExists(atPath: profileRootURL.path)
        try ensureStagingRoot()

        let markerURL = profileRootURL.appendingPathComponent(".planloop-staging-profile.json")
        if fileManager.fileExists(atPath: markerURL.path) {
            try validatePrivateRegularFile(markerURL)
            guard let data = try? Data(contentsOf: markerURL),
                  let marker = try? JSONDecoder().decode(Manifest.self, from: data),
                  marker.schemaVersion == 1,
                  marker.profileID == profileID.uuidString.lowercased() else {
                throw DesktopLaunchProfileError.profileIdentityMismatch
            }
            guard marker.cloudBaseURL == cloudBaseURL.absoluteString else {
                throw DesktopLaunchProfileError.profileCloudURLMismatch
            }
            try validateExistingApplicationSupportChain()
            try validateConfiguration()
            return
        }

        guard !rootAlreadyExisted else { throw DesktopLaunchProfileError.incompleteProfile }
        try createPrivateApplicationSupportChain()

        var configuration = DesktopConfiguration.cleanInstallBootstrap()
        configuration.cloudBaseURL = cloudBaseURL.absoluteString
        configuration.tunnelHostname = cloudBaseURL.host ?? ""
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try writePrivateFile(try encoder.encode(configuration), to: configurationURL)
        let manifest = Manifest(
            schemaVersion: 1,
            profileID: profileID.uuidString.lowercased(),
            cloudBaseURL: cloudBaseURL.absoluteString,
        )
        try writePrivateFile(try encoder.encode(manifest), to: markerURL)
        try validateExistingApplicationSupportChain()
        try validateConfiguration()
    }

    @MainActor
    func makeStore(security: any KeychainSecurityAPI = SystemKeychainSecurityAPI()) throws -> DesktopStore {
        try prepare()
        // DesktopStore deliberately falls back to the production clean-install
        // bootstrap when its configuration is absent or malformed. A staging
        // launch must reject that fallback before constructing any product
        // services, so revalidate the exact staged binding on every launch.
        try validateConfiguration()

        let namespace = keychainNamespace
        let keychain = KeychainStore(security: security, tunnelTokenService: namespace.cloudflareTunnel)
        let deviceIdentity = DeviceIdentityStore(keychain: keychain, service: namespace.deviceIdentity)
        let workspaceRoot = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: applicationSupportDirectory)
        let managedRuntimeStore = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtimeDirectory)
        let lifecycleTrace = try LifecycleTraceFileChannel(
            directoryURL: diagnosticsDirectory,
            fileURL: lifecycleTraceURL,
        )
        let identityLifecycle = DesktopIdentityLifecycleService(
            identity: deviceIdentity,
            tokenStore: OAuthTokenStore(keychain: keychain, service: namespace.oauth),
            managedRuntimeStore: managedRuntimeStore,
            lifecycleTraceFileChannel: lifecycleTrace,
        )
        let googleAuthorization = GoogleAccountAuthorizationService(
            credentialStore: GoogleAccountCredentialStore(keychain: keychain, service: namespace.googleOAuth),
            bindingStore: GoogleAccountBindingFileStore(fileURL: googleAccountBindingURL),
        )

        return DesktopStore(
            runtimeService: PlanLoopRuntimeService(companionWorkspaceRoot: workspaceRoot),
            tunnelService: CloudflareTunnelService(
                tokenFileStore: EphemeralTokenFileStore(applicationSupportDirectory: applicationSupportDirectory),
            ),
            authorityBrokerService: AuthorityBrokerService(
                identity: deviceIdentity,
                socketPath: authorityBrokerSocketURL,
            ),
            identityLifecycleService: identityLifecycle,
            googleAccountAuthorizationService: googleAuthorization,
            mcpCompatibilityService: MCPCompatibilityService(
                store: MCPCompatibilityStore(fileURL: mcpCompatibilityURL),
            ),
            chatGPTReadbackIngress: ChatGPTReadbackIngress(
                evidenceStore: ChatGPTReadbackEvidenceStore(fileURL: chatGPTReadbackTraceURL),
            ),
            configurationURL: configurationURL,
            onboardingReceiptStore: ChatGPTOnboardingReceiptStore(fileURL: onboardingReceiptURL),
            ownerCapabilitySocketPath: ownerCapabilitySocketURL,
            managedCompanionWorkspaceRoot: workspaceRoot,
        )
    }

    static func cleanup(
        profileID: UUID,
        temporaryDirectory: URL = FileManager.default.temporaryDirectory,
        productionProfileDirectory: URL = Self.productionProfileDirectory(),
        keychain: KeychainStore = KeychainStore(),
        fileManager: FileManager = .default,
    ) throws {
        let tempRoot = temporaryDirectory.standardizedFileURL.resolvingSymlinksInPath()
        let productionDirectory = productionProfileDirectory.standardizedFileURL.resolvingSymlinksInPath()
        let profileRoot = tempRoot
            .appendingPathComponent("PlanLoop Desktop Staging", isDirectory: true)
            .appendingPathComponent(profileID.uuidString.lowercased(), isDirectory: true)
            .standardizedFileURL
        guard !pathsOverlap(profileRoot, productionDirectory) else {
            throw DesktopLaunchProfileError.profileRootOverlapsProduction
        }
        if fileManager.fileExists(atPath: profileRoot.path) {
            try validatePrivateDirectory(profileRoot, fileManager: fileManager)
        }

        let bridgeSocketURL = CodexUsageAccountQuotaBridgePaths.staging(
            profileID: profileID,
            temporaryDirectory: tempRoot,
        )
        if fileManager.fileExists(atPath: bridgeSocketURL.path) {
            try fileManager.removeItem(at: bridgeSocketURL)
        }

        let namespace = DisposableDesktopKeychainNamespace(profileID: profileID)
        for service in namespace.allServices {
            guard service.hasPrefix("com.planloop.desktop.staging."),
                  service != "com.planloop.desktop.device",
                  service != "com.planloop.desktop.oauth",
                  service != "com.planloop.desktop.google.oauth",
                  service != "com.planloop.desktop.cloudflare" else {
                throw DesktopLaunchProfileError.insecureProfileRoot
            }
            try keychain.deleteAll(service: service)
        }
        if fileManager.fileExists(atPath: profileRoot.path) {
            try fileManager.removeItem(at: profileRoot)
        }
    }

    private static func canonicalStagingCloudURL(_ value: String) throws -> URL {
        let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: normalized),
              components.scheme?.lowercased() == "https",
              let host = components.host?.lowercased(),
              host.contains("staging"),
              host.hasSuffix(".up.railway.app"),
              components.user == nil,
              components.password == nil,
              components.port == nil,
              components.query == nil,
              components.fragment == nil,
              components.path.isEmpty || components.path == "/",
              host != URL(string: DesktopConfiguration.defaultCloudBaseURL)?.host?.lowercased(),
              let url = URL(string: "https://\(host)") else {
            throw DesktopLaunchProfileError.invalidStagingCloudURL
        }
        return url
    }

    private func ensureStagingRoot() throws {
        let temporaryDirectory = profileRootURL.deletingLastPathComponent().deletingLastPathComponent()
        guard fileManager.fileExists(atPath: temporaryDirectory.path) else {
            throw DesktopLaunchProfileError.insecureProfileRoot
        }
        try Self.validatePrivateDirectory(temporaryDirectory, fileManager: fileManager)

        let profileDirectory = profileRootURL.deletingLastPathComponent()
        if !fileManager.fileExists(atPath: profileDirectory.path) {
            do {
                try fileManager.createDirectory(at: profileDirectory, withIntermediateDirectories: false)
            } catch {
                throw DesktopLaunchProfileError.insecureProfileRoot
            }
        }
        try Self.validatePrivateDirectory(profileDirectory, fileManager: fileManager, setPrivatePermissions: true)

        if !fileManager.fileExists(atPath: profileRootURL.path) {
            do {
                try fileManager.createDirectory(at: profileRootURL, withIntermediateDirectories: false)
            } catch {
                throw DesktopLaunchProfileError.insecureProfileRoot
            }
        }
        try Self.validatePrivateDirectory(profileRootURL, fileManager: fileManager, setPrivatePermissions: true)
    }

    private func createPrivateApplicationSupportChain() throws {
        var current = profileRootURL
        for component in ["Library", "Application Support", "PlanLoop Desktop"] {
            current.appendPathComponent(component, isDirectory: true)
            if !fileManager.fileExists(atPath: current.path) {
                try fileManager.createDirectory(at: current, withIntermediateDirectories: false)
            }
            try Self.validatePrivateDirectory(current, fileManager: fileManager, setPrivatePermissions: true)
        }
    }

    private func validateExistingApplicationSupportChain() throws {
        var current = profileRootURL
        for component in ["Library", "Application Support", "PlanLoop Desktop"] {
            current.appendPathComponent(component, isDirectory: true)
            try Self.validatePrivateDirectory(current, fileManager: fileManager)
        }
    }

    private func validateConfiguration() throws {
        try validatePrivateRegularFile(configurationURL)
        guard let data = try? Data(contentsOf: configurationURL),
              let configuration = try? JSONDecoder().decode(DesktopConfiguration.self, from: data) else {
            throw DesktopLaunchProfileError.incompleteProfile
        }
        guard configuration.cloudBaseURL == cloudBaseURL.absoluteString else {
            throw DesktopLaunchProfileError.profileCloudURLMismatch
        }
        _ = try Self.canonicalStagingCloudURL(configuration.cloudBaseURL)
    }

    private func validatePrivateRegularFile(_ url: URL) throws {
        guard !Self.isSymbolicLink(url, fileManager: fileManager),
              let attributes = try? fileManager.attributesOfItem(atPath: url.path),
              (attributes[.type] as? FileAttributeType) == .typeRegular,
              (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid() else {
            throw DesktopLaunchProfileError.insecureProfileRoot
        }
    }

    private func writePrivateFile(_ data: Data, to url: URL) throws {
        guard !fileManager.fileExists(atPath: url.path),
              !Self.isSymbolicLink(url, fileManager: fileManager) else {
            throw DesktopLaunchProfileError.incompleteProfile
        }
        do {
            try data.write(to: url, options: [.atomic])
            try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        } catch {
            throw DesktopLaunchProfileError.incompleteProfile
        }
    }

    private static func validatePrivateDirectory(
        _ url: URL,
        fileManager: FileManager,
        setPrivatePermissions: Bool = false,
    ) throws {
        guard !isSymbolicLink(url, fileManager: fileManager),
              let attributes = try? fileManager.attributesOfItem(atPath: url.path),
              (attributes[.type] as? FileAttributeType) == .typeDirectory,
              (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid() else {
            throw DesktopLaunchProfileError.insecureProfileRoot
        }
        if setPrivatePermissions {
            try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
        }
    }

    private static func isSymbolicLink(_ url: URL, fileManager: FileManager) -> Bool {
        (try? fileManager.destinationOfSymbolicLink(atPath: url.path)) != nil
    }

    private static func pathsOverlap(_ lhs: URL, _ rhs: URL) -> Bool {
        let left = lhs.standardizedFileURL.resolvingSymlinksInPath().path
        let right = rhs.standardizedFileURL.resolvingSymlinksInPath().path
        return left == right || left.hasPrefix(right + "/") || right.hasPrefix(left + "/")
    }
}

enum DesktopLaunchSelection {
    case production
    case staging(DisposableDesktopStagingProfile)
    case cleanup(profileID: UUID)
}
