import Foundation

struct GoalAuthorityLocationHistoryEnvelope: Decodable {
    struct Binding: Decodable {
        let bindingId: String?
        let workspaceId: String?
        let sessionId: String?
        let repositoryId: String?
        let goalId: String?
        let goalVersionId: String?
        let goalVersion: Int?
        let legacyActiveGoalRef: String?
        let authorityRevision: Int?
    }

    struct Session: Decodable {
        let sessionId: String
        let status: String?
        let authorityRevision: Int?
        let activeGoalRef: String?
    }

    struct LocationHistorySummary: Decodable, Equatable, Sendable {
        let currentRevision: Int?
        let previousRevision: Int?
        let changedSincePrevious: Bool?
        let pathChangedSinceAttestation: Bool?
        let attestedRevisionMatchesCurrent: Bool?
        let historyAvailable: Bool?
        let truncated: Bool?
    }

    struct CurrentLocation: Decodable, Equatable, Sendable {
        let id: String?
        let locationRevision: Int
        let canonicalRepoPathHash: String
        let observedAt: String?
    }

    struct LocationRevision: Decodable, Equatable, Sendable {
        let locationRevision: Int
        let canonicalRepoPathHash: String
    }

    /// A2 returns detailed revision rows. The current local route returns a
    /// compact summary. Keep both wire forms explicit and reduce either to
    /// booleans before the lifecycle owner sees the result.
    enum LocationHistory: Decodable, Equatable, Sendable {
        case summary(LocationHistorySummary)
        case revisions([LocationRevision])

        init(from decoder: Decoder) throws {
            if var values = try? decoder.unkeyedContainer() {
                var revisions: [LocationRevision] = []
                while !values.isAtEnd {
                    revisions.append(try values.decode(LocationRevision.self))
                }
                self = .revisions(revisions)
                return
            }
            self = .summary(try LocationHistorySummary(from: decoder))
        }
    }

    struct Diagnostics: Decodable, Equatable {
        struct SessionBinding: Decodable, Equatable {
            let bindingPresent: Bool?
            let bindingIdMatches: Bool?
            let bindingOrganizationIdMatches: Bool?
            let bindingWorkspaceIdMatches: Bool?
            let sessionIdMatches: Bool?
            let repositoryIdMatches: Bool?
            let activeGoalRefMatches: Bool?
            let authorityRevisionMatches: Bool?
        }

        struct GoalVersion: Decodable, Equatable {
            let present: Bool?
            let active: Bool?
            let goalIdMatches: Bool?
            let versionMatches: Bool?
            let contractDigestMatches: Bool?
        }

        struct Attestation: Decodable, Equatable {
            let status: String?
            let observedActive: Bool?
            let expiryValid: Bool?
            let observationFresh: Bool?
            let proofTimeValid: Bool?
            let bindingMatches: Bool?
            let sessionMatches: Bool?
            let deviceMatches: Bool?
            let repositoryMatches: Bool?
            let goalVersionMatches: Bool?
            let contractDigestMatches: Bool?
            let providerThreadMatches: Bool?
            let locationRevisionMatches: Bool?
            let pathDigestMatches: Bool?
            let provenanceMatches: Bool?
        }

        let sessionBinding: SessionBinding?
        let goalVersion: GoalVersion?
        let attestation: Attestation?
        let locationHistory: LocationHistory?
    }

    struct Goal: Decodable {
        let goalId: String?
        let workspaceId: String?
        let organizationId: String?
        let codexGoalId: String?
        let status: String?
        let planloopDisposition: String?
        let providerState: String?
    }

    struct GoalVersion: Decodable {
        let goalVersionId: String?
        let goalVersion: Int?
        let contractDigest: String?
        let contractSchemaVersion: Int?
    }

    struct DiagnosticSession: Decodable, Equatable {
        let id: String
        let deviceId: String
        let membershipId: String
        let repositoryId: String
        let status: String
        let authorityRevision: Int
        let currentGoalRepoBindingId: String?
        let currentGoalRepoBindingOrganizationId: String?
        let currentGoalRepoBindingWorkspaceId: String?
        let activeGoalRef: String?
    }

    struct DiagnosticBinding: Decodable, Equatable {
        let id: String
        let goalId: String
        let goalVersionId: String
        let goalVersion: Int
        let authorityRevision: Int
        let boundAt: String
        let inheritedHead: String
        let inheritedStatusDigest: String
    }

    struct DiagnosticDevice: Decodable, Equatable {
        let id: String?
        let status: String?
        let lastHeartbeatAt: String?
        let desktopLeaseExpiresAt: String?
    }

    struct AuditRevisionFields: Decodable, Equatable {
        let authorityRevisionBefore: Int?
        let authorityRevisionAfter: Int?
        let authorityRevision: Int?
        let locationRevision: Int?
        let deviceRepositoryLocationRevision: Int?
        let registryRevision: Int?
        let capabilitiesRevoked: Bool?
    }

    struct DiagnosticAuditEvent: Decodable, Equatable {
        let id: String?
        let resourceType: String?
        let resourceId: String?
        let action: String?
        let createdAt: String?
        let revisions: AuditRevisionFields?
    }

    struct DiagnosticJob: Decodable, Equatable {
        let id: String?
        let intentId: String?
        let goalId: String?
        let goalVersionId: String?
        let repositoryBindingId: String?
        let executionRunId: String?
        let status: String?
        let writerLeaseId: String?
        let createdAt: String?
        let startedAt: String?
        let terminalAt: String?
    }

    struct WriterCustody: Decodable, Equatable {
        let repositoryBindingId: String?
        let authorityScope: String?
        let resolutionStatus: String?
        let writerAuthority: String?
        let reason: String?
        let leaseId: String?
        let expiresAt: String?
        let currentEpoch: Int?
    }

    struct DiagnosticCoverage: Decodable, Equatable {
        let bindingHistoryTruncated: Bool?
        let locationHistoryTruncated: Bool?
        let auditTruncated: Bool?
        let jobsTruncated: Bool?
        let writerScope: String?
        let causeAndRepairEligibility: String?
    }

    /// Read-only evidence for RUNNING jobs in the stale-binding snapshot.
    /// Deliberately excludes raw scope approvals, digests, credentials and
    /// repository paths; the UI only needs the custody/recovery decision.
    struct HistoricalRunRecovery: Decodable, Equatable {
        struct Job: Decodable, Equatable {
            let id: String?
            let repositoryBindingId: String?
            let executionRunId: String?
            let writerLeaseId: String?
            let status: String?
            let terminalAt: String?
        }

        struct Admission: Decodable, Equatable {
            let matchingRequestCount: Int?
            let recordMatchesOriginalJob: Bool?
        }

        struct Custody: Decodable, Equatable {
            struct Lease: Decodable, Equatable {
                let leaseId: String?
                let executionRunId: String?
                let epoch: Int?
                let fencingToken: Int?
            }

            let resolutionStatus: String?
            let writerAuthority: String?
            let reason: String?
            let recoveryId: String?
            let currentEpoch: Int?
            let currentFencingToken: Int?
            let matchesJob: Bool?
            let matchesOriginalAdmission: Bool?
            let lease: Lease?
        }

        struct Evidence: Decodable, Equatable {
            let dispatchedRunEvidenceClear: Bool?
            let competingRunningJobId: String?
            let competingRunningJobIdWasProvided: Bool
            let terminalLedgerEventCount: Int?
            let terminalEventsTruncated: Bool?

            private enum CodingKeys: String, CodingKey {
                case dispatchedRunEvidenceClear
                case competingRunningJobId
                case terminalLedgerEventCount
                case terminalEventsTruncated
            }

            init(from decoder: Decoder) throws {
                let container = try decoder.container(keyedBy: CodingKeys.self)
                dispatchedRunEvidenceClear = try container.decodeIfPresent(Bool.self, forKey: .dispatchedRunEvidenceClear)
                terminalLedgerEventCount = try container.decodeIfPresent(Int.self, forKey: .terminalLedgerEventCount)
                terminalEventsTruncated = try container.decodeIfPresent(Bool.self, forKey: .terminalEventsTruncated)
                competingRunningJobIdWasProvided = container.contains(.competingRunningJobId)
                competingRunningJobId = try container.decodeIfPresent(String.self, forKey: .competingRunningJobId)
            }
        }

        struct Run: Decodable, Equatable {
            let authority: String?
            let executionAuthority: Bool?
            let automaticContinuation: Bool?
            let processTermination: String?
            let disposition: String?
            let job: Job?
            let terminalResultPresent: Bool?
            let admission: Admission?
            let custody: Custody?
            let evidence: Evidence?
        }

        struct Coverage: Decodable, Equatable {
            let runningJobsTruncated: Bool?
            let bindingScope: String?
        }

        let authority: String?
        let executionAuthority: Bool?
        let automaticContinuation: Bool?
        let processTermination: String?
        let disposition: String?
        let runs: [Run]?
        let coverage: Coverage?
    }

    struct StaleBindingDiagnostics: Decodable, Equatable {
        let authority: String?
        let source: String?
        let scope: String?
        let executionAuthority: Bool?
        let reason: String?
        let session: DiagnosticSession?
        let device: DiagnosticDevice?
        let currentBinding: DiagnosticBinding?
        let bindingHistory: [DiagnosticBinding]?
        let location: CurrentLocation?
        let locationHistory: LocationHistory?
        let locationCurrentMatchesHistory: Bool?
        let adjacentLocationChange: String?
        let audit: [DiagnosticAuditEvent]?
        let jobs: [DiagnosticJob]?
        let writerCustody: [WriterCustody]?
        let historicalRunRecovery: HistoricalRunRecovery?
        let coverage: DiagnosticCoverage?

        /// A stale Binding successor is eligible only when every open Job is
        /// accounted for and each RUNNING Run has an exact, already-fenced
        /// custody record with no conflicting dispatch or terminal evidence.
        /// Missing or truncated diagnostic data fails closed.
        var permitsGoalRepoBindingSuccessorRepair: Bool? {
            guard authority == "NOT_PROVEN",
                  source == "cloud_control_plane",
                  scope == "STALE_BINDING_DIAGNOSTICS",
                  executionAuthority == false,
                  coverage?.jobsTruncated == false,
                  coverage?.writerScope == "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY",
                  let currentBindingId = currentBinding?.id,
                  let jobs,
                  let recovery = historicalRunRecovery,
                  recovery.authority == "NOT_PROVEN",
                  recovery.executionAuthority == false,
                  recovery.automaticContinuation == false,
                  recovery.coverage?.runningJobsTruncated == false,
                  recovery.coverage?.bindingScope == "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY",
                  let runs = recovery.runs else {
                return nil
            }

            let openJobs = jobs.filter { ["PENDING", "CLAIMED", "RUNNING"].contains($0.status ?? "") }
            guard openJobs.allSatisfy({ $0.status == "RUNNING" }) else { return false }
            let openJobIds = openJobs.compactMap(\.id)
            let recoveredJobIds = runs.compactMap(\.job?.id)
            guard openJobIds.count == openJobs.count,
                  recoveredJobIds.count == runs.count,
                  Set(openJobIds) == Set(recoveredJobIds) else {
                return false
            }

            return runs.allSatisfy { run in
                guard let job = run.job,
                      job.status == "RUNNING",
                      job.repositoryBindingId == currentBindingId,
                      job.terminalAt == nil,
                      run.terminalResultPresent == false,
                      run.authority == "NOT_PROVEN",
                      run.executionAuthority == false,
                      run.automaticContinuation == false,
                      run.admission?.matchingRequestCount == 1,
                      run.admission?.recordMatchesOriginalJob == true,
                      let custody = run.custody,
                      custody.resolutionStatus == "FENCED",
                      custody.writerAuthority == "RELEASED",
                      ["LEASE_EXPIRED_AND_FENCED", "LEASE_SUPERSEDED_AND_FENCED"].contains(custody.reason ?? ""),
                      custody.matchesJob == true,
                      custody.matchesOriginalAdmission == true,
                      let recoveryId = custody.recoveryId,
                      UUID(uuidString: recoveryId) != nil,
                      let lease = custody.lease,
                      lease.leaseId == job.writerLeaseId,
                      lease.executionRunId == job.executionRunId,
                      let leaseEpoch = lease.epoch,
                      let leaseFencingToken = lease.fencingToken,
                      let currentEpoch = custody.currentEpoch,
                      let currentFencingToken = custody.currentFencingToken,
                      currentEpoch > leaseEpoch,
                      currentFencingToken > leaseFencingToken,
                      run.evidence?.dispatchedRunEvidenceClear == true,
                      run.evidence?.competingRunningJobIdWasProvided == true,
                      run.evidence?.competingRunningJobId == nil,
                      run.evidence?.terminalLedgerEventCount == 0,
                      run.evidence?.terminalEventsTruncated == false else {
                    return false
                }
                return true
            }
        }
    }

    struct Readback: Decodable {
        let authority: String
        let source: String
        let scope: String?
        let executionAuthority: Bool?
        let bindingAuthority: String?
        let organizationId: String?
        let workspaceId: String?
        let session: Session?
        let goal: Goal?
        let goalVersion: GoalVersion?
        let binding: Binding?
        let diagnostics: Diagnostics?
        let staleBindingDiagnostics: StaleBindingDiagnostics?
        let reason: String?
    }

    let readback: Readback
    /// The deployed A2 admin route returns the bounded projection as
    /// `readback.staleBindingDiagnostics`; the current local Cloud projection
    /// also supports nested `readback.diagnostics` and an envelope-level alias.
    let staleBindingDiagnostics: StaleBindingDiagnostics?
}

struct CurrentGoalRepoBindingReadback: Decodable, Equatable, Sendable {
    let bindingId: String
    let workspaceId: String
    let sessionId: String
    let goalId: String
    let goalVersionId: String
    let goalVersion: Int
    let legacyActiveGoalRef: String
    let repositoryId: String
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
    let authorityRevision: Int
    let boundAt: String
    let boundByUserId: String

    init(
        bindingId: String,
        workspaceId: String,
        sessionId: String,
        goalId: String,
        goalVersionId: String,
        goalVersion: Int,
        legacyActiveGoalRef: String,
        repositoryId: String,
        canonicalRemoteIdentity: String,
        branch: String,
        inheritedHead: String,
        inheritedStatusDigest: String,
        authorityRevision: Int,
        boundAt: String,
        boundByUserId: String,
    ) {
        self.bindingId = bindingId
        self.workspaceId = workspaceId
        self.sessionId = sessionId
        self.goalId = goalId
        self.goalVersionId = goalVersionId
        self.goalVersion = goalVersion
        self.legacyActiveGoalRef = legacyActiveGoalRef
        self.repositoryId = repositoryId
        self.canonicalRemoteIdentity = canonicalRemoteIdentity
        self.branch = branch
        self.inheritedHead = inheritedHead
        self.inheritedStatusDigest = inheritedStatusDigest
        self.authorityRevision = authorityRevision
        self.boundAt = boundAt
        self.boundByUserId = boundByUserId
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case bindingId, workspaceId, sessionId, goalId, goalVersionId, goalVersion,
             legacyActiveGoalRef, repositoryId, canonicalRemoteIdentity, branch,
             inheritedHead, inheritedStatusDigest, authorityRevision, boundAt, boundByUserId
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        bindingId = try value.decode(String.self, forKey: .bindingId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        sessionId = try value.decode(String.self, forKey: .sessionId)
        goalId = try value.decode(String.self, forKey: .goalId)
        goalVersionId = try value.decode(String.self, forKey: .goalVersionId)
        goalVersion = try value.decode(Int.self, forKey: .goalVersion)
        legacyActiveGoalRef = try value.decode(String.self, forKey: .legacyActiveGoalRef)
        repositoryId = try value.decode(String.self, forKey: .repositoryId)
        canonicalRemoteIdentity = try value.decode(String.self, forKey: .canonicalRemoteIdentity)
        branch = try value.decode(String.self, forKey: .branch)
        inheritedHead = try value.decode(String.self, forKey: .inheritedHead)
        inheritedStatusDigest = try value.decode(String.self, forKey: .inheritedStatusDigest)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        boundAt = try value.decode(String.self, forKey: .boundAt)
        boundByUserId = try value.decode(String.self, forKey: .boundByUserId)
    }

    func isValid() -> Bool {
        let identifiers = [bindingId, workspaceId, sessionId, goalId, goalVersionId, repositoryId, boundByUserId]
        return identifiers.allSatisfy { UUID(uuidString: $0) != nil }
            && !legacyActiveGoalRef.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && goalVersion > 0
            && authorityRevision > 0
            && !canonicalRemoteIdentity.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !branch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !inheritedHead.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && inheritedStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && Self.parseTimestamp(boundAt) != nil
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }
}

struct GoalRepoBindingSuccessorRequest: Encodable, Equatable, Sendable {
    let predecessorBindingId: String
    let workspaceId: String
    let sessionId: String
    let goalId: String
    let goalVersionId: String
    let expectedAuthorityRevision: Int
    let repositoryId: String
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
}

/// Exact active authority and fresh repository-discovery tuple expected by a
/// read-only GoalRepoBinding location-history projection.
struct GoalRepoSessionBindingLocationHistoryExpectation: Equatable, Sendable {
    let sessionId: String
    let workspaceId: String
    let organizationId: String
    let deviceId: String
    let membershipId: String
    let repositoryId: String
    let sessionAuthorityRevision: Int
    let currentBinding: CurrentGoalRepoBindingReadback
    let deviceRepositoryLocationId: String
    let locationRevision: Int
    let canonicalRepoPathHash: String

    var isValid: Bool {
        let binding = currentBinding
        return [sessionId, workspaceId, organizationId, deviceId, membershipId, repositoryId, deviceRepositoryLocationId]
            .allSatisfy { UUID(uuidString: $0) != nil }
            && binding.isValid()
            && binding.sessionId.caseInsensitiveCompare(sessionId) == .orderedSame
            && binding.workspaceId.caseInsensitiveCompare(workspaceId) == .orderedSame
            && binding.repositoryId.caseInsensitiveCompare(repositoryId) == .orderedSame
            && binding.authorityRevision < Int.max
            && sessionAuthorityRevision == binding.authorityRevision + 1
            && locationRevision > 1
            && canonicalRepoPathHash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }
}

/// Bounded Owner/Admin evidence from the Cloud location-history projection.
/// It carries no raw repository path or path hash.
struct GoalRepoSessionBindingLocationHistoryReadback: Equatable, Sendable {
    let sessionId: String
    let workspaceId: String
    let bindingId: String
    let repositoryId: String
    let currentRevision: Int?
    let previousRevision: Int?
    let changedSincePrevious: Bool?
    let historyAvailable: Bool
    var successorRunCustodySafe: Bool? = nil

    enum ProjectionFailure: String, Error, Equatable, Sendable {
        case missingReadback = "response-readback-missing"
        case invalidExpectation = "location-history-expectation-invalid"
        case sourceMismatch = "response-source-mismatch"
        case authorityNotEligible = "cloud-authority-not-eligible"
        case repositoryBindingMismatch = "cloud-repository-binding-mismatch"
        case sessionMismatch = "response-session-mismatch"
        case workspaceMismatch = "response-workspace-mismatch"
        case bindingMismatch = "response-binding-mismatch"
        case repositoryMismatch = "response-repository-mismatch"
        case locationHistoryMissing = "location-history-diagnostics-missing"
        case diagnosticsScopeMismatch = "stale-binding-diagnostics-scope-mismatch"
        case diagnosticsIdentityMismatch = "stale-binding-diagnostics-identity-mismatch"
        case currentLocationMismatch = "stale-binding-current-location-mismatch"
        case duplicateLocationHistoryRevision = "duplicate-location-history-revision"
        case locationClassificationMismatch = "location-history-classification-mismatch"
        case conflictingDiagnostics = "location-history-diagnostics-alias-conflict"
    }

    static func projectCloudReadback(
        _ envelope: GoalAuthorityLocationHistoryEnvelope,
        expected: GoalRepoSessionBindingLocationHistoryExpectation,
    ) -> Result<Self, ProjectionFailure> {
        guard expected.isValid else { return .failure(.invalidExpectation) }
        let readback = envelope.readback
        guard readback.source == "cloud_control_plane" else { return .failure(.sourceMismatch) }
        let detailedA2 = readback.staleBindingDiagnostics
        let envelopeAlias = envelope.staleBindingDiagnostics
        if let detailedA2, let envelopeAlias, detailedA2 != envelopeAlias {
            return .failure(.conflictingDiagnostics)
        }
        if detailedA2 != nil, readback.authority != "NOT_PROVEN" {
            return .failure(.diagnosticsScopeMismatch)
        }
        let hasDetailedA2LocationHistory: Bool = {
            guard let history = detailedA2?.locationHistory else { return false }
            if case .revisions = history { return true }
            return false
        }()
        let hasEligibleNotProvenReason = readback.reason == "STALE_AUTHORITY_REVISION"
            || (readback.reason == "REPOSITORY_BINDING_MISMATCH" && hasDetailedA2LocationHistory)
        guard readback.authority == "CLOUD_AUTHORITATIVE"
                || (readback.authority == "NOT_PROVEN"
                    && hasEligibleNotProvenReason) else {
            return .failure(readback.reason == "REPOSITORY_BINDING_MISMATCH" ? .repositoryBindingMismatch : .authorityNotEligible)
        }
        let currentBinding = expected.currentBinding
        if let organizationId = readback.organizationId,
           organizationId.caseInsensitiveCompare(expected.organizationId) != .orderedSame {
            return .failure(.diagnosticsIdentityMismatch)
        }
        if let bindingSessionId = readback.binding?.sessionId,
           let sessionId = readback.session?.sessionId,
           bindingSessionId.caseInsensitiveCompare(sessionId) != .orderedSame {
            return .failure(.sessionMismatch)
        }
        if let bindingWorkspaceId = readback.binding?.workspaceId,
           let workspaceId = readback.workspaceId,
           bindingWorkspaceId.caseInsensitiveCompare(workspaceId) != .orderedSame {
            return .failure(.workspaceMismatch)
        }
        let returnedSessionId = readback.binding?.sessionId ?? readback.session?.sessionId
        let returnedWorkspaceId = readback.binding?.workspaceId ?? readback.workspaceId
        guard returnedSessionId?.caseInsensitiveCompare(expected.sessionId) == .orderedSame else { return .failure(.sessionMismatch) }
        guard returnedWorkspaceId?.caseInsensitiveCompare(expected.workspaceId) == .orderedSame else { return .failure(.workspaceMismatch) }
        guard readback.binding?.bindingId?.caseInsensitiveCompare(currentBinding.bindingId) == .orderedSame else { return .failure(.bindingMismatch) }
        guard readback.binding?.repositoryId?.caseInsensitiveCompare(expected.repositoryId) == .orderedSame else { return .failure(.repositoryMismatch) }
        if let session = readback.session {
            if let status = session.status, status != "ACTIVE" { return .failure(.sessionMismatch) }
            if let authorityRevision = session.authorityRevision,
               authorityRevision != expected.sessionAuthorityRevision { return .failure(.diagnosticsIdentityMismatch) }
            if let activeGoalRef = session.activeGoalRef,
               activeGoalRef.caseInsensitiveCompare(currentBinding.legacyActiveGoalRef) != .orderedSame {
                return .failure(.diagnosticsIdentityMismatch)
            }
        }
        if let binding = readback.binding {
            if let goalId = binding.goalId, goalId.caseInsensitiveCompare(currentBinding.goalId) != .orderedSame { return .failure(.bindingMismatch) }
            if let goalVersionId = binding.goalVersionId, goalVersionId.caseInsensitiveCompare(currentBinding.goalVersionId) != .orderedSame { return .failure(.bindingMismatch) }
            if let goalVersion = binding.goalVersion, goalVersion != currentBinding.goalVersion { return .failure(.bindingMismatch) }
            if let legacyActiveGoalRef = binding.legacyActiveGoalRef,
               legacyActiveGoalRef.caseInsensitiveCompare(currentBinding.legacyActiveGoalRef) != .orderedSame { return .failure(.bindingMismatch) }
            if let authorityRevision = binding.authorityRevision,
               authorityRevision != currentBinding.authorityRevision { return .failure(.bindingMismatch) }
        }
        if readback.authority == "NOT_PROVEN", !hasDetailedA2LocationHistory {
            guard readback.organizationId?.caseInsensitiveCompare(expected.organizationId) == .orderedSame,
                  readback.session?.status == "ACTIVE",
                  readback.session?.authorityRevision == expected.sessionAuthorityRevision,
                  readback.session?.activeGoalRef?.caseInsensitiveCompare(currentBinding.legacyActiveGoalRef) == .orderedSame,
                  readback.binding?.goalId?.caseInsensitiveCompare(currentBinding.goalId) == .orderedSame,
                  readback.binding?.goalVersionId?.caseInsensitiveCompare(currentBinding.goalVersionId) == .orderedSame,
                  readback.binding?.goalVersion == currentBinding.goalVersion,
                  readback.binding?.authorityRevision == currentBinding.authorityRevision else {
                return .failure(.diagnosticsIdentityMismatch)
            }
        }

        if let detailedA2 {
            guard let history = detailedA2.locationHistory else {
                return .failure(.locationHistoryMissing)
            }
            guard case .revisions(let revisions) = history else {
                return .failure(.diagnosticsScopeMismatch)
            }
            return projectDetailedA2(
                detailedA2,
                revisions: revisions,
                readbackSummary: readback.diagnostics?.locationHistory,
                expected: expected,
            )
        }

        if let envelopeAlias {
            guard let history = envelopeAlias.locationHistory else {
                return .failure(.locationHistoryMissing)
            }
            guard case .summary(let summary) = history else {
                return .failure(.diagnosticsScopeMismatch)
            }
            if let readbackHistory = readback.diagnostics?.locationHistory,
               readbackHistory != history {
                return .failure(.conflictingDiagnostics)
            }
            return projectCompactSummary(summary, readback: readback, expected: expected)
        }

        guard let history = readback.diagnostics?.locationHistory else {
            return .failure(.locationHistoryMissing)
        }
        guard case .summary(let summary) = history else {
            return .failure(.diagnosticsScopeMismatch)
        }
        return projectCompactSummary(summary, readback: readback, expected: expected)
    }

    private static func projectCompactSummary(
        _ summary: GoalAuthorityLocationHistoryEnvelope.LocationHistorySummary,
        readback: GoalAuthorityLocationHistoryEnvelope.Readback,
        expected: GoalRepoSessionBindingLocationHistoryExpectation,
    ) -> Result<Self, ProjectionFailure> {
        guard readback.authority == "NOT_PROVEN",
              readback.reason == "STALE_AUTHORITY_REVISION" else {
            return .failure(.authorityNotEligible)
        }
        guard readback.scope == "STORED_CURRENT_BINDING_PROJECTION",
              readback.executionAuthority == false,
              readback.bindingAuthority == "NOT_EVALUATED" else {
            return .failure(.diagnosticsScopeMismatch)
        }
        guard let diagnostics = readback.diagnostics,
              let sessionBinding = diagnostics.sessionBinding,
              sessionBinding.bindingPresent == true,
              sessionBinding.bindingIdMatches == true,
              sessionBinding.bindingOrganizationIdMatches == true,
              sessionBinding.bindingWorkspaceIdMatches == true,
              sessionBinding.sessionIdMatches == true,
              sessionBinding.repositoryIdMatches == true,
              sessionBinding.activeGoalRefMatches == true,
              sessionBinding.authorityRevisionMatches == false,
              let goalVersion = diagnostics.goalVersion,
              goalVersion.present == true,
              goalVersion.goalIdMatches == true,
              goalVersion.versionMatches == true,
              goalVersion.contractDigestMatches == true else {
            return .failure(.diagnosticsIdentityMismatch)
        }
        return .success(projectSummary(summary, expected: expected))
    }

    private static func projectSummary(
        _ summary: GoalAuthorityLocationHistoryEnvelope.LocationHistorySummary,
        expected: GoalRepoSessionBindingLocationHistoryExpectation,
    ) -> Self {
        Self(
            sessionId: expected.sessionId,
            workspaceId: expected.workspaceId,
            bindingId: expected.currentBinding.bindingId,
            repositoryId: expected.repositoryId,
            currentRevision: summary.currentRevision,
            previousRevision: summary.previousRevision,
            changedSincePrevious: summary.changedSincePrevious,
            historyAvailable: summary.historyAvailable == true,
        )
    }

    private static func projectDetailedA2(
        _ diagnostics: GoalAuthorityLocationHistoryEnvelope.StaleBindingDiagnostics,
        revisions: [GoalAuthorityLocationHistoryEnvelope.LocationRevision],
        readbackSummary: GoalAuthorityLocationHistoryEnvelope.LocationHistory?,
        expected: GoalRepoSessionBindingLocationHistoryExpectation,
    ) -> Result<Self, ProjectionFailure> {
        guard diagnostics.authority == "NOT_PROVEN",
              diagnostics.source == "cloud_control_plane",
              diagnostics.scope == "STALE_BINDING_DIAGNOSTICS",
              diagnostics.executionAuthority == false else {
            return .failure(.diagnosticsScopeMismatch)
        }

        let binding = expected.currentBinding
        guard let session = diagnostics.session,
              session.id.caseInsensitiveCompare(expected.sessionId) == .orderedSame,
              session.deviceId.caseInsensitiveCompare(expected.deviceId) == .orderedSame,
              session.membershipId.caseInsensitiveCompare(expected.membershipId) == .orderedSame,
              session.repositoryId.caseInsensitiveCompare(expected.repositoryId) == .orderedSame,
              session.currentGoalRepoBindingOrganizationId?.caseInsensitiveCompare(expected.organizationId) == .orderedSame,
              session.currentGoalRepoBindingWorkspaceId?.caseInsensitiveCompare(expected.workspaceId) == .orderedSame,
              session.activeGoalRef?.caseInsensitiveCompare(binding.legacyActiveGoalRef) == .orderedSame,
              session.status == "ACTIVE",
              session.authorityRevision == expected.sessionAuthorityRevision,
              session.currentGoalRepoBindingId?.caseInsensitiveCompare(binding.bindingId) == .orderedSame,
              let currentBinding = diagnostics.currentBinding,
              currentBinding.id.caseInsensitiveCompare(binding.bindingId) == .orderedSame,
              currentBinding.goalId.caseInsensitiveCompare(binding.goalId) == .orderedSame,
              currentBinding.goalVersionId.caseInsensitiveCompare(binding.goalVersionId) == .orderedSame,
              currentBinding.goalVersion == binding.goalVersion,
              currentBinding.authorityRevision == binding.authorityRevision,
              currentBinding.boundAt == binding.boundAt,
              currentBinding.inheritedHead.caseInsensitiveCompare(binding.inheritedHead) == .orderedSame,
              currentBinding.inheritedStatusDigest.caseInsensitiveCompare(binding.inheritedStatusDigest) == .orderedSame else {
            return .failure(.diagnosticsIdentityMismatch)
        }

        guard let location = diagnostics.location,
              location.id?.caseInsensitiveCompare(expected.deviceRepositoryLocationId) == .orderedSame,
              location.locationRevision == expected.locationRevision,
              location.canonicalRepoPathHash.caseInsensitiveCompare(expected.canonicalRepoPathHash) == .orderedSame,
              location.canonicalRepoPathHash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            return .failure(.currentLocationMismatch)
        }

        let revisionsAreUnique = Set(revisions.map(\.locationRevision)).count == revisions.count
        guard revisionsAreUnique else { return .failure(.duplicateLocationHistoryRevision) }
        let currentRevision = location.locationRevision
        let currentRows = revisions.filter { $0.locationRevision == currentRevision }
        let previousRevision = currentRevision > 1 ? currentRevision - 1 : nil
        let previousRows = previousRevision.map { target in revisions.filter { $0.locationRevision == target } } ?? []
        guard currentRows.count <= 1, previousRows.count <= 1 else {
            return .failure(.duplicateLocationHistoryRevision)
        }
        let currentRecord = currentRows.first
        let previousRecord = previousRows.first
        let currentDigestIsValid = currentRecord?.canonicalRepoPathHash.range(
            of: "^[a-f0-9]{64}$", options: .regularExpression,
        ) != nil
        let previousDigestIsValid = previousRecord?.canonicalRepoPathHash.range(
            of: "^[a-f0-9]{64}$", options: .regularExpression,
        ) != nil
        let historyAvailable = diagnostics.locationCurrentMatchesHistory == true
            && currentDigestIsValid
            && previousDigestIsValid
            && currentRecord?.canonicalRepoPathHash.caseInsensitiveCompare(location.canonicalRepoPathHash) == .orderedSame
        let changedSincePrevious = historyAvailable
            ? previousRecord?.canonicalRepoPathHash.caseInsensitiveCompare(currentRecord?.canonicalRepoPathHash ?? "") != .orderedSame
            : nil
        let classificationMatches: Bool
        switch (diagnostics.adjacentLocationChange, changedSincePrevious) {
        case ("DIFFERENT_PATH", true), ("SAME_PATH", false), ("NOT_PROVEN", nil):
            classificationMatches = true
        default:
            classificationMatches = false
        }
        guard classificationMatches else { return .failure(.locationClassificationMismatch) }

        let projection = Self(
            sessionId: expected.sessionId,
            workspaceId: expected.workspaceId,
            bindingId: binding.bindingId,
            repositoryId: expected.repositoryId,
            currentRevision: currentRevision,
            previousRevision: previousRevision.flatMap { previousRows.isEmpty ? nil : $0 },
            changedSincePrevious: changedSincePrevious,
            historyAvailable: historyAvailable,
            successorRunCustodySafe: diagnostics.permitsGoalRepoBindingSuccessorRepair,
        )
        if let readbackSummary, !summary(readbackSummary, matches: projection) {
            return .failure(.conflictingDiagnostics)
        }
        return .success(projection)
    }

    private static func summary(
        _ history: GoalAuthorityLocationHistoryEnvelope.LocationHistory,
        matches projection: Self,
    ) -> Bool {
        guard case .summary(let value) = history else { return false }
        return (value.currentRevision == nil || value.currentRevision == projection.currentRevision)
            && (value.previousRevision == nil || value.previousRevision == projection.previousRevision)
            && (value.changedSincePrevious == nil || value.changedSincePrevious == projection.changedSincePrevious)
            && (value.historyAvailable == nil || value.historyAvailable == projection.historyAvailable)
    }

    func provesImmediatePathChange(at expectedCurrentRevision: Int) -> Bool {
        expectedCurrentRevision > 1
            && currentRevision == expectedCurrentRevision
            && previousRevision == expectedCurrentRevision - 1
            && changedSincePrevious == true
            && historyAvailable
    }
}

struct GoalRepoSessionBindingRepairPreview: Equatable, Sendable {
    let currentBinding: CurrentGoalRepoBindingReadback
    let sessionAuthorityRevision: Int
    let root: RepoRoot
    let checkoutBranch: String
    let observedHead: String
    let observedStatusDigest: String
    let deviceRepositoryLocationId: String
    let deviceRepositoryLocationRevision: Int
    let locationHistoryReadback: GoalRepoSessionBindingLocationHistoryReadback
    let repositoryRegistryRevision: Int

    var successorAuthorityRevision: Int { sessionAuthorityRevision + 1 }
}

struct GoalRepoSessionBindingRepairResult: Equatable, Sendable {
    let binding: CurrentGoalRepoBindingReadback
    let authorityRefreshed: Bool
    let readonlyCapabilityReady: Bool
    let message: String
}
