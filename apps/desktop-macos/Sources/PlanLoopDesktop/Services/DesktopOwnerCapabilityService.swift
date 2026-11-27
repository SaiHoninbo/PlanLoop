import Foundation

struct DesktopMaterialAuthorizationOwnerContext: Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
}

/// Immutable expectation fields Cloud uses to locate and bind one grant.
/// Mutable ledger fields remain Cloud-owned and are returned by read/consume.
struct DesktopMaterialAuthorizationExpectation: Equatable, Sendable {
    let approvalRef: String
    let goalId: String
    let operation: String
    let scopeDigest: String
    let targetDigest: String?
    let planDigest: String?
    let authorityRevision: Int

    init(grant: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant) {
        approvalRef = grant.approvalRef
        goalId = grant.goalId
        operation = grant.operation
        scopeDigest = grant.scopeDigest
        targetDigest = grant.targetDigest
        planDigest = grant.planDigest
        authorityRevision = grant.authorityRevision
    }

    init(
        approvalRef: String,
        goalId: String,
        operation: String,
        scopeDigest: String,
        targetDigest: String?,
        planDigest: String?,
        authorityRevision: Int,
    ) {
        self.approvalRef = approvalRef
        self.goalId = goalId
        self.operation = operation
        self.scopeDigest = scopeDigest
        self.targetDigest = targetDigest
        self.planDigest = planDigest
        self.authorityRevision = authorityRevision
    }
}

/// Dependency seam for the existing Cloud material-authorization read and
/// consume routes.
protocol DesktopMaterialAuthorizationCloudAPI: Sendable {
    /// The exact in-memory capability grant validated by the owner service.
    /// Implementations may use its token for Cloud authorization but must not
    /// persist it or expose it to the Companion wire protocol.
    func read(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant?

    func consume(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
        consumptionRef: String,
        consumedBy: String,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant
}

/// Desktop remains the authenticated Cloud owner and token custodian. The
/// service correlates each request with current binding, memory-only readonly
/// capability custody, and a fresh Cloud EXECUTION_GATE authority snapshot.
/// It does not authenticate a process running under the same macOS UID.
final class DesktopOwnerCapabilityService: @unchecked Sendable {
    typealias CurrentOwnerBinding = @Sendable () async -> DesktopCompanionOwnerBinding?
    typealias CurrentReadonlyCapabilityGrant = @Sendable () async -> DesktopReadonlyCapabilityGrant?
    typealias MaterialOperationRequester = @Sendable (
        OwnerCapabilityProtocolV1.RequestEnvelope,
        MaterialOperationProposal,
    ) async throws -> PendingMaterialOperationEvent
    typealias PendingMaterialOperationObserver = @Sendable (PendingMaterialOperationEvent) async -> Void

    private struct Rejection: Error {
        let code: OwnerCapabilityProtocolV1.RejectionCode

        init(_ code: OwnerCapabilityProtocolV1.RejectionCode) {
            self.code = code
        }
    }

    private struct RequestIdentity {
        let envelope: OwnerCapabilityProtocolV1.RequestEnvelope
        let operation: String
    }

    private struct AuthorizedOwnerContext {
        let binding: DesktopCompanionOwnerBinding
        let capabilityGrant: DesktopReadonlyCapabilityGrant
        let snapshotExpiresAt: Date
        let owner: DesktopMaterialAuthorizationOwnerContext
    }

    private struct VerifiedAuthority {
        let expiresAt: Date
    }

    private let currentOwnerBinding: CurrentOwnerBinding
    private let currentReadonlyCapabilityGrant: CurrentReadonlyCapabilityGrant
    private let runAuthorityVerifier: any AuthoritySnapshotFetching
    private let materialAuthorizationBackend: any DesktopMaterialAuthorizationCloudAPI
    private let requestMaterialOperation: MaterialOperationRequester
    private let observePendingMaterialOperation: PendingMaterialOperationObserver
    private let now: @Sendable () -> Date

    init(
        currentOwnerBinding: @escaping CurrentOwnerBinding,
        currentReadonlyCapabilityGrant: @escaping CurrentReadonlyCapabilityGrant,
        runAuthorityVerifier: any AuthoritySnapshotFetching,
        materialAuthorizationBackend: any DesktopMaterialAuthorizationCloudAPI,
        requestMaterialOperation: @escaping MaterialOperationRequester = { _, _ in
            throw MaterialApprovalContractError.approvalUnavailable
        },
        observePendingMaterialOperation: @escaping PendingMaterialOperationObserver = { _ in },
        now: @escaping @Sendable () -> Date = Date.init,
    ) {
        self.currentOwnerBinding = currentOwnerBinding
        self.currentReadonlyCapabilityGrant = currentReadonlyCapabilityGrant
        self.runAuthorityVerifier = runAuthorityVerifier
        self.materialAuthorizationBackend = materialAuthorizationBackend
        self.requestMaterialOperation = requestMaterialOperation
        self.observePendingMaterialOperation = observePendingMaterialOperation
        self.now = now
    }

    /// Handles one bounded wire frame and always serializes responses through
    /// OwnerCapabilityProtocolV1.encodeResponse. Parse failures use the fixed
    /// uncorrelated identity because untrusted fields are not partial authority.
    func handle(_ data: Data) async -> Data {
        let request: OwnerCapabilityProtocolV1.Request
        do {
            request = try OwnerCapabilityProtocolV1.decodeRequest(data, now: now())
        } catch let error as OwnerCapabilityProtocolV1.ParseError {
            return encoded(.rejected(
                requestId: OwnerCapabilityProtocolV1.fallbackRequestId,
                operation: OwnerCapabilityProtocolV1.fallbackOperation,
                code: error.code,
            ))
        } catch {
            return encoded(.rejected(
                requestId: OwnerCapabilityProtocolV1.fallbackRequestId,
                operation: OwnerCapabilityProtocolV1.fallbackOperation,
                code: .invalidRequest,
            ))
        }

        let identity = Self.identity(for: request)
        do {
            return encoded(try await handle(request, identity: identity))
        } catch let rejection as Rejection {
            return encoded(.rejected(
                requestId: identity.envelope.requestId,
                operation: identity.operation,
                code: rejection.code,
            ))
        } catch {
            // Keep backend and verifier errors bounded; never return raw Cloud
            // error text, response bodies, or credential-bearing diagnostics.
            return encoded(.rejected(
                requestId: identity.envelope.requestId,
                operation: identity.operation,
                code: .ownerNotReady,
            ))
        }
    }

    static func transportFailureResponse(
        _ failure: SecureUnixRequestResponseTransportFailure,
    ) -> Data {
        let code: OwnerCapabilityProtocolV1.RejectionCode
        switch failure {
        case .frameTooLarge:
            code = .invalidRequest
        case .handlerUnavailable:
            code = .ownerNotReady
        }
        return encoded(.rejected(
            requestId: OwnerCapabilityProtocolV1.fallbackRequestId,
            operation: OwnerCapabilityProtocolV1.fallbackOperation,
            code: code,
        ))
    }

    private func handle(
        _ request: OwnerCapabilityProtocolV1.Request,
        identity: RequestIdentity,
    ) async throws -> OwnerCapabilityProtocolV1.Response {
        let envelope = identity.envelope
        let binding = try await requireCurrentBinding(matching: envelope, expected: nil)
        let capabilityGrant = try await requireCurrentCapabilityGrant(for: binding, expected: nil)
        let authority = try await fetchAndVerifyAuthority(for: envelope, binding: binding)
        try ensureFresh(envelope, binding: binding, grant: capabilityGrant, authority: authority, at: now())

        // The activeGoalRef value belongs to Cloud's authority-snapshot
        // namespace. Material authorization uses goalId; the Cloud route is
        // responsible for its own mapping between those identifiers.
        let freshBinding = try await requireCurrentBinding(matching: envelope, expected: binding)
        let freshGrant = try await requireCurrentCapabilityGrant(for: freshBinding, expected: capabilityGrant)
        try ensureFresh(envelope, binding: freshBinding, grant: freshGrant, authority: authority, at: now())
        let authorized = AuthorizedOwnerContext(
            binding: freshBinding,
            capabilityGrant: freshGrant,
            snapshotExpiresAt: authority.expiresAt,
            owner: DesktopMaterialAuthorizationOwnerContext(
                organizationId: freshBinding.organizationId,
                workspaceId: freshBinding.workspaceId,
                sessionId: freshBinding.sessionId,
                deviceId: freshBinding.deviceId,
            ),
        )

        switch request {
        case let .contextRead(requestEnvelope):
            let expiresAt = min(
                authorized.binding.expiresAt,
                authorized.snapshotExpiresAt,
                authorized.capabilityGrant.expiresAt,
            )
            guard expiresAt > now() else { throw Rejection(.ownerNotReady) }
            let formatter = OwnerCapabilityProtocolV1DateFormatter.make()
            let context = OwnerCapabilityProtocolV1.MaterialAuthorizationContext(
                authenticated: true,
                organizationId: authorized.binding.organizationId,
                workspaceId: authorized.binding.workspaceId,
                sessionId: authorized.binding.sessionId,
                deviceId: authorized.binding.deviceId,
                repositoryId: authorized.binding.repositoryId,
                goalId: authorized.binding.goalId,
                authorityRevision: authorized.binding.authorityRevision,
                contextExpiresAt: formatter.string(from: expiresAt),
                capabilityReference: OwnerCapabilityProtocolV1.materialAuthorizationReference,
            )
            return .contextRead(requestId: requestEnvelope.requestId, context)

        case let .read(requestEnvelope, grant):
            try Self.validateGrantBinding(grant, to: authorized.binding)
            let expectation = DesktopMaterialAuthorizationExpectation(grant: grant)
            let readback = try await materialAuthorizationBackend.read(
                capability: authorized.capabilityGrant,
                owner: authorized.owner,
                expectation: expectation,
            )
            try await ensureStillCurrent(envelope, authorized: authorized)
            guard let readback, Self.sameGrantIdentity(readback, expectation: expectation) else {
                throw Rejection(.ownerNotReady)
            }
            return .read(requestId: requestEnvelope.requestId, readback)

        case let .consume(requestEnvelope, grant, consumptionRef, consumedBy, _):
            try Self.validateGrantBinding(grant, to: authorized.binding)
            let expectation = DesktopMaterialAuthorizationExpectation(grant: grant)
            let consumedGrant = try await materialAuthorizationBackend.consume(
                capability: authorized.capabilityGrant,
                owner: authorized.owner,
                expectation: expectation,
                consumptionRef: consumptionRef,
                consumedBy: consumedBy,
            )
            try await ensureStillCurrent(envelope, authorized: authorized)
            guard Self.sameGrantIdentity(consumedGrant, expectation: expectation),
                  consumedGrant.status == .consumed,
                  consumedGrant.consumedBy == consumedBy,
                  consumedGrant.consumptionRef == consumptionRef,
                  consumedGrant.consumedAt != nil else {
                throw Rejection(.ownerNotReady)
            }
            return .consume(requestId: requestEnvelope.requestId, consumedGrant)

        case let .request(requestEnvelope, proposal):
            let event = try await requestMaterialOperation(requestEnvelope, proposal)
            try await ensureStillCurrent(envelope, authorized: authorized)
            guard event.source == .cloudAuthoritative,
                  event.organizationId == authorized.binding.organizationId,
                  event.workspaceId == authorized.binding.workspaceId,
                  event.sessionId == authorized.binding.sessionId,
                  event.deviceId == authorized.binding.deviceId,
                  event.repositoryId == authorized.binding.repositoryId,
                  event.goalId == authorized.binding.goalId,
                  event.authorityRevision == authorized.binding.authorityRevision,
                  event.operation == proposal.operation,
                  event.targetDescription == proposal.targetDescription,
                  event.scopeDescription == proposal.scopeDescription,
                  event.planDescription == proposal.planDescription else {
                throw Rejection(.bindingMismatch)
            }
            await observePendingMaterialOperation(event)
            return .request(requestId: requestEnvelope.requestId, event)
        }
    }

    private func requireCurrentBinding(
        matching envelope: OwnerCapabilityProtocolV1.RequestEnvelope,
        expected: DesktopCompanionOwnerBinding?,
    ) async throws -> DesktopCompanionOwnerBinding {
        guard let binding = await currentOwnerBinding() else { throw Rejection(.ownerNotReady) }
        try Self.validateBinding(binding, matching: envelope, at: now())
        if let expected, binding != expected { throw Rejection(.ownerNotReady) }
        return binding
    }

    private func requireCurrentCapabilityGrant(
        for binding: DesktopCompanionOwnerBinding,
        expected: DesktopReadonlyCapabilityGrant?,
    ) async throws -> DesktopReadonlyCapabilityGrant {
        guard let grant = await currentReadonlyCapabilityGrant() else { throw Rejection(.ownerNotReady) }
        try Self.validateCapabilityGrant(grant, for: binding, at: now())
        if let expected, !Self.sameCapabilityGrant(grant, expected) { throw Rejection(.ownerNotReady) }
        return grant
    }

    private func fetchAndVerifyAuthority(
        for envelope: OwnerCapabilityProtocolV1.RequestEnvelope,
        binding: DesktopCompanionOwnerBinding,
    ) async throws -> VerifiedAuthority {
        let snapshot: SessionAuthoritySnapshot
        do {
            snapshot = try await runAuthorityVerifier.fetch(AuthoritySnapshotFetchInput(
                deviceId: binding.deviceId,
                sessionId: binding.sessionId,
                requestId: envelope.requestId,
                runId: envelope.runId,
                purpose: .executionGate,
                expectedAuthorityRevision: binding.authorityRevision,
            ))
        } catch {
            throw Rejection(.ownerNotReady)
        }

        guard case let .active(active) = snapshot else { throw Rejection(.ownerNotReady) }
        guard active.requestId == envelope.requestId else { throw Rejection(.ownerNotReady) }
        guard active.runId == envelope.runId else { throw Rejection(.runMismatch) }
        guard active.purpose == .executionGate else { throw Rejection(.ownerNotReady) }
        guard active.sessionId == binding.sessionId else { throw Rejection(.sessionMismatch) }
        guard active.workspaceId == binding.workspaceId else { throw Rejection(.bindingMismatch) }
        guard active.deviceId == binding.deviceId else { throw Rejection(.bindingMismatch) }
        guard active.repositoryId == binding.repositoryId else { throw Rejection(.repositoryMismatch) }
        guard active.authorityRevision == binding.authorityRevision,
              active.expectedAuthorityRevision == binding.authorityRevision else {
            throw Rejection(.authorityRevisionMismatch)
        }
        guard active.snapshotVersion == 1,
              active.snapshotKind == .activeAuthority,
              active.sessionStatus == .active,
              active.deviceStatus == .active,
              active.classificationReasons.isEmpty,
              let expiry = OwnerCapabilityProtocolV1DateFormatter.parse(active.expiresAt),
              expiry > now() else {
            throw Rejection(.ownerNotReady)
        }
        return VerifiedAuthority(expiresAt: expiry)
    }

    private func ensureFresh(
        _ envelope: OwnerCapabilityProtocolV1.RequestEnvelope,
        binding: DesktopCompanionOwnerBinding,
        grant: DesktopReadonlyCapabilityGrant,
        authority: VerifiedAuthority,
        at date: Date,
    ) throws {
        guard let requestExpiry = OwnerCapabilityProtocolV1DateFormatter.parse(envelope.requestExpiresAt),
              requestExpiry > date else {
            throw Rejection(.requestExpired)
        }
        guard binding.issuedAt <= date,
              binding.expiresAt > date,
              grant.expiresAt > date,
              authority.expiresAt > date else {
            throw Rejection(.ownerNotReady)
        }
    }

    private func ensureStillCurrent(
        _ envelope: OwnerCapabilityProtocolV1.RequestEnvelope,
        authorized: AuthorizedOwnerContext,
    ) async throws {
        let binding = try await requireCurrentBinding(matching: envelope, expected: authorized.binding)
        let grant = try await requireCurrentCapabilityGrant(for: binding, expected: authorized.capabilityGrant)
        try ensureFresh(
            envelope,
            binding: binding,
            grant: grant,
            authority: VerifiedAuthority(expiresAt: authorized.snapshotExpiresAt),
            at: now(),
        )
    }

    private static func validateBinding(
        _ binding: DesktopCompanionOwnerBinding,
        matching envelope: OwnerCapabilityProtocolV1.RequestEnvelope,
        at date: Date,
    ) throws {
        guard binding.bindingId == envelope.bindingId else { throw Rejection(.bindingMismatch) }
        guard binding.sessionId == envelope.sessionId else { throw Rejection(.sessionMismatch) }
        guard binding.repositoryId == envelope.repositoryId else { throw Rejection(.repositoryMismatch) }
        guard binding.goalId == envelope.goalId else { throw Rejection(.goalMismatch) }
        guard binding.authorityRevision == envelope.authorityRevision else { throw Rejection(.authorityRevisionMismatch) }
        guard binding.issuedAt <= date, binding.expiresAt > date else { throw Rejection(.ownerNotReady) }
        guard isIdentifier(binding.organizationId), isIdentifier(binding.workspaceId), isIdentifier(binding.deviceId) else {
            throw Rejection(.ownerNotReady)
        }
    }

    private static func validateCapabilityGrant(
        _ grant: DesktopReadonlyCapabilityGrant,
        for binding: DesktopCompanionOwnerBinding,
        at date: Date,
    ) throws {
        guard grant.sessionId == binding.sessionId else { throw Rejection(.sessionMismatch) }
        guard grant.scope == .readonlyFilesystem,
              isBoundedOpaqueToken(grant.token),
              isBoundedIdentifier(grant.capabilityId),
              grant.expiresAt > date else {
            throw Rejection(.ownerNotReady)
        }
    }

    private static func validateGrantBinding(
        _ grant: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant,
        to binding: DesktopCompanionOwnerBinding,
    ) throws {
        guard grant.goalId == binding.goalId else { throw Rejection(.goalMismatch) }
        guard grant.authorityRevision == binding.authorityRevision else { throw Rejection(.authorityRevisionMismatch) }
    }

    private static func sameGrantIdentity(
        _ grant: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) -> Bool {
        grant.approvalRef == expectation.approvalRef
            && grant.goalId == expectation.goalId
            && grant.operation == expectation.operation
            && grant.scopeDigest == expectation.scopeDigest
            && grant.targetDigest == expectation.targetDigest
            && grant.planDigest == expectation.planDigest
            && grant.authorityRevision == expectation.authorityRevision
    }

    private static func sameCapabilityGrant(
        _ lhs: DesktopReadonlyCapabilityGrant,
        _ rhs: DesktopReadonlyCapabilityGrant,
    ) -> Bool {
        lhs.capabilityId == rhs.capabilityId
            && lhs.sessionId == rhs.sessionId
            && lhs.token == rhs.token
            && lhs.scope == rhs.scope
            && lhs.expiresAt == rhs.expiresAt
    }

    private static func identity(for request: OwnerCapabilityProtocolV1.Request) -> RequestIdentity {
        switch request {
        case .contextRead(let envelope):
            return RequestIdentity(envelope: envelope, operation: "material.authorization.context.read")
        case .read(let envelope, _):
            return RequestIdentity(envelope: envelope, operation: "material.authorization.read")
        case .consume(let envelope, _, _, _, _):
            return RequestIdentity(envelope: envelope, operation: "material.authorization.consume")
        case .request(let envelope, _):
            return RequestIdentity(envelope: envelope, operation: "material.authorization.request")
        }
    }

    private static func isIdentifier(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil
    }

    private static func isBoundedIdentifier(_ value: String) -> Bool {
        value.utf8.count <= 256
            && !value.isEmpty
            && value.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.contains($0) }
    }

    private static func isBoundedOpaqueToken(_ value: String) -> Bool {
        value.utf8.count <= 4_096
            && !value.isEmpty
            && value.unicodeScalars.allSatisfy {
                !CharacterSet.whitespacesAndNewlines.contains($0)
                    && !CharacterSet.controlCharacters.contains($0)
            }
    }

    private func encoded(_ response: OwnerCapabilityProtocolV1.Response) -> Data {
        Self.encoded(response)
    }

    private static func encoded(_ response: OwnerCapabilityProtocolV1.Response) -> Data {
        if let data = try? OwnerCapabilityProtocolV1.encodeResponse(response) { return data }
        let requestId: String
        let operation: String
        switch response {
        case let .contextRead(id, _):
            requestId = id
            operation = "material.authorization.context.read"
        case let .read(id, _):
            requestId = id
            operation = "material.authorization.read"
        case let .consume(id, _):
            requestId = id
            operation = "material.authorization.consume"
        case let .request(id, _):
            requestId = id
            operation = "material.authorization.request"
        case let .rejected(id, value, _):
            requestId = id
            operation = value
        }
        return (try? OwnerCapabilityProtocolV1.encodeResponse(.rejected(
            requestId: requestId,
            operation: operation,
            code: .ownerNotReady,
        ))) ?? Data()
    }
}

enum OwnerCapabilityProtocolV1DateFormatter {
    static func make() -> ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }

    static func parse(_ value: String) -> Date? {
        let fractional = make()
        if let date = fractional.date(from: value) { return date }
        let wholeSeconds = ISO8601DateFormatter()
        return wholeSeconds.date(from: value)
    }
}
