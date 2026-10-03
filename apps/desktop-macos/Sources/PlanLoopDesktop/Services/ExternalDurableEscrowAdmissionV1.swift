import Foundation

private func externalDurableEscrowAdmissionTimestampIsValid(_ value: String) -> Bool {
    let fractionalFormatter = ISO8601DateFormatter()
    fractionalFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if fractionalFormatter.date(from: value) != nil {
        return true
    }
    let standardFormatter = ISO8601DateFormatter()
    standardFormatter.formatOptions = [.withInternetDateTime]
    return standardFormatter.date(from: value) != nil
}

/// Cloud-computed readback for one external durability admission. This is a
/// response projection, not caller-supplied evidence. Cloud must authenticate
/// the provider authority, verify the write acknowledgement, independently
/// read the exact immutable object, and recompute candidate/manifest identity
/// before returning durableEscrowProven=true.
struct ExternalDurableEscrowAdmissionV1Readback: Decodable, Equatable, Sendable {
    let schemaVersion: Int
    let purpose: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let repositoryId: String
    let deviceId: String
    let jobId: String
    let executionRunId: String
    let writerLeaseId: String
    let writerEpoch: Int
    let writerFencingToken: Int
    let terminalProofDigest: String
    let custodyRevision: Int
    let baselineCommit: String
    let candidateContentDigest: String
    let acceptedDiffSha256: String
    let changedPathsDigest: String
    let acceptedEscrowDigest: String
    let manifestDigest: String
    let files: [AcceptedCandidateEscrowFileIdentityV1]
    let providerAccountScopeDigest: String
    let objectIdentityDigest: String
    let objectVersionDigest: String
    let writeAcknowledgementDigest: String
    let writeObjectBytesDigest: String
    let independentReadbackDigest: String
    let readbackObjectBytesDigest: String
    let durabilityProvenanceDigest: String
    let verifiedAt: String
    let durableEscrowProven: Bool

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case schemaVersion, purpose, organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId
        case deviceId, jobId, executionRunId, writerLeaseId, writerEpoch, writerFencingToken, terminalProofDigest, custodyRevision, candidateContentDigest
        case baselineCommit, acceptedDiffSha256, changedPathsDigest, acceptedEscrowDigest, manifestDigest, files, providerAccountScopeDigest, objectIdentityDigest, objectVersionDigest
        case writeAcknowledgementDigest, writeObjectBytesDigest, independentReadbackDigest, readbackObjectBytesDigest
        case durabilityProvenanceDigest, verifiedAt, durableEscrowProven
    }

    init(from decoder: Decoder) throws {
        let untyped = try decoder.container(keyedBy: ExternalDurableEscrowAdmissionV1AnyCodingKey.self)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let actualKeys = Set(untyped.allKeys.map(\.stringValue))
        let expectedKeys = Set(CodingKeys.allCases.map(\.rawValue))
        guard actualKeys == expectedKeys else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "EXTERNAL_DURABLE_ESCROW_ADMISSION_V1_INVALID_KEYS"))
        }
        schemaVersion = try container.decode(Int.self, forKey: .schemaVersion)
        purpose = try container.decode(String.self, forKey: .purpose)
        organizationId = try container.decode(String.self, forKey: .organizationId)
        workspaceId = try container.decode(String.self, forKey: .workspaceId)
        goalId = try container.decode(String.self, forKey: .goalId)
        goalVersionId = try container.decode(String.self, forKey: .goalVersionId)
        repositoryBindingId = try container.decode(String.self, forKey: .repositoryBindingId)
        repositoryId = try container.decode(String.self, forKey: .repositoryId)
        deviceId = try container.decode(String.self, forKey: .deviceId)
        jobId = try container.decode(String.self, forKey: .jobId)
        executionRunId = try container.decode(String.self, forKey: .executionRunId)
        writerLeaseId = try container.decode(String.self, forKey: .writerLeaseId)
        writerEpoch = try container.decode(Int.self, forKey: .writerEpoch)
        writerFencingToken = try container.decode(Int.self, forKey: .writerFencingToken)
        terminalProofDigest = try container.decode(String.self, forKey: .terminalProofDigest)
        custodyRevision = try container.decode(Int.self, forKey: .custodyRevision)
        baselineCommit = try container.decode(String.self, forKey: .baselineCommit)
        candidateContentDigest = try container.decode(String.self, forKey: .candidateContentDigest)
        acceptedDiffSha256 = try container.decode(String.self, forKey: .acceptedDiffSha256)
        changedPathsDigest = try container.decode(String.self, forKey: .changedPathsDigest)
        acceptedEscrowDigest = try container.decode(String.self, forKey: .acceptedEscrowDigest)
        manifestDigest = try container.decode(String.self, forKey: .manifestDigest)
        files = try container.decode([AcceptedCandidateEscrowFileIdentityV1].self, forKey: .files)
        providerAccountScopeDigest = try container.decode(String.self, forKey: .providerAccountScopeDigest)
        objectIdentityDigest = try container.decode(String.self, forKey: .objectIdentityDigest)
        objectVersionDigest = try container.decode(String.self, forKey: .objectVersionDigest)
        writeAcknowledgementDigest = try container.decode(String.self, forKey: .writeAcknowledgementDigest)
        writeObjectBytesDigest = try container.decode(String.self, forKey: .writeObjectBytesDigest)
        independentReadbackDigest = try container.decode(String.self, forKey: .independentReadbackDigest)
        readbackObjectBytesDigest = try container.decode(String.self, forKey: .readbackObjectBytesDigest)
        durabilityProvenanceDigest = try container.decode(String.self, forKey: .durabilityProvenanceDigest)
        verifiedAt = try container.decode(String.self, forKey: .verifiedAt)
        durableEscrowProven = try container.decode(Bool.self, forKey: .durableEscrowProven)
    }

    func matches(
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        let digests = [
            terminalProofDigest, candidateContentDigest, acceptedDiffSha256, changedPathsDigest, acceptedEscrowDigest, manifestDigest,
            providerAccountScopeDigest, objectIdentityDigest, objectVersionDigest, writeAcknowledgementDigest,
            writeObjectBytesDigest, independentReadbackDigest, readbackObjectBytesDigest, durabilityProvenanceDigest,
        ]
        let uuidFields = [organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId, deviceId, jobId, executionRunId]
        return schemaVersion == 1
            && purpose == "EXTERNAL_DURABLE_ESCROW_ADMISSION"
            && durableEscrowProven
            && custodyRevision > 0
            && writerEpoch > 0
            && writerFencingToken > 0
            && uuidFields.allSatisfy { UUID(uuidString: $0) != nil }
            && digests.allSatisfy { $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }
            && baselineCommit.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil
            && externalDurableEscrowAdmissionTimestampIsValid(verifiedAt)
            && terminalContext.isValid
            && terminalContext.organizationId == organizationId
            && terminalContext.workspaceId == workspaceId
            && terminalContext.deviceId == deviceId
            && terminalContext.repositoryId == repositoryId
            && terminalContext.goalId == goalId
            && terminalContext.goalVersionId == goalVersionId
            && terminalContext.repositoryBindingId == repositoryBindingId
            && terminalContext.engineeringExecutionJobId == jobId
            && terminalContext.executionRunId == executionRunId
            && terminalContext.writerLeaseId == writerLeaseId
            && terminalContext.writerEpoch == writerEpoch
            && terminalContext.writerFencingToken == writerFencingToken
            && terminalContext.terminalProofDigest.caseInsensitiveCompare(terminalProofDigest) == .orderedSame
            && terminalContext.candidateContentDigest?.caseInsensitiveCompare(candidateContentDigest) == .orderedSame
            && terminalContext.expectedHead.caseInsensitiveCompare(baselineCommit) == .orderedSame
            && acceptedAuthority.organizationId == organizationId
            && acceptedAuthority.workspaceId == workspaceId
            && acceptedAuthority.goalId == goalId
            && acceptedAuthority.goalVersionId == goalVersionId
            && acceptedAuthority.repositoryBindingId == repositoryBindingId
            && acceptedAuthority.repositoryId == repositoryId
            && acceptedAuthority.deviceId == deviceId
            && acceptedAuthority.jobId == jobId
            && acceptedAuthority.executionRunId == executionRunId
            && acceptedAuthority.pmAcceptanceId.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil
            && acceptedAuthority.terminalProofDigest.caseInsensitiveCompare(terminalProofDigest) == .orderedSame
            && acceptedAuthority.candidateContentDigest.caseInsensitiveCompare(candidateContentDigest) == .orderedSame
            && acceptedAuthority.custodyRevision == custodyRevision
            && acceptedAuthority.baselineCommit.caseInsensitiveCompare(baselineCommit) == .orderedSame
            && acceptedAuthority.acceptedDiffSha256.caseInsensitiveCompare(acceptedDiffSha256) == .orderedSame
            && acceptedAuthority.changedPathsDigest.caseInsensitiveCompare(changedPathsDigest) == .orderedSame
            && acceptedAuthority.acceptedEscrowDigest.caseInsensitiveCompare(acceptedEscrowDigest) == .orderedSame
            && acceptedAuthority.durableEscrowProven == false
            && acceptedAuthority.requestDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && UUID(uuidString: acceptedAuthority.id) != nil
            && UUID(uuidString: acceptedAuthority.auditEventId) != nil
            && acceptedAuthority.manifest.durableEscrowProven == false
            && acceptedAuthority.manifest.schemaVersion == 2
            && acceptedAuthority.manifest.status == "ACCEPTED"
            && acceptedAuthority.manifest.candidateIdentityPreserved
            && acceptedAuthority.manifest.exactBytesRecovered
            && acceptedAuthority.manifest.organizationId == organizationId
            && acceptedAuthority.manifest.workspaceId == workspaceId
            && acceptedAuthority.manifest.goalId == goalId
            && acceptedAuthority.manifest.goalVersionId == goalVersionId
            && acceptedAuthority.manifest.repositoryBindingId == repositoryBindingId
            && acceptedAuthority.manifest.repositoryId == repositoryId
            && acceptedAuthority.manifest.deviceId == deviceId
            && acceptedAuthority.manifest.jobId == jobId
            && acceptedAuthority.manifest.executionRunId == executionRunId
            && acceptedAuthority.manifest.escrowDigest.caseInsensitiveCompare(manifestDigest) == .orderedSame
            && acceptedAuthority.manifest.candidateContentDigest.caseInsensitiveCompare(candidateContentDigest) == .orderedSame
            && acceptedAuthority.manifest.terminalProofDigest.caseInsensitiveCompare(terminalProofDigest) == .orderedSame
            && acceptedAuthority.manifest.custodyRevision == custodyRevision
            && acceptedAuthority.manifest.baselineCommit.caseInsensitiveCompare(baselineCommit) == .orderedSame
            && acceptedAuthority.manifest.acceptedDiffSha256.caseInsensitiveCompare(acceptedDiffSha256) == .orderedSame
            && acceptedAuthority.manifest.changedPathsDigest.caseInsensitiveCompare(changedPathsDigest) == .orderedSame
            && acceptedAuthority.manifest.reviewEvidenceSetDigest.caseInsensitiveCompare(acceptedAuthority.reviewEvidenceSetDigest) == .orderedSame
            && acceptedAuthority.manifest.verifierEvidenceDigest.caseInsensitiveCompare(acceptedAuthority.verifierEvidenceDigest) == .orderedSame
            && acceptedAuthority.manifest.pmAcceptanceDigest.caseInsensitiveCompare(acceptedAuthority.pmAcceptanceDigest) == .orderedSame
            && acceptedAuthority.manifest.files == files
            && acceptedAuthority.manifest.changedPaths.count == files.count
            && files.count <= 2_048
            && writeObjectBytesDigest.caseInsensitiveCompare(readbackObjectBytesDigest) == .orderedSame
    }

    func authorizes(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext)
            && organizationId == facts.organizationId
            && workspaceId == facts.workspaceId
            && goalId == facts.goalId
            && goalVersionId == facts.goalVersionId
            && repositoryBindingId == facts.repositoryBindingId
            && repositoryId == facts.repositoryId
            && deviceId == facts.deviceId
            && jobId == facts.engineeringExecutionJobId
            && executionRunId == facts.executionRunId
            && writerLeaseId == facts.writerLeaseId
            && terminalProofDigest.caseInsensitiveCompare(facts.terminalProofDigest) == .orderedSame
            && custodyRevision == facts.custodyRevision
            && baselineCommit.caseInsensitiveCompare(facts.baselineCommit) == .orderedSame
            && candidateContentDigest.caseInsensitiveCompare(facts.observation.currentCandidateBytesDigest) == .orderedSame
            && candidateContentDigest.caseInsensitiveCompare(facts.observation.escrowBytesDigest) == .orderedSame
            && acceptedDiffSha256.caseInsensitiveCompare(facts.diffSha256) == .orderedSame
            && changedPathsDigest.caseInsensitiveCompare(facts.changedPathsDigest) == .orderedSame
            && acceptedEscrowDigest.caseInsensitiveCompare(facts.escrowDigest) == .orderedSame
            && facts.observation.escrowManifestDigest?.caseInsensitiveCompare(manifestDigest) == .orderedSame
            && facts.observation.escrowStorageClass == "EXTERNAL_DURABLE"
            && facts.observation.changedPaths == acceptedAuthority.manifest.changedPaths
    }
}


private struct ExternalDurableEscrowAdmissionV1AnyCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int?

    init?(stringValue: String) {
        self.stringValue = stringValue
        self.intValue = nil
    }

    init?(intValue: Int) {
        self.stringValue = String(intValue)
        self.intValue = intValue
    }
}

enum ExternalDurableEscrowAdmissionV1 {
    static func hasCloudDurableAdmission(_ readback: ExternalDurableEscrowAdmissionV1Readback?) -> Bool {
        guard let readback,
              readback.schemaVersion == 1,
              readback.purpose == "EXTERNAL_DURABLE_ESCROW_ADMISSION",
              readback.durableEscrowProven else { return false }
        return true
    }

    /// Structural cross-binding only. Cloud owns provider verification and the
    /// durable proof computation; missing evidence always denies signing.
    static func authorizes(
        _ readback: ExternalDurableEscrowAdmissionV1Readback?,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        guard hasCloudDurableAdmission(readback), let readback else { return false }
        return readback.authorizes(facts: facts, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext)
    }
}
