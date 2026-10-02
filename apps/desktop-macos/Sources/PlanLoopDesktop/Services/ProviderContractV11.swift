import CryptoKit
import Foundation

enum ProviderContractV11 {
    static func canonicalBytes(domain: String, fields: [(String, String)]) -> Data {
        var data = Data("PLANLOOP_\(domain)_V1.1\n".utf8)
        for (name, value) in fields {
            appendLengthPrefixed(name, to: &data)
            appendLengthPrefixed(value, to: &data)
        }
        return data
    }

    static func deviceProofBytes(
        organizationId: String,
        workspaceId: String,
        deviceId: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) -> Data {
        canonicalBytes(domain: "DEVICE_PROOF", fields: [
            ("organization_id", organizationId),
            ("workspace_id", workspaceId),
            ("device_id", deviceId),
            ("challenge_id", challengeId),
            ("nonce", nonce),
            ("issued_at", issuedAt),
        ])
    }

    static func heartbeatBytes(
        organizationId: String,
        deviceId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) -> Data {
        canonicalBytes(domain: "HEARTBEAT", fields: [
            ("organization_id", organizationId),
            ("device_id", deviceId),
            ("issued_at", issuedAt),
            ("nonce", nonce),
            ("status", status),
            ("runtime_version", runtimeVersion),
        ])
    }

    static func engineeringWorkStatusObservationBytes(
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        intentId: String,
        currentBranch: String?,
        currentHead: String?,
        currentStatusDigest: String?,
        requestId: String,
        nonce: String,
        issuedAt: String,
    ) -> Data {
        canonicalBytes(domain: "ENGINEERING_WORK_STATUS_OBSERVATION", fields: [
            ("request_version", "1"),
            ("organization_id", organizationId),
            ("workspace_id", workspaceId),
            ("session_id", sessionId),
            ("device_id", deviceId),
            ("intent_id", intentId),
            ("current_branch", currentBranch ?? "null"),
            ("current_head", currentHead ?? "null"),
            ("current_status_digest", currentStatusDigest ?? "null"),
            ("request_id", requestId),
            ("nonce", nonce),
            ("issued_at", issuedAt),
            ("http_method", "GET"),
            ("request_path", "/v1/engineering-work-status"),
        ])
    }

    /// Canonical bytes for the explicitly discriminated CURRENT worktree
    /// observation contract.  This is intentionally a separate helper and
    /// domain: callers that still use `engineeringWorkStatusObservationBytes`
    /// continue to produce the byte-for-byte V1 repository-only proof.
    ///
    /// `deviceId` is the enrolled PlanLoop signing identity.  The worktree
    /// `device` value is the filesystem device identity and must not be
    /// conflated with it.
    static func engineeringWorkStatusObservationV2Bytes(
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        intentId: String,
        repositoryId: String?,
        goalId: String?,
        goalVersionId: String?,
        goalRepoBindingId: String?,
        currentBranch: String?,
        currentHead: String?,
        currentStatusDigest: String?,
        worktreePathDigest: String?,
        worktreeDevice: String?,
        worktreeInode: String?,
        worktreeLocationRevision: Int?,
        requestId: String,
        nonce: String,
        issuedAt: String,
    ) -> Data {
        canonicalBytes(domain: "ENGINEERING_WORK_STATUS_OBSERVATION_V2", fields: [
            ("request_version", "2"),
            ("proof_version", "V2"),
            ("organization_id", organizationId),
            ("workspace_id", workspaceId),
            ("session_id", sessionId),
            ("device_id", deviceId),
            ("intent_id", intentId),
            ("repository_id", repositoryId ?? "null"),
            ("goal_id", goalId ?? "null"),
            ("goal_version_id", goalVersionId ?? "null"),
            ("goal_repo_binding_id", goalRepoBindingId ?? "null"),
            ("current_branch", currentBranch ?? "null"),
            ("current_head", currentHead ?? "null"),
            ("current_status_digest", currentStatusDigest ?? "null"),
            ("worktree_path_digest", worktreePathDigest ?? "null"),
            ("worktree_device", worktreeDevice ?? "null"),
            ("worktree_inode", worktreeInode ?? "null"),
            ("worktree_location_revision", worktreeLocationRevision.map(String.init) ?? "null"),
            ("request_id", requestId),
            ("nonce", nonce),
            ("issued_at", issuedAt),
            ("http_method", "GET"),
            ("request_path", "/v1/engineering-work-status"),
        ])
    }

    /// Canonical bytes for the admission-specific signed repository proof.
    /// This deliberately has its own domain, purpose, method, and route; a
    /// Work Status V2 signature cannot be replayed as an execution admission.
    static func executionAdmissionObservationV1Bytes(
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        intentId: String,
        repositoryId: String?,
        goalId: String?,
        goalVersionId: String?,
        repositoryBindingId: String?,
        branch: String?,
        head: String?,
        statusDigest: String?,
        worktreePathDigest: String?,
        worktreeDevice: String?,
        worktreeInode: String?,
        worktreeLocationRevision: Int?,
        requestId: String,
        nonce: String,
        issuedAt: String,
    ) -> Data {
        canonicalBytes(header: "PLANLOOP_EXECUTION_ADMISSION_OBSERVATION_V1", fields: [
            ("request_version", "1"),
            ("purpose", "EXECUTION_ADMISSION"),
            ("organization_id", organizationId),
            ("workspace_id", workspaceId),
            ("session_id", sessionId),
            ("device_id", deviceId),
            ("intent_id", intentId),
            ("repository_id", repositoryId ?? "null"),
            ("goal_id", goalId ?? "null"),
            ("goal_version_id", goalVersionId ?? "null"),
            ("repository_binding_id", repositoryBindingId ?? "null"),
            ("branch", branch ?? "null"),
            ("head", head ?? "null"),
            ("status_digest", statusDigest ?? "null"),
            ("worktree_path_digest", worktreePathDigest ?? "null"),
            ("worktree_device", worktreeDevice ?? "null"),
            ("worktree_inode", worktreeInode ?? "null"),
            ("worktree_location_revision", worktreeLocationRevision.map(String.init) ?? "null"),
            ("request_id", requestId),
            ("nonce", nonce),
            ("issued_at", issuedAt),
            ("http_method", "POST"),
            ("request_path", "/v1/execution-admissions"),
        ])
    }

    /// Canonical bytes for the independently purpose-bound Goal Git custody
    /// observation. The shared fixture locks this field order against the
    /// Cloud/TypeScript verifier contract.
    static func goalGitCustodyObservationV1Bytes(facts: GoalGitCustodyObservationV1Facts) -> Data {
        let observation = facts.observation
        return canonicalBytes(header: "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_V1", fields: [
            ("request_version", "1"),
            ("purpose", "GOAL_GIT_CUSTODY_OBSERVATION"),
            ("organization_id", facts.organizationId.lowercased()),
            ("workspace_id", facts.workspaceId.lowercased()),
            ("session_id", facts.sessionId.lowercased()),
            ("device_id", facts.deviceId.lowercased()),
            ("intent_id", facts.intentId),
            ("repository_id", facts.repositoryId.lowercased()),
            ("goal_id", facts.goalId.lowercased()),
            ("goal_version_id", facts.goalVersionId.lowercased()),
            ("repository_binding_id", facts.repositoryBindingId.lowercased()),
            ("branch", facts.branch),
            ("head", facts.head.lowercased()),
            ("status_digest", facts.statusDigest.lowercased()),
            ("worktree_path_digest", facts.worktreeIdentity.pathDigest.lowercased()),
            ("worktree_device", facts.worktreeIdentity.device),
            ("worktree_inode", facts.worktreeIdentity.inode),
            ("worktree_location_revision", String(facts.worktreeIdentity.locationRevision)),
            ("request_id", facts.requestId),
            ("nonce", facts.nonce),
            ("issued_at", facts.issuedAt),
            ("engineering_execution_job_id", facts.engineeringExecutionJobId.lowercased()),
            ("execution_run_id", facts.executionRunId.lowercased()),
            ("writer_lease_id", facts.writerLeaseId),
            ("terminal_proof_digest", facts.terminalProofDigest.lowercased()),
            ("custody_revision", String(facts.custodyRevision)),
            ("baseline_commit", facts.baselineCommit.lowercased()),
            ("escrow_digest", facts.escrowDigest.lowercased()),
            ("diff_sha256", facts.diffSha256.lowercased()),
            ("changed_paths_digest", facts.changedPathsDigest.lowercased()),
            ("branch_ref", observation.branchRef ?? "null"),
            ("worktree_status_digest", observation.worktreeStatusDigest?.lowercased() ?? "null"),
            ("worktree_state", observation.worktreeState),
            ("index_state", observation.indexState),
            ("current_head", observation.currentHead?.lowercased() ?? "null"),
            ("canonical_head", observation.canonicalHead?.lowercased() ?? "null"),
            ("remote_head", observation.remoteHead?.lowercased() ?? "null"),
            ("committed_sha", observation.committedSha?.lowercased() ?? "null"),
            ("commit_tree", observation.commitTree?.lowercased() ?? "null"),
            ("expected_parent", observation.expectedParent?.lowercased() ?? "null"),
            ("canonical_ancestors", compactJSONStringArray(observation.canonicalAncestors.map { $0.lowercased() })),
            ("remote_ancestors", compactJSONStringArray(observation.remoteAncestors.map { $0.lowercased() })),
            ("unique_commits", compactJSONStringArray(observation.uniqueCommits.map { $0.lowercased() })),
            ("changed_paths", compactJSONStringArray(observation.changedPaths)),
            ("current_candidate_bytes_digest", observation.currentCandidateBytesDigest.lowercased()),
            ("escrow_bytes_digest", observation.escrowBytesDigest.lowercased()),
            ("escrow_storage_class", observation.escrowStorageClass),
            ("escrow_manifest_digest", observation.escrowManifestDigest?.lowercased() ?? "null"),
            ("remote_observed_at", observation.remoteObservedAt ?? "null"),
            ("integration_containment", observation.integrationContainment),
            ("remote_containment", observation.remoteContainment),
            ("retirement_observed_at", observation.retirementObservedAt ?? "null"),
            ("retirement_reference_digest", observation.retirementReferenceDigest?.lowercased() ?? "null"),
            ("http_method", "POST"),
            ("request_path", "/v1/goals/\(facts.goalId.lowercased())/git-custody/observations"),
        ])
    }

    private static func compactJSONStringArray(_ values: [String]) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        guard let data = try? encoder.encode(values), let value = String(data: data, encoding: .utf8) else { return "[]" }
        return value
    }

    private static func canonicalBytes(header: String, fields: [(String, String)]) -> Data {
        var data = Data("\(header)\n".utf8)
        for (name, value) in fields {
            appendLengthPrefixed(name, to: &data)
            appendLengthPrefixed(value, to: &data)
        }
        return data
    }

    private static func appendLengthPrefixed(_ value: String, to data: inout Data) {
        let bytes = Data(value.utf8)
        data.append(Data("\(bytes.count):".utf8))
        data.append(bytes)
    }
}

extension Data {
    var base64URL: String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
