import Foundation

enum DesktopExecutionOwnerProtocolV2 {
    static let version = 2
    static let operations: Set<String> = [
        "execution.runtime-context.read",
        "execution.authority.read",
        "execution.authority.terminal",
        "execution.authority.release",
    ]
    static let rejectionCodes: Set<String> = [
        "INVALID_REQUEST", "UNSUPPORTED_VERSION", "UNSUPPORTED_OPERATION", "BINDING_MISMATCH",
        "ADMISSION_MISMATCH", "REQUEST_EXPIRED", "OWNER_NOT_READY", "AUTHORITY_STALE",
        "LEASE_NOT_ACTIVE", "TERMINAL_REJECTED", "RELEASE_REJECTED",
    ]

    struct Identity: Equatable, Sendable {
        let bindingId: String
        let admissionRequestId: String
        let workspaceId: String
        let sessionId: String
        let deviceId: String
        let repositoryId: String
        let goalId: String
        let authorityRevision: Int
        let executionRunId: String
        let goalVersionId: String
        let planVersionId: String
        let repositoryBindingId: String
        let leaseId: String
        let scopeDigest: String
        let expectedHead: String
        let epoch: Int
        let fencingToken: Int
    }

    struct TerminalProof: Equatable, Sendable {
        let threadId: String
        let turnId: String
        let status: String
        let expectedLeaseDigest: String
        let terminalProofDigest: String
        let canonicalHead: String
        let changedPathsDigest: String
        let testSummary: String?
        let buildSummary: String?
        var candidateContentDigest: String? = nil
        var workspaceObservation: WorkspaceObservation? = nil
        var integrationCustodyRevision: Int? = nil
    }

    struct WorkspaceIdentity: Codable, Equatable, Sendable {
        let pathDigest: String
        let device: String
        let inode: String
    }

    struct WorkspaceObservation: Codable, Equatable, Sendable {
        let branchRef: String?
        let worktreeStatusDigest: String?
        let worktreeState: String
        let indexState: String
        let currentHead: String
        let workspaceIdentity: WorkspaceIdentity?
    }

    struct Request: Equatable, Sendable {
        let requestId: String
        let operation: String
        let requestedAt: String
        let requestExpiresAt: String
        let identity: Identity
        let requestedPaths: [String]?
        let terminalProof: TerminalProof?
    }

    static func isV2Frame(_ data: Data) -> Bool {
        guard let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return value["protocolVersion"] as? Int == version
    }

    static func decodeRequest(_ data: Data, now: Date = Date()) throws -> Request {
        guard data.count <= 64 * 1024,
              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw ParseError.invalidRequest }
        guard root["protocolVersion"] as? Int == version else { throw ParseError.unsupportedVersion }
        guard let operation = root["operation"] as? String, operations.contains(operation) else { throw ParseError.unsupportedOperation }
        let common: Set<String> = ["protocolVersion", "requestId", "operation", "requestedAt", "requestExpiresAt", "identity"]
        let expected: Set<String>
        switch operation {
        case "execution.runtime-context.read": expected = common.union(["requestedPaths"])
        case "execution.authority.read": expected = common
        default: expected = common.union(["terminalProof"])
        }
        guard Set(root.keys) == expected,
              let requestId = root["requestId"] as? String, isUUID(requestId),
              let requestedAt = root["requestedAt"] as? String, let issued = timestamp(requestedAt),
              let requestExpiresAt = root["requestExpiresAt"] as? String, let expires = timestamp(requestExpiresAt),
              issued <= now.addingTimeInterval(30), expires > now, expires > issued, expires.timeIntervalSince(issued) <= 30 else {
            throw ParseError.invalidRequest
        }
        let identity = try parseIdentity(root["identity"])
        let paths: [String]?
        if operation == "execution.runtime-context.read" {
            guard let values = root["requestedPaths"] as? [String], !values.isEmpty, values.count <= 64,
                  Set(values).count == values.count,
                  values.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 512 && !$0.hasPrefix("/") && !$0.contains("\\") && !$0.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) }) else {
                throw ParseError.invalidRequest
            }
            paths = values
        } else {
            paths = nil
        }
        let proof: TerminalProof?
        if operation == "execution.authority.terminal" || operation == "execution.authority.release" {
            let isRelease = operation == "execution.authority.release"
            let terminalProofBaseKeys: Set<String> = ["threadId", "turnId", "status", "expectedLeaseDigest", "terminalProofDigest", "canonicalHead", "changedPathsDigest", "testSummary", "buildSummary"]
            let terminalProofCandidateKeys = terminalProofBaseKeys.union(["candidateContentDigest"])
            let terminalProofWorkspaceKeys = terminalProofBaseKeys.union(["workspaceObservation"])
            let terminalProofCandidateAndWorkspaceKeys = terminalProofBaseKeys.union(["candidateContentDigest", "workspaceObservation"])
            let releaseKeySets = [terminalProofBaseKeys, terminalProofCandidateKeys, terminalProofWorkspaceKeys, terminalProofCandidateAndWorkspaceKeys].map { $0.union(["integrationCustodyRevision"]) }
            let proofKeySets = isRelease ? releaseKeySets : [terminalProofBaseKeys, terminalProofCandidateKeys, terminalProofWorkspaceKeys, terminalProofCandidateAndWorkspaceKeys]
            guard let value = root["terminalProof"] as? [String: Any],
                  proofKeySets.contains(Set(value.keys)),
                  let threadId = value["threadId"] as? String, isIdentifier(threadId),
                  let turnId = value["turnId"] as? String, isIdentifier(turnId),
                  let status = value["status"] as? String, ["completed", "interrupted", "failed", "cancelled"].contains(status),
                  let expectedLeaseDigest = value["expectedLeaseDigest"] as? String, isDigest(expectedLeaseDigest),
                  let terminalProofDigest = value["terminalProofDigest"] as? String, isDigest(terminalProofDigest),
                  let canonicalHead = value["canonicalHead"] as? String, isHead(canonicalHead),
                  let changedPathsDigest = value["changedPathsDigest"] as? String, isDigest(changedPathsDigest),
                  let testSummary = optionalSummary(value["testSummary"], field: "testSummary"),
                  let buildSummary = optionalSummary(value["buildSummary"], field: "buildSummary") else {
                throw ParseError.invalidRequest
            }
            let candidateContentDigest: String?
            if value["candidateContentDigest"] != nil {
                guard let parsed = value["candidateContentDigest"] as? String, isDigest(parsed) else {
                    throw ParseError.invalidRequest
                }
                candidateContentDigest = parsed
            } else {
                candidateContentDigest = nil
            }
            let workspaceObservation: WorkspaceObservation?
            if value["workspaceObservation"] != nil {
                workspaceObservation = try parseWorkspaceObservation(value["workspaceObservation"], canonicalHead: canonicalHead)
            } else {
                workspaceObservation = nil
            }
            let integrationCustodyRevision: Int?
            if isRelease {
                guard let revision = value["integrationCustodyRevision"] as? Int, revision > 0 else { throw ParseError.invalidRequest }
                integrationCustodyRevision = revision
            } else {
                integrationCustodyRevision = nil
            }
            proof = TerminalProof(
                threadId: threadId,
                turnId: turnId,
                status: status,
                expectedLeaseDigest: expectedLeaseDigest,
                terminalProofDigest: terminalProofDigest,
                canonicalHead: canonicalHead,
                changedPathsDigest: changedPathsDigest,
                testSummary: testSummary,
                buildSummary: buildSummary,
                candidateContentDigest: candidateContentDigest,
                workspaceObservation: workspaceObservation,
                integrationCustodyRevision: integrationCustodyRevision,
            )
        } else {
            proof = nil
        }
        return Request(requestId: requestId.lowercased(), operation: operation, requestedAt: requestedAt, requestExpiresAt: requestExpiresAt, identity: identity, requestedPaths: paths, terminalProof: proof)
    }

    static func encodeSuccess(request: Request, payloadData: Data) -> Data {
        guard let payload = try? JSONSerialization.jsonObject(with: payloadData) as? [String: Any] else {
            return encodeRejection(requestId: request.requestId, operation: request.operation, code: "OWNER_NOT_READY")
        }
        return encode(["protocolVersion": version, "requestId": request.requestId, "operation": request.operation, "result": "OK", "payload": payload])
    }

    static func encodeRejection(requestId: String, operation: String, code: String) -> Data {
        encode(["protocolVersion": version, "requestId": requestId, "operation": operation, "result": "REJECTED", "errorCode": rejectionCodes.contains(code) ? code : "OWNER_NOT_READY"])
    }

    static func encodeUncorrelatedRejection(code: String) -> Data {
        encode(["protocolVersion": version, "requestId": "invalid-request", "operation": "unknown", "result": "REJECTED", "errorCode": rejectionCodes.contains(code) ? code : "INVALID_REQUEST"])
    }

    enum ParseError: Error {
        case invalidRequest
        case unsupportedVersion
        case unsupportedOperation
    }

    private static func parseIdentity(_ raw: Any?) throws -> Identity {
        let keys: Set<String> = ["bindingId", "admissionRequestId", "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId", "authorityRevision", "executionRunId", "goalVersionId", "planVersionId", "repositoryBindingId", "leaseId", "scopeDigest", "expectedHead", "epoch", "fencingToken"]
        guard let value = raw as? [String: Any], Set(value.keys) == keys,
              let bindingId = value["bindingId"] as? String, isIdentifier(bindingId),
              let admissionRequestId = value["admissionRequestId"] as? String, isUUID(admissionRequestId),
              let workspaceId = value["workspaceId"] as? String, isUUID(workspaceId),
              let sessionId = value["sessionId"] as? String, isUUID(sessionId),
              let deviceId = value["deviceId"] as? String, isUUID(deviceId),
              let repositoryId = value["repositoryId"] as? String, isUUID(repositoryId),
              let goalId = value["goalId"] as? String, isUUID(goalId),
              let authorityRevision = value["authorityRevision"] as? Int, authorityRevision > 0,
              let executionRunId = value["executionRunId"] as? String, isIdentifier(executionRunId),
              let goalVersionId = value["goalVersionId"] as? String, isUUID(goalVersionId),
              let planVersionId = value["planVersionId"] as? String, isUUID(planVersionId),
              let repositoryBindingId = value["repositoryBindingId"] as? String, isIdentifier(repositoryBindingId),
              let leaseId = value["leaseId"] as? String, isIdentifier(leaseId),
              let scopeDigest = value["scopeDigest"] as? String, isDigest(scopeDigest),
              let expectedHead = value["expectedHead"] as? String, isHead(expectedHead),
              let epoch = value["epoch"] as? Int, epoch > 0,
              let fencingToken = value["fencingToken"] as? Int, fencingToken > 0 else { throw ParseError.invalidRequest }
        return Identity(bindingId: bindingId, admissionRequestId: admissionRequestId.lowercased(), workspaceId: workspaceId.lowercased(), sessionId: sessionId.lowercased(), deviceId: deviceId.lowercased(), repositoryId: repositoryId.lowercased(), goalId: goalId.lowercased(), authorityRevision: authorityRevision, executionRunId: executionRunId, goalVersionId: goalVersionId.lowercased(), planVersionId: planVersionId.lowercased(), repositoryBindingId: repositoryBindingId, leaseId: leaseId, scopeDigest: scopeDigest, expectedHead: expectedHead.lowercased(), epoch: epoch, fencingToken: fencingToken)
    }

    private static func parseWorkspaceObservation(_ raw: Any?, canonicalHead: String) throws -> WorkspaceObservation {
        let keys: Set<String> = ["branchRef", "worktreeStatusDigest", "worktreeState", "indexState", "currentHead", "workspaceIdentity"]
        guard let value = raw as? [String: Any], Set(value.keys) == keys,
              let worktreeState = value["worktreeState"] as? String, ["CLEAN", "DIRTY"].contains(worktreeState),
              let indexState = value["indexState"] as? String, ["EMPTY", "CONTAMINATED", "UNKNOWN"].contains(indexState),
              let currentHead = value["currentHead"] as? String, isHead(currentHead),
              currentHead.caseInsensitiveCompare(canonicalHead) == .orderedSame else {
            throw ParseError.invalidRequest
        }

        let branchRef: String?
        if value["branchRef"] is NSNull {
            branchRef = nil
        } else if let parsed = value["branchRef"] as? String,
                  parsed.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil,
                  !parsed.contains("..") {
            branchRef = parsed
        } else {
            throw ParseError.invalidRequest
        }

        let worktreeStatusDigest: String?
        if value["worktreeStatusDigest"] is NSNull {
            worktreeStatusDigest = nil
        } else if let parsed = value["worktreeStatusDigest"] as? String, isDigest(parsed) {
            worktreeStatusDigest = parsed
        } else {
            throw ParseError.invalidRequest
        }

        let workspaceIdentity: WorkspaceIdentity?
        if value["workspaceIdentity"] is NSNull {
            workspaceIdentity = nil
        } else if let identity = value["workspaceIdentity"] as? [String: Any],
                  Set(identity.keys) == Set(["pathDigest", "device", "inode"]),
                  let pathDigest = identity["pathDigest"] as? String, isDigest(pathDigest),
                  let device = identity["device"] as? String, device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
                  let inode = identity["inode"] as? String, inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
                  UInt64(device) != nil, let inodeValue = UInt64(inode), inodeValue > 0 {
            workspaceIdentity = WorkspaceIdentity(pathDigest: pathDigest, device: device, inode: inode)
        } else {
            throw ParseError.invalidRequest
        }

        return WorkspaceObservation(
            branchRef: branchRef,
            worktreeStatusDigest: worktreeStatusDigest,
            worktreeState: worktreeState,
            indexState: indexState,
            currentHead: currentHead.lowercased(),
            workspaceIdentity: workspaceIdentity,
        )
    }

    private static func encode(_ value: [String: Any]) -> Data {
        (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{}".utf8)
    }
    private static func timestamp(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = formatter.date(from: value), formatter.string(from: date) == value else { return nil }
        return date
    }
    private static func isUUID(_ value: String) -> Bool { UUID(uuidString: value) != nil }
    private static func isIdentifier(_ value: String) -> Bool { value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil }
    private static func isDigest(_ value: String) -> Bool { value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }
    private static func isHead(_ value: String) -> Bool { value.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil }
    private static func optionalSummary(_ value: Any?, field: String) -> String?? {
        guard let value else { return .some(nil) }
        if value is NSNull { return .some(nil) }
        guard let summary = value as? String, !summary.isEmpty, summary.utf8.count <= 512 else { return nil }
        return .some(summary)
    }
}
