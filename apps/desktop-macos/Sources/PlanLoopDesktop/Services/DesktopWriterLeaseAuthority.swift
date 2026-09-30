import Foundation

/// Cloud's existing writer-lease authority endpoint is a custody readback,
/// not an execution admission. This mirror deliberately preserves that ceiling.
protocol DesktopWriterLeaseAuthorityCloudAPI: Sendable {
    func fetchWriterLeaseAuthority(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
    ) async throws -> DesktopWriterLeaseCustodyReadback

    func releaseWriterLease(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedLeaseDigest: String,
        terminalProofDigest: String,
        canonicalHead: String,
        changedPathsDigest: String,
        executionStatus: String?,
        testSummary: String?,
        buildSummary: String?,
    ) async throws -> DesktopWriterLeaseCustodyReadback
}

struct EngineeringExecutionJobClaim: Decodable, Equatable, Sendable {
    let jobId: String
    let intentId: String
    let intentRevisionId: String
    let goalId: String
    let goalVersionId: String
    let repositoryId: String
    let repositoryBindingId: String
    let deviceId: String
    let executionRunId: String?
    let requestedPaths: [String]
    let status: String
    let createdAt: String
    let claimedAt: String
}

struct EngineeringExecutionJobResultReadback: Decodable, Equatable, Sendable {
    let jobId: String
    let executionRunId: String
    let status: String
    let terminalAt: String
}

protocol DesktopEngineeringExecutionJobCloudAPI: Sendable {
    func claimPendingEngineeringExecutionJob(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
    ) async throws -> EngineeringExecutionJobClaim?

    func persistEngineeringExecutionJobResult(
        accessToken: String,
        jobId: String,
        workspaceId: String,
        deviceId: String,
        repositoryBindingId: String,
        executionRunId: String,
        writerLeaseId: String,
        status: String,
        finalHead: String,
        changedPathsDigest: String,
        terminalProofDigest: String,
        testSummary: String?,
        buildSummary: String?,
        failureReason: String?,
    ) async throws -> EngineeringExecutionJobResultReadback
}

struct DesktopWriterLeaseCustodyReadback: Decodable, Equatable, Sendable {
    enum ResolutionStatus: String, Sendable {
        case active = "ACTIVE"
        case expired = "EXPIRED"
        case superseded = "SUPERSEDED"
        case fenced = "FENCED"
        case notFound = "NOT_FOUND"
    }

    enum WriterAuthority: String, Sendable {
        case active = "ACTIVE"
        case released = "RELEASED"
        case unproven = "UNPROVEN"
    }

    enum Reason: String, Sendable {
        case leaseActive = "LEASE_ACTIVE"
        case leaseExpiredRequiresFencing = "LEASE_EXPIRED_REQUIRES_FENCING"
        case leaseExpiredAndFenced = "LEASE_EXPIRED_AND_FENCED"
        case leaseSupersededAndFenced = "LEASE_SUPERSEDED_AND_FENCED"
        case leaseReleased = "LEASE_RELEASED"
        case leaseNotFound = "LEASE_NOT_FOUND"
        case leaseAlreadyFenced = "LEASE_ALREADY_FENCED"
    }

    enum NextGoalAdmission: String, Sendable {
        case allowedAfterFreshBaseline = "ALLOWED_AFTER_FRESH_BASELINE"
        case hold = "HOLD"
    }

    struct Lease: Decodable, Equatable, Sendable {
        let leaseId: String
        let ownerId: String
        let repositoryBindingId: String
        let executionRunId: String
        let scopeDigest: String
        let expectedHead: String
        let allowedRelativePaths: [String]
        let issuedAt: String
        let expiresAt: String
        let renewBy: String
        let epoch: Int
        let fencingToken: Int

        var issuedAtDate: Date { Self.timestamp(issuedAt)! }
        var expiresAtDate: Date { Self.timestamp(expiresAt)! }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
            try requireExactKeys(container, [
                "contractVersion", "messageType", "leaseId", "ownerId", "repositoryBindingId",
                "executionRunId", "scopeDigest", "expectedHead", "allowedRelativePaths", "issuedAt",
                "expiresAt", "renewBy", "epoch", "fencingToken",
            ], decoder: decoder)
            guard try container.decode(Int.self, forKey: leaseKey("contractVersion")) == 1,
                  try container.decode(String.self, forKey: leaseKey("messageType")) == "writer.lease" else {
                throw invalidLease(decoder)
            }
            leaseId = try container.decode(String.self, forKey: leaseKey("leaseId"))
            ownerId = try container.decode(String.self, forKey: leaseKey("ownerId"))
            repositoryBindingId = try container.decode(String.self, forKey: leaseKey("repositoryBindingId"))
            executionRunId = try container.decode(String.self, forKey: leaseKey("executionRunId"))
            scopeDigest = try container.decode(String.self, forKey: leaseKey("scopeDigest"))
            expectedHead = try container.decode(String.self, forKey: leaseKey("expectedHead"))
            allowedRelativePaths = try container.decode([String].self, forKey: leaseKey("allowedRelativePaths"))
            issuedAt = try container.decode(String.self, forKey: leaseKey("issuedAt"))
            expiresAt = try container.decode(String.self, forKey: leaseKey("expiresAt"))
            renewBy = try container.decode(String.self, forKey: leaseKey("renewBy"))
            epoch = try container.decode(Int.self, forKey: leaseKey("epoch"))
            fencingToken = try container.decode(Int.self, forKey: leaseKey("fencingToken"))

            guard isIdentifier(leaseId), isIdentifier(ownerId), isIdentifier(repositoryBindingId),
                  isIdentifier(executionRunId), isDigest(scopeDigest), isHead(expectedHead),
                  epoch > 0, fencingToken > 0,
                  allowedRelativePaths.count <= 256,
                  Set(allowedRelativePaths).count == allowedRelativePaths.count,
                  allowedRelativePaths.allSatisfy(isRelativePath),
                  let issued = Self.timestamp(issuedAt),
                  let expires = Self.timestamp(expiresAt),
                  let renew = Self.timestamp(renewBy),
                  expires > issued, renew >= issued, renew <= expires else {
                throw invalidLease(decoder)
            }
        }

        static func timestamp(_ value: String) -> Date? {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            guard let date = formatter.date(from: value), formatter.string(from: date) == value else { return nil }
            return date
        }
    }

    struct Recovery: Decodable, Equatable, Sendable {
        let recoveryId: String
        let idempotencyKey: String
        let requestDigest: String
        let occurredAt: String

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
            try requireExactKeys(container, ["recoveryId", "idempotencyKey", "requestDigest", "occurredAt"], decoder: decoder)
            recoveryId = try container.decode(String.self, forKey: leaseKey("recoveryId"))
            idempotencyKey = try container.decode(String.self, forKey: leaseKey("idempotencyKey"))
            requestDigest = try container.decode(String.self, forKey: leaseKey("requestDigest"))
            occurredAt = try container.decode(String.self, forKey: leaseKey("occurredAt"))
            guard isIdentifier(recoveryId), isIdentifier(idempotencyKey), isDigest(requestDigest), Lease.timestamp(occurredAt) != nil else {
                throw invalidLease(decoder)
            }
        }
    }

    struct Predecessor: Decodable, Equatable, Sendable {
        let completion: String
        let pmPass: String
        let disposition: String

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
            try requireExactKeys(container, ["completion", "pmPass", "disposition"], decoder: decoder)
            completion = try container.decode(String.self, forKey: leaseKey("completion"))
            pmPass = try container.decode(String.self, forKey: leaseKey("pmPass"))
            disposition = try container.decode(String.self, forKey: leaseKey("disposition"))
            guard completion == "NOT_CLAIMED", pmPass == "NOT_CLAIMED", disposition == "INTERRUPTED_ORPHANED" else {
                throw invalidLease(decoder)
            }
        }
    }

    let repositoryBindingId: String
    let resolutionStatus: ResolutionStatus
    let lease: Lease?
    let writerAuthority: WriterAuthority
    let reason: Reason
    let currentEpoch: Int?
    let currentFencingToken: Int?
    let renewalAfterRenewByObserved: Bool
    let predecessor: Predecessor
    let nextGoalAdmission: NextGoalAdmission
    let recovery: Recovery?

    /// The Cloud contract names this scope explicitly. It must never be
    /// interpreted as proof that a run was admitted or authorized to execute.
    let authorityScope: String

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
        try requireExactKeys(container, [
            "contractVersion", "messageType", "repositoryBindingId", "resolutionStatus", "lease",
            "writerAuthority", "authorityScope", "reason", "currentEpoch", "currentFencingToken",
            "renewalAfterRenewByObserved", "predecessor", "nextGoalAdmission", "recovery",
        ], decoder: decoder)
        guard try container.decode(Int.self, forKey: leaseKey("contractVersion")) == 1,
              try container.decode(String.self, forKey: leaseKey("messageType")) == "writer.lease.custody.readback" else {
            throw invalidLease(decoder)
        }
        repositoryBindingId = try container.decode(String.self, forKey: leaseKey("repositoryBindingId"))
        guard isIdentifier(repositoryBindingId),
              let resolution = ResolutionStatus(rawValue: try container.decode(String.self, forKey: leaseKey("resolutionStatus"))),
              let authority = WriterAuthority(rawValue: try container.decode(String.self, forKey: leaseKey("writerAuthority"))),
              let parsedReason = Reason(rawValue: try container.decode(String.self, forKey: leaseKey("reason"))),
              let admission = NextGoalAdmission(rawValue: try container.decode(String.self, forKey: leaseKey("nextGoalAdmission"))) else {
            throw invalidLease(decoder)
        }
        resolutionStatus = resolution
        writerAuthority = authority
        reason = parsedReason
        nextGoalAdmission = admission
        authorityScope = try container.decode(String.self, forKey: leaseKey("authorityScope"))
        guard authorityScope == "CUSTODY_LEDGER_ONLY" else { throw invalidLease(decoder) }
        currentEpoch = try container.decodeIfPresent(Int.self, forKey: leaseKey("currentEpoch"))
        currentFencingToken = try container.decodeIfPresent(Int.self, forKey: leaseKey("currentFencingToken"))
        guard (currentEpoch == nil || currentEpoch! > 0), (currentFencingToken == nil || currentFencingToken! > 0) else {
            throw invalidLease(decoder)
        }
        renewalAfterRenewByObserved = try container.decode(Bool.self, forKey: leaseKey("renewalAfterRenewByObserved"))
        predecessor = try container.decode(Predecessor.self, forKey: leaseKey("predecessor"))
        lease = try container.decodeIfPresent(Lease.self, forKey: leaseKey("lease"))
        recovery = try container.decodeIfPresent(Recovery.self, forKey: leaseKey("recovery"))

        switch resolutionStatus {
        case .notFound:
            guard lease == nil, writerAuthority == .unproven, reason == .leaseNotFound,
                  currentEpoch == nil, currentFencingToken == nil, recovery == nil, nextGoalAdmission == .hold else {
                throw invalidLease(decoder)
            }
        case .active:
            guard let lease, lease.repositoryBindingId == repositoryBindingId,
                  writerAuthority == .active, reason == .leaseActive,
                  currentEpoch == lease.epoch, currentFencingToken == lease.fencingToken,
                  recovery == nil, nextGoalAdmission == .hold else { throw invalidLease(decoder) }
        case .expired:
            guard let lease, lease.repositoryBindingId == repositoryBindingId,
                  writerAuthority == .unproven, reason == .leaseExpiredRequiresFencing,
                  currentEpoch != nil, currentFencingToken != nil, recovery == nil, nextGoalAdmission == .hold else {
                throw invalidLease(decoder)
            }
        case .fenced:
            guard let lease, lease.repositoryBindingId == repositoryBindingId,
                  writerAuthority == .released, currentEpoch != nil, currentFencingToken != nil,
                  nextGoalAdmission == .allowedAfterFreshBaseline,
                  [.leaseExpiredAndFenced, .leaseSupersededAndFenced, .leaseReleased, .leaseAlreadyFenced].contains(reason),
                  (reason == .leaseReleased ? recovery == nil : recovery != nil),
                  !renewalAfterRenewByObserved,
                  currentEpoch! > lease.epoch, currentFencingToken! > lease.fencingToken else {
                throw invalidLease(decoder)
            }
        case .superseded:
            throw invalidLease(decoder)
        }
    }
}

private struct StrictLeaseCodingKey: CodingKey, Hashable {
    let stringValue: String
    let intValue: Int?

    init?(stringValue: String) { self.stringValue = stringValue; self.intValue = nil }
    init?(intValue: Int) { self.stringValue = String(intValue); self.intValue = intValue }
}

private func leaseKey(_ value: String) -> StrictLeaseCodingKey { StrictLeaseCodingKey(stringValue: value)! }

private func requireExactKeys(
    _ container: KeyedDecodingContainer<StrictLeaseCodingKey>,
    _ expected: Set<String>,
    decoder: Decoder,
) throws {
    guard Set(container.allKeys.map(\.stringValue)) == expected else { throw invalidLease(decoder) }
}

private func requireExactKeys(
    _ container: KeyedDecodingContainer<StrictLeaseCodingKey>,
    _ expected: [String],
    decoder: Decoder,
) throws {
    try requireExactKeys(container, Set(expected), decoder: decoder)
}

private func invalidLease(_ decoder: Decoder) -> DecodingError {
    .dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid writer lease custody readback"))
}

private func isIdentifier(_ value: String) -> Bool {
    value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil
}

private func isDigest(_ value: String) -> Bool {
    value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
}

private func isHead(_ value: String) -> Bool {
    value.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil
}

private func isRelativePath(_ value: String) -> Bool {
    guard !value.isEmpty, value.utf8.count <= 512,
          value == value.precomposedStringWithCanonicalMapping,
          !value.hasPrefix("/"), !value.contains("\\"), !value.contains("//"),
          value.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
    return !value.split(separator: "/", omittingEmptySubsequences: false).contains { $0 == "." || $0 == ".." }
}
