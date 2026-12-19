import CryptoKit
import Foundation

enum CandidateContentIdentityV1Error: Error {
    case invalidBaselineCommit
    case emptyBinaryPatch
    case candidateFileCountOutOfRange
    case invalidCandidatePath
    case duplicateCandidatePath
}

enum ProviderContractV11 {
    static func canonicalBytes(domain: String, fields: [(String, String)]) -> Data {
        var data = Data("PLANLOOP_\(domain)_V1.1\n".utf8)
        for (name, value) in fields {
            appendLengthPrefixed(name, to: &data)
            appendLengthPrefixed(value, to: &data)
        }
        return data
    }

    static func payloadDigest(canonicalJSON: String) -> String {
        let bytes = canonicalBytes(domain: "EXECUTION_COMPANION_BRIDGE", fields: [("payload", canonicalJSON)])
        return SHA256.hash(data: bytes).map { String(format: "%02x", Int($0)) }.joined()
    }

    /// Canonical bytes for a candidate-free Writer Lease no-change observation.
    /// This field order and header match the Shared Contracts verifier exactly.
    static func writerLeaseNoChangeObservationV1Bytes(facts: WriterLeaseNoChangeObservationFactsV1) -> Data {
        let status = facts.sourceStatus
        return canonicalBytes(header: "PLANLOOP_WRITER_LEASE_NO_CHANGE_OBSERVATION_V1", fields: [
            ("request_version", "1"),
            ("purpose", "WRITER_LEASE_NO_CHANGE_OBSERVATION"),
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
            ("request_id", facts.requestId.lowercased()),
            ("nonce", facts.nonce),
            ("issued_at", facts.issuedAt),
            ("engineering_execution_job_id", facts.engineeringExecutionJobId.lowercased()),
            ("execution_run_id", facts.executionRunId.lowercased()),
            ("writer_lease_id", facts.writerLeaseId),
            ("writer_epoch", String(facts.writerEpoch)),
            ("writer_fencing_token", String(facts.writerFencingToken)),
            ("writer_lease_digest", facts.writerLeaseDigest.lowercased()),
            ("expected_head", facts.expectedHead.lowercased()),
            ("terminal_proof_digest", facts.terminalProofDigest.lowercased()),
            ("terminal_status", facts.terminalStatus),
            ("terminal_changed_paths_digest", facts.terminalChangedPathsDigest.lowercased()),
            ("terminal_workspace_observation_digest", facts.terminalWorkspaceObservationDigest.lowercased()),
            ("status_policy_version", status.policyVersion),
            ("git_status_output_digest", status.gitStatusOutputDigest.lowercased()),
            ("index_state", status.indexState),
            ("worktree_state", status.worktreeState),
            ("changed_paths", compactJSONStringArray(status.changedPaths)),
            ("changed_paths_digest", status.changedPathsDigest.lowercased()),
            ("generated_metadata_paths", compactJSONStringArray(status.generatedMetadataPaths)),
            ("generated_metadata_paths_digest", status.generatedMetadataPathsDigest.lowercased()),
            ("untracked_state", status.untrackedState),
            ("untracked_paths", compactJSONStringArray(status.untrackedPaths)),
            ("untracked_paths_digest", status.untrackedPathsDigest.lowercased()),
            ("ignored_paths", compactJSONStringArray(status.ignoredPaths)),
            ("ignored_paths_digest", status.ignoredPathsDigest.lowercased()),
            ("submodule_state", status.submoduleState),
            ("submodule_status_digest", status.submoduleStatusDigest.lowercased()),
            ("http_method", "POST"),
            ("request_path", "/v1/goals/\(facts.goalId.lowercased())/writer-lease/no-change-closures"),
        ])
    }


    /// Canonical Ed25519 proof for the exact same-Run WriterLease renewal
    /// contract shared with Cloud. Keep field order and endpoint binding in
    /// sync with `writerLeaseRenewalV1.ts`.
    static func writerLeaseRenewalProofV1Bytes(
        facts: DesktopWriterLeaseRenewalProofFactsV1,
    ) -> Data {
        canonicalBytes(domain: "WRITER_LEASE_RENEWAL_PROOF", fields: [
            ("purpose", "PLANLOOP_WRITER_LEASE_RENEWAL_V1"),
            ("http_method", "POST"),
            ("request_path", "/v1/writer-leases/renew"),
            ("organization_id", facts.organizationId),
            ("workspace_id", facts.workspaceId),
            ("session_id", facts.sessionId),
            ("device_id", facts.deviceId),
            ("goal_id", facts.goalId),
            ("goal_version_id", facts.goalVersionId),
            ("repository_id", facts.repositoryId),
            ("repository_binding_id", facts.repositoryBindingId),
            ("job_id", facts.jobId),
            ("execution_run_id", facts.executionRunId),
            ("lease_id", facts.leaseId),
            ("expected_epoch", String(facts.expectedEpoch)),
            ("expected_fencing_token", String(facts.expectedFencingToken)),
            ("expected_expires_at", facts.expectedExpiresAt),
            ("expected_renew_by", facts.expectedRenewBy),
            ("request_id", facts.requestId),
            ("nonce", facts.nonce),
            ("issued_at", facts.issuedAt),
            ("location_revision", String(facts.locationRevision)),
            ("location_path_digest", facts.locationPathDigest),
        ])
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
        unstartedRecovery: DesktopUnstartedWriterRecoveryProof? = nil,
    ) -> Data {
        let recoveryFields: [(String, String)] = unstartedRecovery.map {
            [("job_id", $0.jobId), ("execution_run_id", $0.executionRunId),
             ("predecessor_lease_id", $0.predecessorLeaseId), ("companion_observation_digest", $0.companionObservationDigest)]
        } ?? []
        return canonicalBytes(header: unstartedRecovery == nil
            ? "PLANLOOP_EXECUTION_ADMISSION_OBSERVATION_V1" : "PLANLOOP_UNSTARTED_EXECUTION_ADMISSION_V1", fields: [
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
        ] + recoveryFields + [
            ("http_method", "POST"),
            ("request_path", "/v1/execution-admissions"),
        ])
    }

    /// Canonical content identity for a candidate. Inputs must already be an
    /// eligible candidate file set; this binds exact content but does not
    /// establish PM acceptance, escrow durability, or storage authority.
    static func candidateContentIdentityV1Bytes(
        baselineCommit: String,
        binaryPatch: Data,
        files: [(path: String, bytes: Data)],
    ) throws -> Data {
        guard !hasECMAScriptTrimWhitespaceAtEdges(baselineCommit) else {
            throw CandidateContentIdentityV1Error.invalidBaselineCommit
        }
        let baseline = baselineCommit.lowercased()
        guard (baseline.utf8.count == 40 || baseline.utf8.count == 64),
              baseline.utf8.allSatisfy(isASCIIHexDigit) else {
            throw CandidateContentIdentityV1Error.invalidBaselineCommit
        }
        guard !binaryPatch.isEmpty else {
            throw CandidateContentIdentityV1Error.emptyBinaryPatch
        }
        guard !files.isEmpty, files.count <= 2_048 else {
            throw CandidateContentIdentityV1Error.candidateFileCountOutOfRange
        }

        let normalizedFiles = try files.map { file -> (path: String, bytes: Data) in
            let path = try candidateContentIdentityV1Path(file.path)
            return (path, file.bytes)
        }.sorted { left, right in
            left.path.utf8.lexicographicallyPrecedes(right.path.utf8)
        }
        guard Set(normalizedFiles.map { $0.path }).count == normalizedFiles.count else {
            throw CandidateContentIdentityV1Error.duplicateCandidatePath
        }

        var fields: [(String, String)] = [
            ("baseline_commit", baseline),
            ("binary_patch_sha256", sha256Hex(binaryPatch)),
            ("file_count", String(normalizedFiles.count)),
        ]
        for (index, file) in normalizedFiles.enumerated() {
            let prefix = String(format: "file_%06d", index)
            fields.append(("\(prefix)_path", file.path))
            fields.append(("\(prefix)_byte_length", String(file.bytes.count)))
            fields.append(("\(prefix)_sha256", sha256Hex(file.bytes)))
        }
        return canonicalBytes(header: "PLANLOOP_CANDIDATE_CONTENT_IDENTITY_V1", fields: fields)
    }

    /// SHA-256 of Candidate Content Identity V1 canonical bytes.
    static func candidateContentIdentityV1Digest(
        baselineCommit: String,
        binaryPatch: Data,
        files: [(path: String, bytes: Data)],
    ) throws -> String {
        sha256Hex(try candidateContentIdentityV1Bytes(
            baselineCommit: baselineCommit,
            binaryPatch: binaryPatch,
            files: files,
        ))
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
            ("expected_commit_tree_oid", facts.expectedCommitTreeOid.lowercased()),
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

    private static func candidateContentIdentityV1Path(_ value: String) throws -> String {
        guard !value.isEmpty,
              value.utf8.elementsEqual(value.precomposedStringWithCanonicalMapping.utf8),
              !hasECMAScriptTrimWhitespaceAtEdges(value),
              value.utf8.count <= 512,
              !value.hasPrefix("/"),
              !value.contains("\\"),
              !value.contains("\0"),
              !value.split(separator: "/", omittingEmptySubsequences: false)
                .contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }),
              value != ".git",
              !value.hasPrefix(".git/") else {
            throw CandidateContentIdentityV1Error.invalidCandidatePath
        }
        return value
    }

    private static func isASCIIHexDigit(_ byte: UInt8) -> Bool {
        (48...57).contains(byte) || (97...102).contains(byte)
    }

    private static func hasECMAScriptTrimWhitespaceAtEdges(_ value: String) -> Bool {
        guard let first = value.unicodeScalars.first?.value,
              let last = value.unicodeScalars.last?.value else {
            return true
        }
        return isECMAScriptTrimWhitespace(first) || isECMAScriptTrimWhitespace(last)
    }

    private static func isECMAScriptTrimWhitespace(_ scalar: UInt32) -> Bool {
        (0x0009...0x000D).contains(scalar) ||
            scalar == 0x0020 || scalar == 0x00A0 || scalar == 0x1680 ||
            (0x2000...0x200A).contains(scalar) ||
            scalar == 0x2028 || scalar == 0x2029 || scalar == 0x202F ||
            scalar == 0x205F || scalar == 0x3000 || scalar == 0xFEFF
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", Int($0)) }.joined()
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
