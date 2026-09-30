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
