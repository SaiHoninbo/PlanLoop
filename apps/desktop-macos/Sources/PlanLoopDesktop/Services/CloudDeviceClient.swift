import Foundation
import os

struct CloudDeviceClientTraceEvent: Equatable, Sendable {
    let stage: String
    let detail: String
}

protocol CloudDeviceClientTraceConfigurable: AnyObject {
    func setTraceHandler(_ handler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?)
}

struct OAuthProviderMetadata {
    let providerBindingId: String
    let authorizationIssuer: String
    let canonicalAudience: String
    let authorizationEndpoint: URL
    let tokenEndpoint: URL
    let clientId: String
    let scopes: [String]
    let pkceMethod: String
    let redirectUri: String
}

struct OAuthProviderDiscoveryResponse {
    let organizationId: String
    let organizationSlug: String
    let providers: [OAuthProviderMetadata]
}

private struct OAuthProviderDiscoveryWireResponse: Decodable {
    let organizationId: String
    let organizationSlug: String
    let providers: [OAuthProviderWireMetadata]
}

private struct OAuthProviderWireMetadata: Decodable {
    let providerBindingId: String
    let authorizationIssuer: String
    let canonicalAudience: String
    let authorizationEndpoint: String
    let tokenEndpoint: String
    let clientId: String
    let scopes: [String]
    let pkceMethod: String
    let redirectUri: String
}

struct EnrollmentChallengeResponse: Decodable {
    let challengeId: String
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let nonce: String
    let expiresAt: String
}

struct EnrollmentResponse: Decodable {
    let requestId: String
    let deviceId: String
    let status: String
}

struct EnrollmentApprovalResponse: Decodable {
    let requestId: String
    let deviceId: String
    let status: String
}

struct EnrollmentStatusResponse: Decodable {
    let requestId: String
    let deviceId: String
    let requestStatus: String
    let deviceStatus: String
}

struct ControlSessionResponse: Decodable {
    let sessionId: String
    let workspaceId: String
    let deviceId: String
    let projectRef: String
    let repositoryId: String?
    let activeGoalRef: String?
    let authorityRevision: Int
    let status: String
}

struct EndpointRegistrationResponse: Decodable {
    let deviceId: String
    let endpointIdentity: String
    let status: String
    let revokedAt: Double?
}

struct HeartbeatResponse: Decodable {
    let deviceId: String
    let receivedAt: Double
}

struct DesktopLeaseResponse: Decodable {
    let deviceId: String
    let membershipId: String
    let acquiredAt: String
    let expiresAt: String
}

struct DeviceRepositoryDeclarationResponse: Decodable {
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let logicalRepositoryId: String
    let canonicalAlias: String
    let synonyms: [String]
    let displayName: String
    let normalizedRemoteIdentity: String
    let defaultBranch: String
    let canonicalRepoPathHash: String
    let locationRevision: Int
    let registryRevision: Int
}

private struct DiscoveryDynamicCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int? = nil
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

private func rejectUnknownDiscoveryKeys(_ decoder: Decoder, allowed: Set<String>) throws {
    let container = try decoder.container(keyedBy: DiscoveryDynamicCodingKey.self)
    guard container.allKeys.allSatisfy({ allowed.contains($0.stringValue) }) else {
        throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "unknown repository discovery field"))
    }
}

struct DeviceRepositoryDiscoveryLocation: Decodable {
    let workspaceId: String
    let deviceId: String
    let canonicalRepoPathHash: String
    let locationRevision: Int

    init(workspaceId: String, deviceId: String, canonicalRepoPathHash: String, locationRevision: Int) {
        self.workspaceId = workspaceId
        self.deviceId = deviceId
        self.canonicalRepoPathHash = canonicalRepoPathHash
        self.locationRevision = locationRevision
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case workspaceId, deviceId, canonicalRepoPathHash, locationRevision }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        canonicalRepoPathHash = try value.decode(String.self, forKey: .canonicalRepoPathHash)
        locationRevision = try value.decode(Int.self, forKey: .locationRevision)
    }
}

struct DeviceRepositoryDiscoveryEntry: Decodable {
    let logicalRepositoryId: String
    let canonicalAlias: String
    let synonyms: [String]
    let displayName: String
    let normalizedRemoteIdentity: String
    let defaultBranch: String
    let location: DeviceRepositoryDiscoveryLocation

    init(logicalRepositoryId: String, canonicalAlias: String, synonyms: [String], displayName: String, normalizedRemoteIdentity: String, defaultBranch: String, location: DeviceRepositoryDiscoveryLocation) {
        self.logicalRepositoryId = logicalRepositoryId
        self.canonicalAlias = canonicalAlias
        self.synonyms = synonyms
        self.displayName = displayName
        self.normalizedRemoteIdentity = normalizedRemoteIdentity
        self.defaultBranch = defaultBranch
        self.location = location
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case logicalRepositoryId, canonicalAlias, synonyms, displayName, normalizedRemoteIdentity, defaultBranch, location }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        logicalRepositoryId = try value.decode(String.self, forKey: .logicalRepositoryId)
        canonicalAlias = try value.decode(String.self, forKey: .canonicalAlias)
        synonyms = try value.decode([String].self, forKey: .synonyms)
        displayName = try value.decode(String.self, forKey: .displayName)
        normalizedRemoteIdentity = try value.decode(String.self, forKey: .normalizedRemoteIdentity)
        defaultBranch = try value.decode(String.self, forKey: .defaultBranch)
        location = try value.decode(DeviceRepositoryDiscoveryLocation.self, forKey: .location)
    }
}

struct DeviceRepositoryDiscoveryAuthority: Decodable {
    let authorityVersion: Int
    let authorityKind: String
    let authorityId: String
    let workspaceId: String
    let deviceId: String
    let membershipId: String
    let projectionDigest: String
    let scope: [String]
    let authorityRevision: Int
    let issuedAt: String
    let expiresAt: String

    init(authorityVersion: Int, authorityKind: String, authorityId: String, workspaceId: String, deviceId: String, membershipId: String, projectionDigest: String, scope: [String], authorityRevision: Int, issuedAt: String, expiresAt: String) {
        self.authorityVersion = authorityVersion
        self.authorityKind = authorityKind
        self.authorityId = authorityId
        self.workspaceId = workspaceId
        self.deviceId = deviceId
        self.membershipId = membershipId
        self.projectionDigest = projectionDigest
        self.scope = scope
        self.authorityRevision = authorityRevision
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case authorityVersion, authorityKind, authorityId, workspaceId, deviceId, membershipId, projectionDigest, scope, authorityRevision, issuedAt, expiresAt }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        authorityVersion = try value.decode(Int.self, forKey: .authorityVersion)
        authorityKind = try value.decode(String.self, forKey: .authorityKind)
        authorityId = try value.decode(String.self, forKey: .authorityId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        membershipId = try value.decode(String.self, forKey: .membershipId)
        projectionDigest = try value.decode(String.self, forKey: .projectionDigest)
        scope = try value.decode([String].self, forKey: .scope)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        issuedAt = try value.decode(String.self, forKey: .issuedAt)
        expiresAt = try value.decode(String.self, forKey: .expiresAt)
    }
}

struct DeviceRepositoryDiscoveryProjection: Decodable {
    let projectionVersion: Int
    let workspaceId: String
    let deviceId: String
    let membershipId: String
    let registryRevision: Int
    let projectionDigest: String
    let issuedAt: String
    let expiresAt: String
    let repositories: [DeviceRepositoryDiscoveryEntry]

    init(projectionVersion: Int, workspaceId: String, deviceId: String, membershipId: String, registryRevision: Int, projectionDigest: String, issuedAt: String, expiresAt: String, repositories: [DeviceRepositoryDiscoveryEntry]) {
        self.projectionVersion = projectionVersion
        self.workspaceId = workspaceId
        self.deviceId = deviceId
        self.membershipId = membershipId
        self.registryRevision = registryRevision
        self.projectionDigest = projectionDigest
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.repositories = repositories
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case projectionVersion, workspaceId, deviceId, membershipId, registryRevision, projectionDigest, issuedAt, expiresAt, repositories }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        projectionVersion = try value.decode(Int.self, forKey: .projectionVersion)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        membershipId = try value.decode(String.self, forKey: .membershipId)
        registryRevision = try value.decode(Int.self, forKey: .registryRevision)
        projectionDigest = try value.decode(String.self, forKey: .projectionDigest)
        issuedAt = try value.decode(String.self, forKey: .issuedAt)
        expiresAt = try value.decode(String.self, forKey: .expiresAt)
        repositories = try value.decode([DeviceRepositoryDiscoveryEntry].self, forKey: .repositories)
    }
}

struct DeviceRepositoryDiscoveryResponse: Decodable {
    let authority: DeviceRepositoryDiscoveryAuthority
    let projection: DeviceRepositoryDiscoveryProjection

    init(authority: DeviceRepositoryDiscoveryAuthority, projection: DeviceRepositoryDiscoveryProjection) {
        self.authority = authority
        self.projection = projection
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case authority, projection }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        authority = try value.decode(DeviceRepositoryDiscoveryAuthority.self, forKey: .authority)
        projection = try value.decode(DeviceRepositoryDiscoveryProjection.self, forKey: .projection)
    }
}

struct DeviceRepositoryBindingResponse: Decodable {
    let authorityVersion: Int
    let authorityKind: String
    let bindingId: String
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let repositoryId: String
    let canonicalAlias: String
    let locationRevision: Int
    let registryRevision: Int
    let authorityRevision: Int
    let issuedAt: String
    let expiresAt: String
}

enum CloudDeviceClientError: LocalizedError {
    case invalidResponse
    case rejected(Int)
    case rejectedWithCode(Int, String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Cloud 回應格式無效"
        case .rejected(let status): return "Cloud request 被拒絕（HTTP \(status)）"
        case .rejectedWithCode(let status, let code): return "Cloud request 被拒絕（HTTP \(status)，\(code)）"
        }
    }

    var statusCode: Int? {
        switch self {
        case .invalidResponse: return nil
        case .rejected(let status), .rejectedWithCode(let status, _): return status
        }
    }

    var cloudErrorCode: String? {
        guard case .rejectedWithCode(_, let code) = self else { return nil }
        return code
    }

    var isActiveDeviceReenrollmentForbidden: Bool {
        statusCode == 409 && cloudErrorCode == "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN"
    }

    var isDesktopConcurrencyLimitReached: Bool {
        statusCode == 409 && cloudErrorCode == "DESKTOP_CONCURRENCY_LIMIT_REACHED"
    }
}

private enum CloudRequestOperation {
    case enrollmentChallenge
    case enrollmentSubmission
    case enrollmentStatus
    case enrollmentApproval
    case controlSession
    case endpointRegistration
    case desktopLeaseAcquire
    case desktopLeaseRelease
    case repositoryDeclaration
    case repositoryDiscovery
    case repositoryBinding

    var name: String {
        switch self {
        case .enrollmentChallenge: return "enrollmentChallenge"
        case .enrollmentSubmission: return "enrollmentSubmission"
        case .enrollmentStatus: return "enrollmentStatus"
        case .enrollmentApproval: return "enrollmentApproval"
        case .controlSession: return "controlSession"
        case .endpointRegistration: return "endpointRegistration"
        case .desktopLeaseAcquire: return "desktopLeaseAcquire"
        case .desktopLeaseRelease: return "desktopLeaseRelease"
        case .repositoryDeclaration: return "repositoryDeclaration"
        case .repositoryDiscovery: return "repositoryDiscovery"
        case .repositoryBinding: return "repositoryBinding"
        }
    }

    var routeTemplate: String {
        switch self {
        case .enrollmentChallenge: return "/v1/devices/enrollment-challenges"
        case .enrollmentSubmission: return "/v1/devices/enrollment"
        case .enrollmentStatus, .enrollmentApproval: return "/v1/devices/enrollment-requests/:requestId"
        case .controlSession: return "/v1/control-sessions"
        case .endpointRegistration: return "/v1/devices/:deviceId/endpoint"
        case .desktopLeaseAcquire: return "/v1/devices/:deviceId/desktop-lease"
        case .desktopLeaseRelease: return "/v1/devices/:deviceId/desktop-lease"
        case .repositoryDeclaration: return "/v1/repositories/declarations"
        case .repositoryDiscovery: return "/v1/repositories/discovery"
        case .repositoryBinding: return "/v1/repositories/bind"
        }
    }
}

private struct CloudErrorResponse: Decodable {
    let error: String
}

private final class CloudNoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void,
    ) {
        completionHandler(nil)
    }
}

final class CloudDeviceClient: CloudDeviceClientTraceConfigurable, @unchecked Sendable {
    private static let internalBetaRecoveryHeaderPath = "/private/tmp/planloop-g1-internal-beta-recovery/desktop-header"
    private let baseURL: URL
    private let session: URLSession
    private let noRedirectDelegate: CloudNoRedirectSessionDelegate?
    private let identity: any DeviceProofSigner
    private let recoveryHeader: String?
    private let logger = Logger(subsystem: "com.planloop.desktop", category: "cloud-device")
    private var traceHandler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?

    init(
        baseURL: URL,
        session: URLSession? = nil,
        identity: any DeviceProofSigner = DeviceIdentityStore(),
        recoveryHeader: String? = nil,
    ) {
        self.baseURL = baseURL
        if let session {
            self.session = session
            self.noRedirectDelegate = nil
        } else {
            let delegate = CloudNoRedirectSessionDelegate()
            self.noRedirectDelegate = delegate
            self.session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        }
        self.identity = identity
        self.recoveryHeader = recoveryHeader ?? Self.readInternalBetaRecoveryHeader()
    }

    func setTraceHandler(_ handler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?) {
        traceHandler = handler
    }

    func discoverProvider(organizationSlug: String) async throws -> OAuthProviderMetadata {
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/identity/providers/discovery"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(ProviderDiscoveryBody(organizationSlug: organizationSlug))
        let requestID = UUID().uuidString
        let startedAt = DispatchTime.now().uptimeNanoseconds
        trace(
            "providerDiscovery.request.created",
            detail: traceDetail(requestLocation(request), requestID: requestID, startedAt: startedAt),
        )
        let response: OAuthProviderDiscoveryWireResponse = try await execute(
            request,
            tracePrefix: "providerDiscovery",
            requestID: requestID,
            startedAt: startedAt,
        )
        guard let wireProvider = response.providers.first(where: { $0.pkceMethod == "S256" }),
              let provider = validatedProvider(wireProvider) else {
            trace(
                "providerDiscovery.response.contract.failed",
                detail: traceDetail("providers=\(response.providers.count)", requestID: requestID, startedAt: startedAt),
            )
            throw CloudDeviceClientError.invalidResponse
        }
        trace(
            "providerDiscovery.response.contract.validated",
            detail: traceDetail("providers=\(response.providers.count)", requestID: requestID, startedAt: startedAt),
        )
        trace(
            "providerDiscovery.decoded",
            detail: traceDetail(
                "providers=\(response.providers.count) pkceS256=\(provider.pkceMethod == "S256")",
                requestID: requestID,
                startedAt: startedAt,
            ),
        )
        return provider
    }

    func requestEnrollmentChallenge(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> EnrollmentChallengeResponse {
        let request = try makeEnrollmentChallengeRequest(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        )
        return try await execute(request, operation: .enrollmentChallenge)
    }

    func enroll(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) async throws -> EnrollmentResponse {
        let request: URLRequest
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            request = try await makeEnrollmentRequestAsync(
                accessToken: accessToken,
                deviceId: deviceId,
                organizationId: organizationId,
                workspaceId: workspaceId,
                membershipId: membershipId,
                idempotencyKey: idempotencyKey,
                challengeId: challengeId,
                nonce: nonce,
                issuedAt: issuedAt,
                identity: asyncIdentity,
            )
        } else {
            request = try makeEnrollmentRequest(
                accessToken: accessToken,
                deviceId: deviceId,
                organizationId: organizationId,
                workspaceId: workspaceId,
                membershipId: membershipId,
                idempotencyKey: idempotencyKey,
                challengeId: challengeId,
                nonce: nonce,
                issuedAt: issuedAt,
            )
        }
        return try await execute(request, operation: .enrollmentSubmission)
    }

    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse {
        let request = enrollmentStatusRequest(accessToken: accessToken, requestId: requestId)
        return try await execute(request, operation: .enrollmentStatus)
    }

    func enrollmentStatusRequest(accessToken: String, requestId: String) -> URLRequest {
        bearerRequest(path: "v1/devices/enrollment-requests/\(requestId)", accessToken: accessToken)
    }

    func approveEnrollment(accessToken: String, requestId: String) async throws -> EnrollmentApprovalResponse {
        var request = bearerRequest(
            path: "v1/devices/enrollment-requests/\(requestId)/approve",
            accessToken: accessToken,
        )
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        return try await execute(request, operation: .enrollmentApproval)
    }

    func createControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
    ) async throws -> ControlSessionResponse {
        var request = bearerRequest(path: "v1/control-sessions", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(ControlSessionBody(
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
        ))
        return try await execute(request, operation: .controlSession)
    }

    func registerEndpoint(
        accessToken: String,
        deviceId: String,
        endpointIdentity: String,
    ) async throws -> EndpointRegistrationResponse {
        var request = bearerRequest(path: "v1/devices/\(deviceId)/endpoint", accessToken: accessToken)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(EndpointRegistrationBody(endpointIdentity: endpointIdentity))
        return try await execute(request, operation: .endpointRegistration)
    }

    func acquireDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> DesktopLeaseResponse {
        var request = bearerRequest(path: "v1/devices/\(deviceId)/desktop-lease", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(DesktopLeaseBody(
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        ))
        return try await execute(request, operation: .desktopLeaseAcquire)
    }

    func releaseDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws {
        var request = bearerRequest(path: "v1/devices/\(deviceId)/desktop-lease", accessToken: accessToken)
        request.httpMethod = "DELETE"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(DesktopLeaseBody(
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        ))
        let _: DesktopLeaseReleaseResponse = try await execute(request, operation: .desktopLeaseRelease)
    }

    func declareRepository(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        deviceId: String,
        logicalKey: String,
        displayName: String,
        canonicalAlias: String,
        synonyms: [String] = [],
        normalizedRemoteIdentity: String,
        defaultBranch: String,
        canonicalRepoPathHash: String,
        repositoryId: String? = nil,
        expectedRegistryRevision: Int? = nil,
        expectedLocationRevision: Int? = nil,
    ) async throws -> DeviceRepositoryDeclarationResponse {
        var request = bearerRequest(path: "v1/repositories/declarations", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(RepositoryDeclarationBody(
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            deviceId: deviceId,
            logicalKey: logicalKey,
            displayName: displayName,
            canonicalAlias: canonicalAlias,
            synonyms: synonyms,
            normalizedRemoteIdentity: normalizedRemoteIdentity,
            defaultBranch: defaultBranch,
            canonicalRepoPathHash: canonicalRepoPathHash,
            repositoryId: repositoryId,
            expectedRegistryRevision: expectedRegistryRevision,
            expectedLocationRevision: expectedLocationRevision,
        ))
        return try await execute(request, operation: .repositoryDeclaration)
    }

    func discoverDeclaredRepositories(accessToken: String, workspaceId: String, deviceId: String) async throws -> DeviceRepositoryDiscoveryResponse {
        guard var components = URLComponents(url: baseURL.appendingPathComponent("v1/repositories/discovery"), resolvingAgainstBaseURL: false) else { throw CloudDeviceClientError.invalidResponse }
        components.queryItems = [URLQueryItem(name: "workspaceId", value: workspaceId), URLQueryItem(name: "deviceId", value: deviceId)]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        return try await execute(request, operation: .repositoryDiscovery)
    }

    func bindDeclaredRepository(accessToken: String, input: RepositoryBindingBody) async throws -> DeviceRepositoryBindingResponse {
        var request = bearerRequest(path: "v1/repositories/bind", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(input)
        return try await execute(request, operation: .repositoryBinding)
    }

    func closeControlSession(accessToken: String, sessionId: String) async throws {
        var request = bearerRequest(path: "v1/control-sessions/\(sessionId)/close", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        let _: ControlSessionCloseResponse = try await execute(request)
    }

    func makeHeartbeatRequest(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) throws -> URLRequest {
        let bytes = ProviderContractV11.heartbeatBytes(
            organizationId: organizationId,
            deviceId: deviceId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        )
        let body = HeartbeatBody(
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
            deviceKeySignature: try identity.sign(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/\(deviceId)/heartbeat"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func sendHeartbeat(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) async throws -> HeartbeatResponse {
        let request: URLRequest
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            request = try await makeHeartbeatRequestAsync(
                deviceId: deviceId,
                organizationId: organizationId,
                issuedAt: issuedAt,
                nonce: nonce,
                status: status,
                runtimeVersion: runtimeVersion,
                identity: asyncIdentity,
            )
        } else {
            request = try makeHeartbeatRequest(
                deviceId: deviceId,
                organizationId: organizationId,
                issuedAt: issuedAt,
                nonce: nonce,
                status: status,
                runtimeVersion: runtimeVersion,
            )
        }
        return try await sendHeartbeat(request: request)
    }

    func makeHeartbeatRequestAsync(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
        identity: any AsyncDeviceProofSigner,
    ) async throws -> URLRequest {
        let bytes = ProviderContractV11.heartbeatBytes(
            organizationId: organizationId,
            deviceId: deviceId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        )
        let body = HeartbeatBody(
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
            deviceKeySignature: try await identity.signAsync(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/\(deviceId)/heartbeat"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func makeEnrollmentChallengeRequest(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) throws -> URLRequest {
        var request = bearerRequest(path: "v1/devices/enrollment-challenges", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let recoveryHeader {
            request.setValue(recoveryHeader, forHTTPHeaderField: "X-PlanLoop-Internal-Beta-Recovery")
        }
        request.httpBody = try JSONEncoder().encode(EnrollmentChallengeBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        ))
        return request
    }

    func makeEnrollmentRequest(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) throws -> URLRequest {
        let bytes = ProviderContractV11.deviceProofBytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            deviceId: deviceId,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        let body = EnrollmentBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
            publicKeyPem: try identity.publicKeyPEM(),
            deviceKeySignature: try identity.sign(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/enrollment"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func makeEnrollmentRequestAsync(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
        identity: any AsyncDeviceProofSigner,
    ) async throws -> URLRequest {
        let bytes = ProviderContractV11.deviceProofBytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            deviceId: deviceId,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        let body = EnrollmentBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
            publicKeyPem: try await identity.publicKeyPEMAsync(),
            deviceKeySignature: try await identity.signAsync(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/enrollment"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func sendHeartbeat(request: URLRequest) async throws -> HeartbeatResponse {
        let (data, response) = try await session.data(for: request)
        try validate(response, data: data)
        return try JSONDecoder().decode(HeartbeatResponse.self, from: data)
    }

    func enroll(request: URLRequest) async throws -> EnrollmentResponse {
        let (data, response) = try await session.data(for: request)
        try validate(response, data: data)
        return try JSONDecoder().decode(EnrollmentResponse.self, from: data)
    }

    private func validate(_ response: URLResponse, data: Data = Data()) throws {
        guard let http = response as? HTTPURLResponse else { throw CloudDeviceClientError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else { throw CloudDeviceClientError.rejectedWithCode(http.statusCode, cloudErrorCode(from: data)) }
    }

    private func execute<Response: Decodable>(
        _ request: URLRequest,
        operation: CloudRequestOperation? = nil,
        tracePrefix: String? = nil,
        requestID: String? = nil,
        startedAt: UInt64? = nil,
    ) async throws -> Response {
        if let tracePrefix {
            trace(
                "\(tracePrefix).request.started",
                detail: traceDetail(requestLocation(request), requestID: requestID, startedAt: startedAt),
            )
        }
        do {
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? -1
            if let tracePrefix {
                trace(
                    "\(tracePrefix).response.received",
                    detail: traceDetail("status=\(status)", requestID: requestID, startedAt: startedAt),
                )
            }
            if tracePrefix == "providerDiscovery",
               let httpResponse = response as? HTTPURLResponse,
               !(200..<300).contains(httpResponse.statusCode) {
                trace(
                    "providerDiscovery.response.status.rejected",
                    detail: traceDetail("status=\(httpResponse.statusCode)", requestID: requestID, startedAt: startedAt),
                )
            }
            if let operation, let httpResponse = response as? HTTPURLResponse, !(200..<300).contains(httpResponse.statusCode) {
                trace(
                    "cloud.request.rejected",
                    detail: "operation=\(operation.name) method=\(request.httpMethod ?? "GET") route=\(operation.routeTemplate) status=\(httpResponse.statusCode) error=\(cloudErrorCode(from: data))",
                )
            }
            if tracePrefix == "providerDiscovery",
               let httpResponse = response as? HTTPURLResponse,
               (200..<300).contains(httpResponse.statusCode) {
                trace(
                    "providerDiscovery.response.status.accepted",
                    detail: traceDetail("status=\(httpResponse.statusCode)", requestID: requestID, startedAt: startedAt),
                )
            }
            guard response.url?.scheme?.lowercased() == request.url?.scheme?.lowercased(),
                  response.url?.host?.lowercased() == request.url?.host?.lowercased(),
                  response.url?.port == request.url?.port,
                  response.url?.path == request.url?.path else {
                throw CloudDeviceClientError.invalidResponse
            }
            try validate(response, data: data)
            do {
                let decoded = try JSONDecoder().decode(Response.self, from: data)
                if tracePrefix == "providerDiscovery" {
                    trace(
                        "providerDiscovery.response.body.decoded",
                        detail: traceDetail("bytes=\(data.count)", requestID: requestID, startedAt: startedAt),
                    )
                }
                return decoded
            } catch {
                if let tracePrefix {
                    trace(
                        "\(tracePrefix == "providerDiscovery" ? "providerDiscovery.response.decode.failed" : "\(tracePrefix).decode.failed")",
                        detail: traceDetail(
                            "errorType=\(String(reflecting: type(of: error)))",
                            requestID: requestID,
                            startedAt: startedAt,
                        ),
                    )
                }
                throw CloudDeviceClientError.invalidResponse
            }
        } catch {
            if let tracePrefix, !(error is CloudDeviceClientError) {
                trace(
                    "\(tracePrefix).request.failed",
                    detail: traceDetail(
                        "errorType=\(String(reflecting: type(of: error)))",
                        requestID: requestID,
                        startedAt: startedAt,
                    ),
                )
            }
            throw error
        }
    }

    private func trace(_ stage: String, detail: String) {
        let event = CloudDeviceClientTraceEvent(stage: stage, detail: detail)
        traceHandler?(event)
        logger.info("stage=\(stage, privacy: .public) detail=\(detail, privacy: .public)")
    }

    private func validatedProvider(_ wire: OAuthProviderWireMetadata) -> OAuthProviderMetadata? {
        let providerBindingId = wire.providerBindingId.trimmingCharacters(in: .whitespacesAndNewlines)
        let authorizationIssuer = wire.authorizationIssuer.trimmingCharacters(in: .whitespacesAndNewlines)
        let canonicalAudience = wire.canonicalAudience.trimmingCharacters(in: .whitespacesAndNewlines)
        let clientId = wire.clientId.trimmingCharacters(in: .whitespacesAndNewlines)
        let scopes = wire.scopes.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }

        guard !providerBindingId.isEmpty,
              !authorizationIssuer.isEmpty,
              !canonicalAudience.isEmpty,
              !clientId.isEmpty,
              !scopes.isEmpty,
              scopes.allSatisfy({ !$0.isEmpty }),
              wire.pkceMethod == "S256",
              let authorizationEndpoint = validatedHTTPSURL(wire.authorizationEndpoint),
              let tokenEndpoint = validatedHTTPSURL(wire.tokenEndpoint),
              validCallbackURI(wire.redirectUri) else {
            return nil
        }

        return OAuthProviderMetadata(
            providerBindingId: providerBindingId,
            authorizationIssuer: authorizationIssuer,
            canonicalAudience: canonicalAudience,
            authorizationEndpoint: authorizationEndpoint,
            tokenEndpoint: tokenEndpoint,
            clientId: clientId,
            scopes: scopes,
            pkceMethod: wire.pkceMethod,
            redirectUri: wire.redirectUri,
        )
    }

    private func validatedHTTPSURL(_ value: String) -> URL? {
        guard let url = URL(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              url.user == nil,
              url.password == nil else {
            return nil
        }
        return url
    }

    private func validCallbackURI(_ value: String) -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.contains(where: { $0.isWhitespace }),
              let url = URL(string: trimmed),
              let scheme = url.scheme,
              !scheme.isEmpty else {
            return false
        }
        return true
    }

    private func cloudErrorCode(from data: Data) -> String {
        guard let response = try? JSONDecoder().decode(CloudErrorResponse.self, from: data),
              response.error.range(of: "^[A-Z0-9_]+$", options: .regularExpression) != nil else {
            return "UNPARSEABLE"
        }
        return response.error
    }

    private func requestLocation(_ request: URLRequest) -> String {
        let method = request.httpMethod ?? "GET"
        let host = request.url?.host ?? "-"
        let path = request.url?.path.isEmpty == false ? request.url?.path ?? "/" : "/"
        return "\(method) \(host)\(path)"
    }

    private func traceDetail(_ detail: String, requestID: String? = nil, startedAt: UInt64? = nil) -> String {
        guard let requestID, let startedAt else { return detail }
        let elapsedMilliseconds = (DispatchTime.now().uptimeNanoseconds - startedAt) / 1_000_000
        return "\(detail) requestId=\(requestID) elapsedMs=\(elapsedMilliseconds)"
    }

    private func bearerRequest(path: String, accessToken: String) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        return request
    }

    private static func readInternalBetaRecoveryHeader() -> String? {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: internalBetaRecoveryHeaderPath)),
              let value = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else {
            return nil
        }
        return value
    }
}

private struct ProviderDiscoveryBody: Encodable { let organizationSlug: String }

private struct EnrollmentChallengeBody: Encodable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
}

private struct EnrollmentBody: Encodable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let idempotencyKey: String
    let challengeId: String
    let nonce: String
    let issuedAt: String
    let publicKeyPem: String
    let deviceKeySignature: String
}

private struct DesktopLeaseBody: Encodable {
    let organizationId: String
    let workspaceId: String
    let membershipId: String
}

private struct RepositoryDeclarationBody: Encodable {
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let logicalKey: String
    let displayName: String
    let canonicalAlias: String
    let synonyms: [String]
    let normalizedRemoteIdentity: String
    let defaultBranch: String
    let canonicalRepoPathHash: String
    let repositoryId: String?
    let expectedRegistryRevision: Int?
    let expectedLocationRevision: Int?
}

struct RepositoryBindingBody: Encodable {
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let sessionId: String
    let repositoryId: String
    let expectedLocationRevision: Int
    let expectedRegistryRevision: Int
    let expectedAuthorityRevision: Int
}

private struct DesktopLeaseReleaseResponse: Decodable {
    let deviceId: String
    let released: Bool
}

private struct ControlSessionBody: Encodable {
    let deviceId: String
    let workspaceId: String
    let projectRef: String
}

private struct EndpointRegistrationBody: Encodable {
    let endpointIdentity: String
}

private struct ControlSessionCloseResponse: Decodable {
    let sessionId: String
    let status: String
}

private struct HeartbeatBody: Encodable {
    let organizationId: String
    let issuedAt: String
    let nonce: String
    let status: String
    let runtimeVersion: String
    let deviceKeySignature: String
}
