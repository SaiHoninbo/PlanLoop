import CryptoKit
import Foundation

struct ManagedMCPPluginAuthConfiguration: Equatable, Sendable {
    let mode: String
    let publicOrigin: String
    let oauthIssuer: String
    let oauthScopes: [String]

    init(
        provider: OAuthProviderMetadata,
        tunnelHostname: String,
    ) throws {
        let hostname = tunnelHostname.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !hostname.isEmpty,
              hostname.rangeOfCharacter(from: .controlCharacters) == nil,
              !hostname.contains("/"),
              !hostname.contains("?"),
              !hostname.contains("#"),
              let origin = URL(string: "https://\(hostname)"),
              origin.scheme?.lowercased() == "https",
              origin.host?.isEmpty == false,
              origin.user == nil,
              origin.password == nil,
              origin.query == nil,
              origin.fragment == nil,
              origin.path.isEmpty || origin.path == "/" else {
            throw ManagedMCPRuntimeError.invalidManagedBinding
        }
        try self.init(
            mode: "human_bearer",
            publicOrigin: origin.originString,
            oauthIssuer: provider.authorizationIssuer,
            oauthScopes: provider.scopes,
        )
    }

    init(
        mode: String,
        publicOrigin: String,
        oauthIssuer: String,
        oauthScopes: [String],
    ) throws {
        let normalizedMode = mode.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedOrigin = publicOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedIssuer = oauthIssuer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard normalizedMode == "human_bearer",
              let origin = URL(string: normalizedOrigin),
              origin.scheme?.lowercased() == "https",
              origin.host?.isEmpty == false,
              origin.user == nil,
              origin.password == nil,
              origin.query == nil,
              origin.fragment == nil,
              origin.path.isEmpty || origin.path == "/",
              let issuer = URL(string: normalizedIssuer),
              issuer.scheme?.lowercased() == "https",
              issuer.host?.isEmpty == false,
              issuer.user == nil,
              issuer.password == nil,
              issuer.query == nil,
              issuer.fragment == nil,
              !Self.isCloudflareIssuer(issuer),
              !oauthScopes.isEmpty,
              oauthScopes.count <= 32 else {
            throw ManagedMCPRuntimeError.invalidManagedBinding
        }
        let scopes = oauthScopes.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard scopes.allSatisfy({
            !$0.isEmpty && $0.count <= 128 &&
            $0.range(of: "^[A-Za-z0-9._:-]+$", options: .regularExpression) != nil
        }) else {
            throw ManagedMCPRuntimeError.invalidManagedBinding
        }
        self.mode = normalizedMode
        self.publicOrigin = origin.originString
        // Preserve the provider's exact issuer string; Cloud/plugin compare
        // issuer identity exactly (including any path/trailing slash).
        self.oauthIssuer = normalizedIssuer
        var uniqueScopes: [String] = []
        for scope in scopes where !uniqueScopes.contains(scope) {
            uniqueScopes.append(scope)
        }
        self.oauthScopes = uniqueScopes
    }

    private static func isCloudflareIssuer(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        return host == "cloudflareaccess.com" || host.hasSuffix(".cloudflareaccess.com")
    }
}

private extension URL {
    var originString: String {
        var components = URLComponents()
        components.scheme = scheme?.lowercased()
        components.host = host?.lowercased()
        components.port = port
        return components.url?.absoluteString ?? absoluteString
    }
}

struct ManagedMCPRuntimeConfiguration: Equatable, Sendable {
    let endpointIdentity: String
    let endpointIdentityURL: URL
    let mappingsURL: URL
    let approvalsURL: URL
    let googleAccountBindingURL: URL
    let descriptorURL: URL
    let rootAlias: String
    let rootPath: String
    let port: Int
    let controlPlaneURL: URL
    let pluginAuthMode: String
    let pluginPublicOrigin: String
    let pluginOAuthIssuer: String
    let pluginOAuthScopes: [String]
    let capabilityPolicyV2: CapabilityPolicyV2Snapshot?

    init(
        endpointIdentity: String,
        endpointIdentityURL: URL,
        mappingsURL: URL,
        approvalsURL: URL,
        googleAccountBindingURL: URL = URL(fileURLWithPath: "/private/tmp/google-account-binding.json"),
        descriptorURL: URL,
        rootAlias: String,
        rootPath: String,
        port: Int,
        controlPlaneURL: URL,
        pluginAuthMode: String,
        pluginPublicOrigin: String,
        pluginOAuthIssuer: String,
        pluginOAuthScopes: [String],
        capabilityPolicyV2: CapabilityPolicyV2Snapshot? = nil,
    ) {
        self.endpointIdentity = endpointIdentity
        self.endpointIdentityURL = endpointIdentityURL
        self.mappingsURL = mappingsURL
        self.approvalsURL = approvalsURL
        self.googleAccountBindingURL = googleAccountBindingURL
        self.descriptorURL = descriptorURL
        self.rootAlias = rootAlias
        self.rootPath = rootPath
        self.port = port
        self.controlPlaneURL = controlPlaneURL
        self.pluginAuthMode = pluginAuthMode
        self.pluginPublicOrigin = pluginPublicOrigin
        self.pluginOAuthIssuer = pluginOAuthIssuer
        self.pluginOAuthScopes = pluginOAuthScopes
        self.capabilityPolicyV2 = capabilityPolicyV2
    }
}

struct ManagedMCPRepositoryBinding: Equatable, Sendable {
    let root: RepoRoot
    let repositoryId: String
    let deviceRepositoryLocationId: String
    let deviceRepositoryObservedAt: String
    let canonicalRepoPathHash: String
    let locationRevision: Int
    let registryRevision: Int

    init(
        root: RepoRoot,
        repositoryId: String,
        deviceRepositoryLocationId: String,
        deviceRepositoryObservedAt: String,
        canonicalRepoPathHash: String,
        locationRevision: Int,
        registryRevision: Int,
    ) {
        self.root = root
        self.repositoryId = repositoryId
        self.deviceRepositoryLocationId = deviceRepositoryLocationId
        self.deviceRepositoryObservedAt = deviceRepositoryObservedAt
        self.canonicalRepoPathHash = canonicalRepoPathHash
        self.locationRevision = locationRevision
        self.registryRevision = registryRevision
    }
}

@MainActor
protocol ManagedMCPRuntimeConfigurationStoring: AnyObject {
    func loadOrCreateEndpointIdentity() throws -> String
    func materialize(
        configuration: DesktopConfiguration,
        deviceId: String,
        workspaceId: String,
        repositoryId: String?,
        activeGoalRef: String?,
        authorityRevision: Int,
        repositoryBindings: [ManagedMCPRepositoryBinding],
        provider: OAuthProviderMetadata?,
        capabilityPolicyV2: CapabilityPolicyV2Snapshot?,
        now: Date,
    ) throws -> ManagedMCPRuntimeConfiguration
}

@MainActor
final class ManagedMCPRuntimeConfigurationStore: ManagedMCPRuntimeConfigurationStoring {
    private static let endpointIdentityPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9_-]{16,256}$")
    private let fileManager: FileManager
    private let runtimeDirectory: URL

    init(
        runtimeDirectory: URL? = nil,
        fileManager: FileManager = .default,
    ) {
        self.fileManager = fileManager
        self.runtimeDirectory = runtimeDirectory ?? fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("runtime", isDirectory: true)
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }

    func loadOrCreateEndpointIdentity() throws -> String {
        try prepareDirectory()
        let url = endpointIdentityURL
        if fileManager.fileExists(atPath: url.path) {
            let value = try String(contentsOf: url, encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard Self.isValidOpaqueIdentity(value) else { throw ManagedMCPRuntimeError.invalidEndpointIdentity }
            try setPrivatePermissions(url)
            return value
        }

        let value = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        guard Self.isValidOpaqueIdentity(value) else { throw ManagedMCPRuntimeError.invalidEndpointIdentity }
        try writePrivate(value.data(using: .utf8)!, to: url)
        return value
    }

    func materialize(
        configuration: DesktopConfiguration,
        deviceId: String,
        workspaceId: String,
        repositoryId: String?,
        activeGoalRef: String?,
        authorityRevision: Int,
        repositoryBindings: [ManagedMCPRepositoryBinding] = [],
        provider: OAuthProviderMetadata? = nil,
        capabilityPolicyV2: CapabilityPolicyV2Snapshot? = nil,
        now: Date = Date(),
    ) throws -> ManagedMCPRuntimeConfiguration {
        guard !configuration.roots.isEmpty,
              !deviceId.isEmpty,
              !workspaceId.isEmpty,
              authorityRevision >= 1,
              let controlPlaneURL = URL(string: configuration.cloudBaseURL),
              controlPlaneURL.scheme?.lowercased() == "https",
              controlPlaneURL.host != nil,
              let controlPlaneComponents = URLComponents(url: controlPlaneURL, resolvingAgainstBaseURL: false),
              controlPlaneComponents.user == nil,
              controlPlaneComponents.password == nil,
              controlPlaneComponents.query == nil,
              controlPlaneComponents.fragment == nil,
              controlPlaneComponents.path.isEmpty || controlPlaneComponents.path == "/" else {
            throw ManagedMCPRuntimeError.invalidManagedBinding
        }
        var canonicalControlPlaneComponents = URLComponents()
        canonicalControlPlaneComponents.scheme = "https"
        canonicalControlPlaneComponents.host = controlPlaneURL.host?.lowercased()
        canonicalControlPlaneComponents.port = controlPlaneURL.port
        guard let canonicalControlPlaneURL = canonicalControlPlaneComponents.url else {
            throw ManagedMCPRuntimeError.invalidManagedBinding
        }

        let pluginAuth = try resolvedPluginAuth(
            configuration: configuration,
            provider: provider,
        )

        let bindings = repositoryBindings
        guard !bindings.isEmpty,
              Set(bindings.map(\.repositoryId)).count == bindings.count,
              Set(bindings.map { $0.root.alias }).count == bindings.count,
              bindings.filter({ $0.root.alias == "planloop" }).count == 1,
              bindings.allSatisfy({ binding in
                  configuration.roots.contains(binding.root) &&
                  !binding.repositoryId.isEmpty &&
                  UUID(uuidString: binding.deviceRepositoryLocationId) != nil &&
                  Self.parseTimestamp(binding.deviceRepositoryObservedAt) != nil &&
                  binding.locationRevision >= 1 &&
                  binding.registryRevision >= 1 &&
                  binding.canonicalRepoPathHash.count == 64
              }) else {
            throw ManagedMCPRuntimeError.invalidManagedBinding
        }

        let endpointIdentity = try loadOrCreateEndpointIdentity()
        if let capabilityPolicyV2 {
            try capabilityPolicyV2.validate(now: now)
        }
        var mappings: [ManagedDeviceRepoMapping] = []
        var approvals: [ManagedLocalRootApproval] = []
        var canonicalPaths = Set<String>()
        var filesystemIdentities = Set<String>()
        for binding in bindings {
            let rootURL = URL(fileURLWithPath: binding.root.path).standardizedFileURL.resolvingSymlinksInPath()
            guard !rootURL.path.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else {
                throw ManagedMCPRuntimeError.invalidManagedBinding
            }
            var isDirectory: ObjCBool = false
            guard fileManager.fileExists(atPath: rootURL.path, isDirectory: &isDirectory), isDirectory.boolValue else {
                throw ManagedMCPRuntimeError.invalidManagedBinding
            }
            let rootPath = rootURL.path
            let rootAttributes = try fileManager.attributesOfItem(atPath: rootPath)
            guard let filesystemDevice = rootAttributes[.systemNumber] as? NSNumber,
                  let filesystemInode = rootAttributes[.systemFileNumber] as? NSNumber,
                  filesystemDevice.uint64Value > 0,
                  filesystemInode.uint64Value > 0 else {
                throw ManagedMCPRuntimeError.invalidManagedBinding
            }
            let filesystemIdentity = "\(filesystemDevice.stringValue):\(filesystemInode.stringValue)"
            guard canonicalPaths.insert(rootPath).inserted,
                  filesystemIdentities.insert(filesystemIdentity).inserted else {
                throw ManagedMCPRuntimeError.invalidManagedBinding
            }
            guard Self.pathDigest(rootPath) == binding.canonicalRepoPathHash else {
                throw ManagedMCPRuntimeError.invalidManagedBinding
            }
            let updatedAt = try preservedUpdatedAt(
                deviceId: deviceId,
                workspaceId: workspaceId,
                repositoryId: binding.repositoryId,
                alias: binding.root.alias,
                absolutePath: rootPath,
            ) ?? Self.iso8601(now)
            guard let canonicalUpdatedAt = Self.canonicalISO8601(updatedAt) else {
                throw ManagedMCPRuntimeError.invalidManagedBinding
            }
            let mapping = ManagedDeviceRepoMapping(
                deviceId: deviceId,
                workspaceId: workspaceId,
                logicalRepoId: binding.repositoryId,
                alias: binding.root.alias,
                absolutePath: rootPath,
                canonicalRepoPathHash: binding.canonicalRepoPathHash,
                locationRevision: binding.locationRevision,
                registryRevision: binding.registryRevision,
                filesystemDeviceId: filesystemDevice.stringValue,
                filesystemInode: filesystemInode.stringValue,
                status: "ACTIVE",
                updatedAt: canonicalUpdatedAt,
            )
            let fingerprint = Self.mappingFingerprint(mapping)
            let approvedAt = try preservedApprovalDate(fingerprint: fingerprint) ?? Self.iso8601(now)
            mappings.append(mapping)
            approvals.append(ManagedLocalRootApproval(
                deviceId: deviceId,
                workspaceId: workspaceId,
                logicalRepoId: binding.repositoryId,
                alias: binding.root.alias,
                mappingFingerprint: fingerprint,
                mappingUpdatedAt: canonicalUpdatedAt,
                approvedAt: approvedAt,
                approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
                approvalStatus: "APPROVED",
            ))
        }

        try writePrivate(try JSONEncoder().encode(ManagedDeviceRepoMappings(schemaVersion: 1, mappings: mappings)), to: mappingsURL)
        try writePrivate(try JSONEncoder().encode(ManagedLocalRootApprovals(schemaVersion: 1, approvals: approvals)), to: approvalsURL)
        try writePrivate(try JSONEncoder().encode(ManagedMCPRuntimeDescriptor(
            schemaVersion: 1,
            accessExchangeMode: false,
            requireRepoProvenance: true,
            pluginAuthMode: pluginAuth.mode,
            pluginPublicOrigin: pluginAuth.publicOrigin,
            pluginOAuthIssuer: pluginAuth.oauthIssuer,
            pluginOAuthScopes: pluginAuth.oauthScopes,
            capabilityPolicyV2: capabilityPolicyV2,
            controlPlaneURL: canonicalControlPlaneURL.absoluteString,
            endpointIdentityFile: endpointIdentityURL.path,
            mappingsFile: mappingsURL.path,
            approvalsFile: approvalsURL.path,
            port: DesktopConfiguration.managedMCPPort,
        )), to: descriptorURL)

        let selected = repositoryId.flatMap { id in bindings.first(where: { $0.repositoryId == id }) }

        return ManagedMCPRuntimeConfiguration(
            endpointIdentity: endpointIdentity,
            endpointIdentityURL: endpointIdentityURL,
            mappingsURL: mappingsURL,
            approvalsURL: approvalsURL,
            googleAccountBindingURL: googleAccountBindingURL,
            descriptorURL: descriptorURL,
            rootAlias: selected?.root.alias ?? (bindings.count == 1 ? bindings[0].root.alias : ""),
            rootPath: selected.map { URL(fileURLWithPath: $0.root.path).standardizedFileURL.resolvingSymlinksInPath().path } ?? (bindings.count == 1 ? URL(fileURLWithPath: bindings[0].root.path).standardizedFileURL.resolvingSymlinksInPath().path : ""),
            port: DesktopConfiguration.managedMCPPort,
            controlPlaneURL: canonicalControlPlaneURL,
            pluginAuthMode: pluginAuth.mode,
            pluginPublicOrigin: pluginAuth.publicOrigin,
            pluginOAuthIssuer: pluginAuth.oauthIssuer,
            pluginOAuthScopes: pluginAuth.oauthScopes,
            capabilityPolicyV2: capabilityPolicyV2,
        )
    }

    private func resolvedPluginAuth(
        configuration: DesktopConfiguration,
        provider: OAuthProviderMetadata?,
    ) throws -> ManagedMCPPluginAuthConfiguration {
        if let provider {
            return try ManagedMCPPluginAuthConfiguration(
                provider: provider,
                tunnelHostname: configuration.tunnelHostname,
            )
        }
        guard fileManager.fileExists(atPath: descriptorURL.path),
              let data = try? Data(contentsOf: descriptorURL),
              let descriptor = try? JSONDecoder().decode(ManagedMCPRuntimeDescriptor.self, from: data),
              let mode = descriptor.pluginAuthMode,
              let publicOrigin = descriptor.pluginPublicOrigin,
              let issuer = descriptor.pluginOAuthIssuer,
              let scopes = descriptor.pluginOAuthScopes else {
            throw ManagedMCPRuntimeError.invalidManagedBinding
        }
        return try ManagedMCPPluginAuthConfiguration(
            mode: mode,
            publicOrigin: publicOrigin,
            oauthIssuer: issuer,
            oauthScopes: scopes,
        )
    }

    private var endpointIdentityURL: URL { runtimeDirectory.appendingPathComponent("endpoint-identity") }
    private var mappingsURL: URL { runtimeDirectory.appendingPathComponent("device-repo-mappings.json") }
    private var approvalsURL: URL { runtimeDirectory.appendingPathComponent("local-root-approvals.json") }
    private var googleAccountBindingURL: URL { runtimeDirectory.appendingPathComponent("google-account-binding.json") }
    private var descriptorURL: URL { runtimeDirectory.appendingPathComponent("managed-mcp-runtime.json") }

    private func prepareDirectory() throws {
        try fileManager.createDirectory(at: runtimeDirectory, withIntermediateDirectories: true)
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: runtimeDirectory.path)
    }

    private func preservedUpdatedAt(
        deviceId: String,
        workspaceId: String,
        repositoryId: String,
        alias: String,
        absolutePath: String,
    ) throws -> String? {
        guard fileManager.fileExists(atPath: mappingsURL.path) else { return nil }
        let existing = try JSONDecoder().decode(ManagedDeviceRepoMappings.self, from: Data(contentsOf: mappingsURL))
        return existing.mappings.first {
            $0.deviceId == deviceId &&
            $0.workspaceId == workspaceId &&
            $0.logicalRepoId == repositoryId &&
            $0.alias == alias &&
            URL(fileURLWithPath: $0.absolutePath).standardizedFileURL.path == absolutePath &&
            $0.status == "ACTIVE"
        }?.updatedAt
    }

    private func preservedApprovalDate(fingerprint: String) throws -> String? {
        guard fileManager.fileExists(atPath: approvalsURL.path) else { return nil }
        let existing = try JSONDecoder().decode(ManagedLocalRootApprovals.self, from: Data(contentsOf: approvalsURL))
        return existing.approvals.first {
            $0.mappingFingerprint == fingerprint && $0.approvalStatus == "APPROVED"
        }?.approvedAt
    }

    private func writePrivate(_ data: Data, to url: URL) throws {
        try prepareDirectory()
        try data.write(to: url, options: .atomic)
        try setPrivatePermissions(url)
    }

    private func setPrivatePermissions(_ url: URL) throws {
        try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    private static func isValidOpaqueIdentity(_ value: String) -> Bool {
        let range = NSRange(value.startIndex..<value.endIndex, in: value)
        return endpointIdentityPattern.firstMatch(in: value, options: [], range: range) != nil
    }

    private static func iso8601(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withDashSeparatorInDate, .withColonSeparatorInTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    private static func canonicalISO8601(_ value: String) -> String? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withDashSeparatorInDate, .withColonSeparatorInTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) {
            return iso8601(date)
        }

        formatter.formatOptions = [.withInternetDateTime, .withDashSeparatorInDate, .withColonSeparatorInTime]
        guard let date = formatter.date(from: value) else { return nil }
        return iso8601(date)
    }

    private static func mappingFingerprint(_ mapping: ManagedDeviceRepoMapping) -> String {
        mappingFingerprintVector(
            deviceId: mapping.deviceId,
            workspaceId: mapping.workspaceId,
            logicalRepoId: mapping.logicalRepoId,
            alias: mapping.alias,
            absolutePath: mapping.absolutePath,
            mappingUpdatedAt: mapping.updatedAt,
            canonicalRepoPathHash: mapping.canonicalRepoPathHash,
            locationRevision: mapping.locationRevision,
            registryRevision: mapping.registryRevision,
            filesystemDeviceId: mapping.filesystemDeviceId,
            filesystemInode: mapping.filesystemInode,
        )
    }

    static func mappingFingerprintVector(
        deviceId: String,
        workspaceId: String,
        logicalRepoId: String,
        alias: String,
        absolutePath: String,
        mappingUpdatedAt: String,
        canonicalRepoPathHash: String,
        locationRevision: Int,
        registryRevision: Int,
        filesystemDeviceId: String,
        filesystemInode: String,
    ) -> String {
        let value = "{\"deviceId\":\(jsonString(deviceId)),\"workspaceId\":\(jsonString(workspaceId)),\"logicalRepoId\":\(jsonString(logicalRepoId)),\"alias\":\(jsonString(alias)),\"absolutePath\":\(jsonString(URL(fileURLWithPath: absolutePath).standardizedFileURL.path)),\"mappingUpdatedAt\":\(jsonString(mappingUpdatedAt)),\"canonicalRepoPathHash\":\(jsonString(canonicalRepoPathHash)),\"locationRevision\":\(locationRevision),\"registryRevision\":\(registryRevision),\"filesystemDeviceId\":\(jsonString(filesystemDeviceId)),\"filesystemInode\":\(jsonString(filesystemInode))}"
        let digest = SHA256.hash(data: Data(value.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private static func pathDigest(_ path: String) -> String {
        SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func jsonString(_ value: String) -> String {
        let encoded = String(decoding: try! JSONEncoder().encode(value), as: UTF8.self)
        return encoded.replacingOccurrences(of: "\\/", with: "/")
    }
}

private struct ManagedDeviceRepoMappings: Codable {
    let schemaVersion: Int
    let mappings: [ManagedDeviceRepoMapping]
}

private struct ManagedDeviceRepoMapping: Codable {
    let deviceId: String
    let workspaceId: String
    let logicalRepoId: String
    let alias: String
    let absolutePath: String
    let canonicalRepoPathHash: String
    let locationRevision: Int
    let registryRevision: Int
    let filesystemDeviceId: String
    let filesystemInode: String
    let status: String
    let updatedAt: String
}

private struct ManagedLocalRootApprovals: Codable {
    let schemaVersion: Int
    let approvals: [ManagedLocalRootApproval]
}

private struct ManagedLocalRootApproval: Codable {
    let deviceId: String
    let workspaceId: String
    let logicalRepoId: String
    let alias: String
    let mappingFingerprint: String
    let mappingUpdatedAt: String
    let approvedAt: String
    let approvalSource: String
    let approvalStatus: String
}

private struct ManagedMCPRuntimeDescriptor: Codable {
    let schemaVersion: Int
    let accessExchangeMode: Bool
    let requireRepoProvenance: Bool
    let pluginAuthMode: String?
    let pluginPublicOrigin: String?
    let pluginOAuthIssuer: String?
    let pluginOAuthScopes: [String]?
    let capabilityPolicyV2: CapabilityPolicyV2Snapshot?
    let controlPlaneURL: String
    let endpointIdentityFile: String
    let mappingsFile: String
    let approvalsFile: String
    let port: Int
}

enum ManagedMCPRuntimeError: LocalizedError, Equatable {
    case invalidEndpointIdentity
    case invalidManagedBinding

    var errorDescription: String? {
        switch self {
        case .invalidEndpointIdentity: return "managed MCP endpoint identity 格式無效"
        case .invalidManagedBinding: return "managed MCP 必須綁定唯一且存在的本地 repository"
        }
    }
}
