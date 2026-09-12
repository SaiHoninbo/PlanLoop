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
        worktreeIdentityDigest: String? = nil,
        filesystemDeviceId: String? = nil,
        filesystemInode: String? = nil,
    ) -> Data {
        precondition((filesystemDeviceId == nil) == (filesystemInode == nil), "filesystem device/inode must be supplied together")
        var fields: [(String, String)] = [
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
        ]
        if let worktreeIdentityDigest {
            fields.insert(("observation_id", "null"), at: 9)
            fields.insert(("observation_observed_at", "null"), at: 10)
            fields.insert(("observation_coherence", "null"), at: 11)
            fields.insert(("worktree_identity_digest", worktreeIdentityDigest), at: 12)
        }
        if let filesystemDeviceId, let filesystemInode {
            let index = worktreeIdentityDigest == nil ? 9 : 13
            fields.insert(("filesystem_device_id", filesystemDeviceId), at: index)
            fields.insert(("filesystem_inode", filesystemInode), at: index + 1)
        }
        return canonicalBytes(domain: "ENGINEERING_WORK_STATUS_OBSERVATION", fields: fields)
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
