import Foundation

/// Facts that passed local product-boundary checks but have not been signed
/// and cannot be submitted as a custody observation.
struct ValidatedUnsignedGoalGitCustodyObservationV1: Equatable, Sendable {
    let facts: GoalGitCustodyObservationV1Facts

    fileprivate init(facts: GoalGitCustodyObservationV1Facts) {
        self.facts = facts
    }
}

enum GoalGitCustodyObservationV1FactsProducerError: Error {
    case incompleteTerminalEvidence
    case identityMismatch
    case escrowAuthorityMismatch
    case invalidFacts
}

/// A bounded readback supplied by a local Git adapter after an exact commit.
/// This value is evidence input only; constructing it never invokes Git.
struct GoalGitCustodyPostCommitReadbackV1: Codable, Equatable, Sendable {
    let currentHead: String
    let canonicalHead: String
    let committedSha: String
    let commitTree: String
    let expectedParent: String
    let canonicalAncestors: [String]
    let uniqueCommits: [String]
    let indexState: String
    let worktreeState: String
    let worktreeStatusDigest: String
    let changedPaths: [String]
    let changedPathsDigest: String
    let candidateContentDigest: String
}

/// Composes a bounded, unsigned Cloud custody projection from the exact
/// admission observation, isolated workspace terminal observation, PM V2
/// decision, local E1 bytes readback, and Cloud accepted-escrow readback.
/// This type has no signer, transport, filesystem, or persistence capability.
enum GoalGitCustodyObservationV1FactsProducer {
    static func produce(
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        pmAcceptance: EngineeringExecutionPmAcceptanceReadback,
        localCandidate: AcceptedCandidateEscrowLocalCandidateV1,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        expectedCommitTreeOid: String,
        requestId: String = UUID().uuidString.lowercased(),
        nonce: String = UUID().uuidString.lowercased(),
        now: Date = Date(),
    ) throws -> ValidatedUnsignedGoalGitCustodyObservationV1 {
        guard terminalContext.isValid,
              terminalContext.terminalStatus == "COMPLETED",
              let repository = terminalContext.repositoryObservation,
              repository.isValid,
              let workspace = terminalContext.workspaceObservation,
              let workspaceIdentity = workspace.workspaceIdentity,
              let worktreeStatusDigest = workspace.worktreeStatusDigest,
              let branchRef = workspace.branchRef,
              workspace.worktreeState == "DIRTY",
              workspace.indexState != "UNKNOWN",
              expectedCommitTreeOid.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              workspace.currentHead.caseInsensitiveCompare(terminalContext.canonicalHead) == .orderedSame,
              workspace.currentHead.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              workspaceIdentity.pathDigest.caseInsensitiveCompare(repository.worktreeIdentity.pathDigest) != .orderedSame,
              UUID(uuidString: requestId) != nil,
              UUID(uuidString: nonce) != nil else {
            throw GoalGitCustodyObservationV1FactsProducerError.incompleteTerminalEvidence
        }

        guard ["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS"].contains(pmAcceptance.decision),
              pmAcceptance.reviewedCandidate.escrowDigest == nil,
              let candidateDigest = terminalContext.candidateContentDigest,
              candidateDigest.caseInsensitiveCompare(localCandidate.candidateContentDigest) == .orderedSame,
              candidateDigest.caseInsensitiveCompare(pmAcceptance.reviewedCandidate.candidateContentDigest ?? "") == .orderedSame,
              same(pmAcceptance.organizationId, terminalContext.organizationId),
              same(pmAcceptance.workspaceId, terminalContext.workspaceId),
              same(pmAcceptance.goalId, terminalContext.goalId),
              same(pmAcceptance.goalVersionId, terminalContext.goalVersionId),
              same(pmAcceptance.repositoryBindingId, terminalContext.repositoryBindingId),
              same(pmAcceptance.repositoryId, terminalContext.repositoryId),
              same(pmAcceptance.deviceId, terminalContext.deviceId),
              same(pmAcceptance.jobId, terminalContext.engineeringExecutionJobId),
              same(pmAcceptance.executionRunId, terminalContext.executionRunId),
              same(pmAcceptance.terminalProofDigest, terminalContext.terminalProofDigest),
              pmAcceptance.reviewedCandidate.custodyRevision == acceptedAuthority.custodyRevision,
              pmAcceptance.reviewedCandidate.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              pmAcceptance.reviewedCandidate.diffSha256.caseInsensitiveCompare(localCandidate.acceptedDiffSha256) == .orderedSame,
              pmAcceptance.reviewedCandidate.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              pmAcceptance.reviewedCandidate.changedPathsDigest.caseInsensitiveCompare(localCandidate.changedPathsDigest) == .orderedSame,
              terminalContext.changedPathsDigest.caseInsensitiveCompare(localCandidate.changedPathsDigest) == .orderedSame else {
            throw GoalGitCustodyObservationV1FactsProducerError.identityMismatch
        }

        let manifest = acceptedAuthority.manifest
        guard acceptedAuthority.durableEscrowProven == false,
              manifest.durableEscrowProven == false,
              acceptedAuthority.manifest.candidateIdentityPreserved,
              acceptedAuthority.manifest.exactBytesRecovered,
              acceptedAuthority.manifest.status == "ACCEPTED",
              acceptedAuthority.manifest.schemaVersion == 2,
              same(acceptedAuthority.organizationId, terminalContext.organizationId),
              same(acceptedAuthority.workspaceId, terminalContext.workspaceId),
              same(acceptedAuthority.goalId, terminalContext.goalId),
              same(acceptedAuthority.goalVersionId, terminalContext.goalVersionId),
              same(acceptedAuthority.repositoryBindingId, terminalContext.repositoryBindingId),
              same(acceptedAuthority.repositoryId, terminalContext.repositoryId),
              same(acceptedAuthority.deviceId, terminalContext.deviceId),
              same(acceptedAuthority.jobId, terminalContext.engineeringExecutionJobId),
              same(acceptedAuthority.executionRunId, terminalContext.executionRunId),
              same(acceptedAuthority.terminalProofDigest, terminalContext.terminalProofDigest),
              same(manifest.organizationId, terminalContext.organizationId),
              same(manifest.workspaceId, terminalContext.workspaceId),
              same(manifest.goalId, terminalContext.goalId),
              same(manifest.goalVersionId, terminalContext.goalVersionId),
              same(manifest.repositoryBindingId, terminalContext.repositoryBindingId),
              same(manifest.repositoryId, terminalContext.repositoryId),
              same(manifest.deviceId, terminalContext.deviceId),
              same(manifest.jobId, terminalContext.engineeringExecutionJobId),
              same(manifest.executionRunId, terminalContext.executionRunId),
              same(manifest.terminalProofDigest, terminalContext.terminalProofDigest),
              acceptedAuthority.custodyRevision == manifest.custodyRevision,
              acceptedAuthority.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              manifest.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              acceptedAuthority.candidateContentDigest.caseInsensitiveCompare(candidateDigest) == .orderedSame,
              acceptedAuthority.acceptedDiffSha256.caseInsensitiveCompare(localCandidate.acceptedDiffSha256) == .orderedSame,
              acceptedAuthority.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              acceptedAuthority.pmAcceptanceId.caseInsensitiveCompare(pmAcceptance.id) == .orderedSame,
              acceptedAuthority.pmAcceptanceDigest.caseInsensitiveCompare(pmAcceptance.decisionDigest) == .orderedSame,
              manifest.escrowDigest.caseInsensitiveCompare(acceptedAuthority.acceptedEscrowDigest) == .orderedSame,
              manifest.candidateContentDigest.caseInsensitiveCompare(candidateDigest) == .orderedSame,
              manifest.acceptedDiffSha256.caseInsensitiveCompare(localCandidate.acceptedDiffSha256) == .orderedSame,
              manifest.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              acceptedAuthority.reviewEvidenceSetDigest.caseInsensitiveCompare(manifest.reviewEvidenceSetDigest) == .orderedSame,
              acceptedAuthority.verifierEvidenceDigest.caseInsensitiveCompare(manifest.verifierEvidenceDigest) == .orderedSame,
              acceptedAuthority.pmAcceptanceDigest.caseInsensitiveCompare(manifest.pmAcceptanceDigest) == .orderedSame,
              manifest.pmAcceptanceDigest.caseInsensitiveCompare(pmAcceptance.decisionDigest) == .orderedSame,
              manifest.changedPaths == localCandidate.changedPaths,
              manifest.files == localCandidate.files,
              acceptedAuthority.requestDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw GoalGitCustodyObservationV1FactsProducerError.escrowAuthorityMismatch
        }

        let issuedAtFormatter = ISO8601DateFormatter()
        issuedAtFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        issuedAtFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let observation = GoalGitCustodyObservationV1Observation(
            branchRef: branchRef,
            worktreeStatusDigest: worktreeStatusDigest,
            worktreeState: workspace.worktreeState,
            indexState: workspace.indexState,
            currentHead: workspace.currentHead.lowercased(),
            canonicalHead: terminalContext.canonicalHead.lowercased(),
            remoteHead: nil,
            committedSha: nil,
            commitTree: nil,
            expectedParent: nil,
            canonicalAncestors: [],
            remoteAncestors: [],
            uniqueCommits: [],
            changedPaths: localCandidate.changedPaths,
            changedPathsDigest: terminalContext.changedPathsDigest.lowercased(),
            currentCandidateBytesDigest: localCandidate.candidateContentDigest.lowercased(),
            escrowBytesDigest: localCandidate.candidateContentDigest.lowercased(),
            escrowStorageClass: "UNKNOWN",
            escrowManifestDigest: acceptedAuthority.acceptedEscrowDigest.lowercased(),
            remoteObservedAt: nil,
            integrationContainment: "UNKNOWN",
            remoteContainment: "UNKNOWN",
            retirementObservedAt: nil,
            retirementReferenceDigest: nil,
        )
        let facts = GoalGitCustodyObservationV1Facts(
            organizationId: terminalContext.organizationId.lowercased(),
            workspaceId: terminalContext.workspaceId.lowercased(),
            sessionId: terminalContext.sessionId.lowercased(),
            deviceId: terminalContext.deviceId.lowercased(),
            intentId: terminalContext.intentId,
            repositoryId: terminalContext.repositoryId.lowercased(),
            goalId: terminalContext.goalId.lowercased(),
            goalVersionId: terminalContext.goalVersionId.lowercased(),
            repositoryBindingId: terminalContext.repositoryBindingId.lowercased(),
            branch: repository.branch,
            head: repository.head.lowercased(),
            statusDigest: repository.statusDigest.lowercased(),
            worktreeIdentity: repository.worktreeIdentity,
            requestId: requestId.lowercased(),
            nonce: nonce.lowercased(),
            issuedAt: issuedAtFormatter.string(from: now),
            engineeringExecutionJobId: terminalContext.engineeringExecutionJobId.lowercased(),
            executionRunId: terminalContext.executionRunId.lowercased(),
            writerLeaseId: terminalContext.writerLeaseId,
            terminalProofDigest: terminalContext.terminalProofDigest.lowercased(),
            custodyRevision: acceptedAuthority.custodyRevision,
            baselineCommit: terminalContext.expectedHead.lowercased(),
            expectedCommitTreeOid: expectedCommitTreeOid.lowercased(),
            escrowDigest: acceptedAuthority.acceptedEscrowDigest.lowercased(),
            diffSha256: localCandidate.acceptedDiffSha256.lowercased(),
            changedPathsDigest: terminalContext.changedPathsDigest.lowercased(),
            observation: observation,
        )
        guard CloudDeviceClient.isValidGoalGitCustodyObservation(facts),
              facts.observation.currentCandidateBytesDigest == facts.observation.escrowBytesDigest,
              facts.observation.escrowStorageClass == "UNKNOWN" else {
            throw GoalGitCustodyObservationV1FactsProducerError.invalidFacts
        }
        return ValidatedUnsignedGoalGitCustodyObservationV1(facts: facts)
    }

    /// Produces a second, unsigned custody observation from a fresh local Git
    /// readback and a short-lived exact COMMIT_ELIGIBLE admission. Cloud still
    /// derives all proof booleans. No signing, HTTP, or Git mutation occurs here.
    static func producePostCommit(
        from original: GoalGitCustodyObservationV1Facts,
        admission: GoalGitCustodyCommitActionAdmissionV1,
        readback: GoalGitCustodyPostCommitReadbackV1,
        requestId: String = UUID().uuidString.lowercased(),
        nonce: String = UUID().uuidString.lowercased(),
        now: Date = Date(),
    ) throws -> ValidatedUnsignedGoalGitCustodyObservationV1 {
        let digestPattern = "^[a-f0-9]{64}$"
        let terminalContextKey = "\(original.engineeringExecutionJobId.lowercased()):\(original.executionRunId.lowercased())"
        guard CloudDeviceClient.isValidGoalGitCustodyObservation(original),
              admission.isFresh(at: now),
              admission.terminalContextKey == terminalContextKey,
              admission.stateMatchesCommitEligible,
              admission.jobId == original.engineeringExecutionJobId,
              admission.executionRunId == original.executionRunId,
              admission.writerLeaseId == original.writerLeaseId,
              admission.writerEpoch > 0,
              admission.writerFencingToken > 0,
              admission.expectedCommitTreeOid.caseInsensitiveCompare(original.expectedCommitTreeOid) == .orderedSame,
              // The current Cloud custody revision belongs to the action
              // receipt; `original.custodyRevision` belongs to the accepted
              // candidate authority. They are distinct revision domains.
              admission.baselineCommit.caseInsensitiveCompare(original.baselineCommit) == .orderedSame,
              admission.candidateContentDigest.caseInsensitiveCompare(original.observation.currentCandidateBytesDigest) == .orderedSame,
              admission.changedPathsDigest.caseInsensitiveCompare(original.changedPathsDigest) == .orderedSame,
              admission.requestDigest.range(of: digestPattern, options: .regularExpression) != nil,
              admission.observationBindingDigest.range(of: digestPattern, options: .regularExpression) != nil else {
            throw GoalGitCustodyObservationV1FactsProducerError.identityMismatch
        }

        let facts = try makePostCommitFacts(
            from: original,
            readback: readback,
            requestId: requestId,
            nonce: nonce,
            now: now,
        )
        return ValidatedUnsignedGoalGitCustodyObservationV1(facts: facts)
    }

    /// Revalidates a persisted signed request against the exact post-commit
    /// readback without minting a new commit admission. This is used only for
    /// idempotent retry after an ambiguous POST; Cloud still verifies the
    /// original device signature.
    static func postCommitFactsMatch(
        _ facts: GoalGitCustodyObservationV1Facts,
        from original: GoalGitCustodyObservationV1Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
    ) -> Bool {
        let formatter = postCommitTimestampFormatter()
        guard let issuedAt = formatter.date(from: facts.issuedAt),
              formatter.string(from: issuedAt) == facts.issuedAt,
              let expected = try? makePostCommitFacts(
                from: original,
                readback: readback,
                requestId: facts.requestId,
                nonce: facts.nonce,
                now: issuedAt,
              ) else { return false }
        if expected == facts { return true }
        let observed = facts.observation
        guard CloudDeviceClient.isValidGoalGitCustodyObservation(facts),
              let remoteHead = observed.remoteHead,
              let remoteObservedAt = observed.remoteObservedAt,
              formatter.date(from: remoteObservedAt) != nil,
              observed.remoteAncestors.first == remoteHead,
              observed.canonicalAncestors == expected.observation.canonicalAncestors,
              observed.uniqueCommits == expected.observation.uniqueCommits else { return false }

        let containment: GoalGitCustodyContainmentV1 = observed.remoteAncestors.contains(readback.committedSha.lowercased())
            ? .proven : .notProven
        // Rebuild the projection for comparison only. The retained signature
        // and original request identity are rechecked by Cloud on submit.
        let remote = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: "",
            registeredBranch: original.branch,
            registeredRef: "refs/heads/\(original.branch)",
            canonicalHead: readback.committedSha.lowercased(),
            remoteHead: remoteHead,
            remoteObservedAt: remoteObservedAt,
            canonicalAncestors: expected.observation.canonicalAncestors,
            remoteAncestors: observed.remoteAncestors,
            uniqueCommits: expected.observation.uniqueCommits,
            remoteContainment: containment,
            integrationContainment: containment,
        )
        return (try? remote.applying(to: expected)) == facts
    }

    private static func makePostCommitFacts(
        from original: GoalGitCustodyObservationV1Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
        requestId: String,
        nonce: String,
        now: Date,
    ) throws -> GoalGitCustodyObservationV1Facts {
        let previous = original.observation
        let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"
        let digestPattern = "^[a-f0-9]{64}$"
        let shaValues = [readback.currentHead, readback.canonicalHead, readback.committedSha,
                         readback.commitTree, readback.expectedParent, readback.candidateContentDigest]
        guard CloudDeviceClient.isValidGoalGitCustodyObservation(original),
              shaValues.allSatisfy({ $0.range(of: commitPattern, options: .regularExpression) != nil }),
              readback.expectedParent.caseInsensitiveCompare(original.baselineCommit) == .orderedSame,
              readback.commitTree.caseInsensitiveCompare(original.expectedCommitTreeOid) == .orderedSame,
              readback.committedSha.caseInsensitiveCompare(readback.canonicalHead) == .orderedSame,
              readback.currentHead.caseInsensitiveCompare(readback.canonicalHead) == .orderedSame,
              readback.canonicalAncestors.count <= 256,
              Set(readback.canonicalAncestors.map { $0.lowercased() }).count == readback.canonicalAncestors.count,
              readback.canonicalAncestors.allSatisfy({ $0.range(of: commitPattern, options: .regularExpression) != nil }),
              readback.canonicalAncestors.contains(where: { $0.caseInsensitiveCompare(original.baselineCommit) == .orderedSame }),
              readback.uniqueCommits == [readback.committedSha.lowercased()],
              readback.indexState == "EMPTY",
              ["CLEAN", "DIRTY"].contains(readback.worktreeState),
              readback.worktreeStatusDigest.range(of: digestPattern, options: .regularExpression) != nil,
              readback.changedPaths == previous.changedPaths,
              readback.changedPathsDigest.caseInsensitiveCompare(original.changedPathsDigest) == .orderedSame,
              readback.candidateContentDigest.caseInsensitiveCompare(previous.currentCandidateBytesDigest) == .orderedSame,
              UUID(uuidString: requestId) != nil,
              UUID(uuidString: nonce) != nil else {
            throw GoalGitCustodyObservationV1FactsProducerError.identityMismatch
        }

        let issuedAtFormatter = ISO8601DateFormatter()
        issuedAtFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        issuedAtFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let observation = GoalGitCustodyObservationV1Observation(
            branchRef: previous.branchRef,
            worktreeStatusDigest: readback.worktreeStatusDigest.lowercased(),
            worktreeState: readback.worktreeState,
            indexState: readback.indexState,
            currentHead: readback.currentHead.lowercased(),
            canonicalHead: readback.canonicalHead.lowercased(),
            remoteHead: nil,
            committedSha: readback.committedSha.lowercased(),
            commitTree: readback.commitTree.lowercased(),
            expectedParent: readback.expectedParent.lowercased(),
            canonicalAncestors: readback.canonicalAncestors.map { $0.lowercased() },
            remoteAncestors: [],
            uniqueCommits: readback.uniqueCommits.map { $0.lowercased() },
            changedPaths: readback.changedPaths,
            changedPathsDigest: readback.changedPathsDigest.lowercased(),
            currentCandidateBytesDigest: previous.currentCandidateBytesDigest.lowercased(),
            escrowBytesDigest: previous.escrowBytesDigest.lowercased(),
            escrowStorageClass: previous.escrowStorageClass,
            escrowManifestDigest: previous.escrowManifestDigest,
            remoteObservedAt: nil,
            integrationContainment: "UNKNOWN",
            remoteContainment: "UNKNOWN",
            retirementObservedAt: nil,
            retirementReferenceDigest: nil,
        )
        let facts = GoalGitCustodyObservationV1Facts(
            organizationId: original.organizationId,
            workspaceId: original.workspaceId,
            sessionId: original.sessionId,
            deviceId: original.deviceId,
            intentId: original.intentId,
            repositoryId: original.repositoryId,
            goalId: original.goalId,
            goalVersionId: original.goalVersionId,
            repositoryBindingId: original.repositoryBindingId,
            branch: original.branch,
            head: original.head,
            statusDigest: original.statusDigest,
            worktreeIdentity: original.worktreeIdentity,
            requestId: requestId.lowercased(),
            nonce: nonce.lowercased(),
            issuedAt: issuedAtFormatter.string(from: now),
            engineeringExecutionJobId: original.engineeringExecutionJobId,
            executionRunId: original.executionRunId,
            writerLeaseId: original.writerLeaseId,
            terminalProofDigest: original.terminalProofDigest,
            custodyRevision: original.custodyRevision,
            baselineCommit: original.baselineCommit,
            expectedCommitTreeOid: original.expectedCommitTreeOid,
            escrowDigest: original.escrowDigest,
            diffSha256: original.diffSha256,
            changedPathsDigest: original.changedPathsDigest,
            observation: observation,
        )
        guard CloudDeviceClient.isValidGoalGitCustodyObservation(facts),
              facts.observation.currentCandidateBytesDigest == facts.observation.escrowBytesDigest else {
            throw GoalGitCustodyObservationV1FactsProducerError.invalidFacts
        }
        return facts
    }

    private static func postCommitTimestampFormatter() -> ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }

    static func addingExternalDurableAdmission(
        _ admission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        to unsignedFacts: ValidatedUnsignedGoalGitCustodyObservationV1,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) throws -> ValidatedUnsignedGoalGitCustodyObservationV1 {
        guard terminalContext.isValid,
              unsignedFacts.facts.engineeringExecutionJobId == terminalContext.engineeringExecutionJobId,
              unsignedFacts.facts.executionRunId == terminalContext.executionRunId,
              admission.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext) else {
            throw GoalGitCustodyObservationV1FactsProducerError.escrowAuthorityMismatch
        }

        let current = unsignedFacts.facts
        let previous = current.observation
        let observation = GoalGitCustodyObservationV1Observation(
            branchRef: previous.branchRef,
            worktreeStatusDigest: previous.worktreeStatusDigest,
            worktreeState: previous.worktreeState,
            indexState: previous.indexState,
            currentHead: previous.currentHead,
            canonicalHead: previous.canonicalHead,
            remoteHead: previous.remoteHead,
            committedSha: previous.committedSha,
            commitTree: previous.commitTree,
            expectedParent: previous.expectedParent,
            canonicalAncestors: previous.canonicalAncestors,
            remoteAncestors: previous.remoteAncestors,
            uniqueCommits: previous.uniqueCommits,
            changedPaths: previous.changedPaths,
            changedPathsDigest: previous.changedPathsDigest,
            currentCandidateBytesDigest: previous.currentCandidateBytesDigest,
            escrowBytesDigest: previous.escrowBytesDigest,
            escrowStorageClass: "EXTERNAL_DURABLE",
            escrowManifestDigest: acceptedAuthority.acceptedEscrowDigest.lowercased(),
            remoteObservedAt: previous.remoteObservedAt,
            integrationContainment: previous.integrationContainment,
            remoteContainment: previous.remoteContainment,
            retirementObservedAt: previous.retirementObservedAt,
            retirementReferenceDigest: previous.retirementReferenceDigest,
        )
        let facts = GoalGitCustodyObservationV1Facts(
            organizationId: current.organizationId,
            workspaceId: current.workspaceId,
            sessionId: current.sessionId,
            deviceId: current.deviceId,
            intentId: current.intentId,
            repositoryId: current.repositoryId,
            goalId: current.goalId,
            goalVersionId: current.goalVersionId,
            repositoryBindingId: current.repositoryBindingId,
            branch: current.branch,
            head: current.head,
            statusDigest: current.statusDigest,
            worktreeIdentity: current.worktreeIdentity,
            requestId: current.requestId,
            nonce: current.nonce,
            issuedAt: current.issuedAt,
            engineeringExecutionJobId: current.engineeringExecutionJobId,
            executionRunId: current.executionRunId,
            writerLeaseId: current.writerLeaseId,
            terminalProofDigest: current.terminalProofDigest,
            custodyRevision: current.custodyRevision,
            baselineCommit: current.baselineCommit,
            expectedCommitTreeOid: current.expectedCommitTreeOid,
            escrowDigest: current.escrowDigest,
            diffSha256: current.diffSha256,
            changedPathsDigest: current.changedPathsDigest,
            observation: observation,
        )
        guard CloudDeviceClient.isValidGoalGitCustodyObservation(facts),
              admission.authorizes(facts: facts, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext) else {
            throw GoalGitCustodyObservationV1FactsProducerError.escrowAuthorityMismatch
        }
        return ValidatedUnsignedGoalGitCustodyObservationV1(facts: facts)
    }

    private static func same(_ lhs: String, _ rhs: String) -> Bool {
        lhs.caseInsensitiveCompare(rhs) == .orderedSame
    }
}
