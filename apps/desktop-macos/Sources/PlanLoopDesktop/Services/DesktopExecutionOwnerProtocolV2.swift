import Foundation

enum DesktopCompanionInventoryStatusV2: String, Codable, Equatable, Sendable {
    case pass = "PASS"
    case partial = "PARTIAL"
    case failClosed = "FAIL_CLOSED"
}

struct DesktopGoalGitCustodyObservationV2WorktreeBinding: Codable, Equatable, Sendable {
    let repositoryBindingId: String
    let goalId: String
    let goalVersionId: String
    let custodyRevision: Int
    let writerLeaseId: String
    let writerEpoch: Int
    let writerFencingToken: Int
    let authorityDigest: String
}

/// Sanitized Companion inventory wire shape. It intentionally has no absolute
/// repository/worktree path or raw stderr field.
struct DesktopGoalGitCustodyObservationV2Worktree: Codable, Equatable, Sendable {
    let head: String?
    let branchRef: String?
    let detached: Bool
    let bare: Bool
    let locked: Bool
    let prunable: Bool
    let statusCompleteness: String
    let cleanliness: String
    let stagedPaths: [String]
    let unstagedPaths: [String]
    let untrackedPaths: [String]
    let changedPaths: [String]
    let changedPathDigest: String?
    let owner: String
    let bindingStatus: String
    let goalId: String?
    let goalState: String
    let writerCustody: String
    let overlap: String
    let retirement: String
    let canonicalPathDigest: String
    let device: String
    let inode: String
    let rawStatusDigest: String?
    let identityStatus: String
    let binding: DesktopGoalGitCustodyObservationV2WorktreeBinding?
}

struct DesktopGoalGitCustodyObservationV2CompanionInventory: Codable, Equatable, Sendable {
    let contractVersion: Int
    let repositoryPathDigest: String
    let observedAt: String
    let status: String
    let completeness: String
    let worktrees: [DesktopGoalGitCustodyObservationV2Worktree]
}

struct DesktopMCPReadObservationAnchorsV2: Codable, Equatable, Sendable {
    struct WorktreeIdentity: Codable, Equatable, Sendable {
        let status: String
        let pathDigest: String?
        let device: String?
        let inode: String?
    }

    let observedAt: String
    let headAnchor: String?
    let statusDigest: String?
    let observationId: String?
    let observationCoherence: String
    let gitProbeStatus: String
    let worktreeIdentity: WorktreeIdentity

    var isValid: Bool {
        let digest = "^[a-f0-9]{64}$"
        let commit = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"
        let timestamp = ISO8601DateFormatter()
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard timestamp.date(from: observedAt) != nil,
              ["COHERENT", "PARTIAL", "NOT_PROVEN"].contains(observationCoherence),
              ["COMPLETE", "TIMED_OUT", "FAILED", "NOT_A_REPOSITORY", "NOT_REQUESTED"].contains(gitProbeStatus),
              ["PROVEN", "PARTIAL", "NOT_PROVEN"].contains(worktreeIdentity.status),
              headAnchor == nil || headAnchor?.range(of: commit, options: .regularExpression) != nil,
              statusDigest == nil || statusDigest?.range(of: digest, options: .regularExpression) != nil,
              observationId == nil || observationId?.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil else { return false }
        if worktreeIdentity.status == "PROVEN" {
            guard worktreeIdentity.pathDigest?.range(of: digest, options: .regularExpression) != nil,
                  worktreeIdentity.device?.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
                  worktreeIdentity.inode?.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
                  (UInt64(worktreeIdentity.inode ?? "") ?? 0) > 0 else { return false }
        }
        if gitProbeStatus == "COMPLETE" {
            guard observationCoherence == "COHERENT", worktreeIdentity.status == "PROVEN",
                  headAnchor != nil, statusDigest != nil, observationId != nil else { return false }
        }
        return true
    }
}

enum DesktopExecutionOwnerProtocolV2 {
    static let version = 2
    static let operations: Set<String> = [
        "execution.runtime-context.read",
        "execution.authority.read",
        "execution.candidate-integrity.readback",
        "execution.candidate-integrity.verify",
        "execution.pm-acceptance.readback",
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
        var companionInventory: DesktopGoalGitCustodyObservationV2CompanionInventory? = nil
        var companionInventoryStatus: DesktopCompanionInventoryStatusV2? = nil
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
        let jobId: String?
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
        case "execution.candidate-integrity.readback", "execution.candidate-integrity.verify", "execution.pm-acceptance.readback": expected = common.union(["jobId"])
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
        let jobId: String?
        if operation == "execution.candidate-integrity.readback" || operation == "execution.candidate-integrity.verify" || operation == "execution.pm-acceptance.readback" {
            guard let parsed = root["jobId"] as? String, isUUID(parsed) else { throw ParseError.invalidRequest }
            jobId = parsed.lowercased()
        } else {
            jobId = nil
        }
        let proof: TerminalProof?
        if operation == "execution.authority.terminal" || operation == "execution.authority.release" {
            let terminalProofBaseKeys: Set<String> = ["threadId", "turnId", "status", "expectedLeaseDigest", "terminalProofDigest", "canonicalHead", "changedPathsDigest", "testSummary", "buildSummary"]
            let terminalProofOptionalKeys: Set<String> = ["candidateContentDigest", "workspaceObservation", "companionInventory", "companionInventoryStatus"]
            guard let value = root["terminalProof"] as? [String: Any],
                  Set(value.keys).isSuperset(of: terminalProofBaseKeys),
                  Set(value.keys).subtracting(terminalProofBaseKeys).isSubset(of: terminalProofOptionalKeys),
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
            let companionInventoryStatus: DesktopCompanionInventoryStatusV2?
            if let rawStatus = value["companionInventoryStatus"] as? String {
                guard let parsed = DesktopCompanionInventoryStatusV2(rawValue: rawStatus) else { throw ParseError.invalidRequest }
                companionInventoryStatus = parsed
            } else {
                companionInventoryStatus = nil
            }
            let companionInventory: DesktopGoalGitCustodyObservationV2CompanionInventory?
            if value["companionInventory"] != nil {
                guard companionInventoryStatus != nil else { throw ParseError.invalidRequest }
                companionInventory = try parseCompanionInventoryV2(value["companionInventory"])
            } else {
                companionInventory = nil
            }
            if (companionInventoryStatus == .pass && companionInventory == nil)
                || (companionInventory != nil && companionInventory?.status != companionInventoryStatus?.rawValue) {
                throw ParseError.invalidRequest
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
                companionInventory: companionInventory,
                companionInventoryStatus: companionInventoryStatus,
            )
        } else {
            proof = nil
        }
        return Request(requestId: requestId.lowercased(), operation: operation, requestedAt: requestedAt, requestExpiresAt: requestExpiresAt, identity: identity, requestedPaths: paths, jobId: jobId, terminalProof: proof)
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

    private static func parseCompanionInventoryV2(_ raw: Any?) throws -> DesktopGoalGitCustodyObservationV2CompanionInventory {
        let keys: Set<String> = ["contractVersion", "repositoryPathDigest", "observedAt", "status", "completeness", "worktrees"]
        guard let value = raw as? [String: Any], Set(value.keys) == keys,
              value["contractVersion"] as? Int == 2,
              let repositoryPathDigest = value["repositoryPathDigest"] as? String, isDigest(repositoryPathDigest),
              let observedAt = value["observedAt"] as? String, timestamp(observedAt) != nil,
              let status = value["status"] as? String, ["PASS", "PARTIAL", "FAIL_CLOSED"].contains(status),
              let completeness = value["completeness"] as? String, ["COMPLETE", "PARTIAL"].contains(completeness),
              let rawWorktrees = value["worktrees"] as? [[String: Any]], !rawWorktrees.isEmpty, rawWorktrees.count <= 2_048 else {
            throw ParseError.invalidRequest
        }
        let requiredWorktreeKeys: Set<String> = [
            "head", "branchRef", "detached", "bare", "locked", "prunable", "statusCompleteness", "cleanliness",
            "stagedPaths", "unstagedPaths", "untrackedPaths", "changedPaths", "changedPathDigest", "owner", "bindingStatus",
            "goalId", "goalState", "writerCustody", "overlap", "retirement", "canonicalPathDigest", "device", "inode",
            "rawStatusDigest", "identityStatus",
        ]
        let bindingKeys: Set<String> = ["repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "writerLeaseId", "writerEpoch", "writerFencingToken", "authorityDigest"]
        func pathList(_ raw: Any?) -> [String]? {
            guard let values = raw as? [String], values.count <= 20_000,
                  Set(values).count == values.count,
                  values.allSatisfy({ item in
                    !item.isEmpty && item.utf8.count <= 512 && !item.hasPrefix("/") && !item.contains("\\")
                      && !item.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
                  }) else { return nil }
            return values.sorted()
        }
        var worktrees: [DesktopGoalGitCustodyObservationV2Worktree] = []
        for rawWorktree in rawWorktrees {
            let hasBinding = rawWorktree["binding"] != nil
            guard Set(rawWorktree.keys) == (hasBinding ? requiredWorktreeKeys.union(["binding"]) : requiredWorktreeKeys),
                  let statusCompleteness = rawWorktree["statusCompleteness"] as? String, ["COMPLETE", "PARTIAL"].contains(statusCompleteness),
                  let cleanliness = rawWorktree["cleanliness"] as? String, ["CLEAN", "DIRTY", "UNKNOWN"].contains(cleanliness),
                  let owner = rawWorktree["owner"] as? String, ["CURRENT_GOAL", "OTHER_ACTIVE_GOAL", "UNKNOWN_OWNER"].contains(owner),
                  let bindingStatus = rawWorktree["bindingStatus"] as? String, ["MATCHED", "MISMATCH", "AMBIGUOUS", "NOT_PROVEN"].contains(bindingStatus),
                  let goalState = rawWorktree["goalState"] as? String, ["ACTIVE", "CLOSED", "UNKNOWN"].contains(goalState),
                  let writerCustody = rawWorktree["writerCustody"] as? String, ["ACTIVE", "RELEASED", "FENCED", "SUPERSEDED", "UNPROVEN"].contains(writerCustody),
                  let overlap = rawWorktree["overlap"] as? String, ["NONE", "PATH_OVERLAP", "BRANCH_OVERLAP", "UNKNOWN"].contains(overlap),
                  let retirement = rawWorktree["retirement"] as? String, ["ELIGIBLE", "BLOCKED_DIRTY", "BLOCKED_CUSTODY", "BLOCKED_UNKNOWN", "NOT_APPLICABLE"].contains(retirement),
                  let canonicalPathDigest = rawWorktree["canonicalPathDigest"] as? String, isDigest(canonicalPathDigest),
                  let device = rawWorktree["device"] as? String, device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
                  let inode = rawWorktree["inode"] as? String, inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
                  let identityStatus = rawWorktree["identityStatus"] as? String, ["PROVEN", "PARTIAL", "NOT_PROVEN"].contains(identityStatus),
                  let stagedPaths = pathList(rawWorktree["stagedPaths"]),
                  let unstagedPaths = pathList(rawWorktree["unstagedPaths"]),
                  let untrackedPaths = pathList(rawWorktree["untrackedPaths"]),
                  let changedPaths = pathList(rawWorktree["changedPaths"]) else {
                throw ParseError.invalidRequest
            }
            let head: String?
            if rawWorktree["head"] is NSNull { head = nil }
            else if let value = rawWorktree["head"] as? String, isHead(value) { head = value.lowercased() }
            else { throw ParseError.invalidRequest }
            let branchRef: String?
            if rawWorktree["branchRef"] is NSNull { branchRef = nil }
            else if let value = rawWorktree["branchRef"] as? String,
                    value.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil, !value.contains("..") { branchRef = value }
            else { throw ParseError.invalidRequest }
            let changedPathDigest: String?
            if rawWorktree["changedPathDigest"] is NSNull { changedPathDigest = nil }
            else if let value = rawWorktree["changedPathDigest"] as? String, isDigest(value) { changedPathDigest = value }
            else { throw ParseError.invalidRequest }
            let rawStatusDigest: String?
            if rawWorktree["rawStatusDigest"] is NSNull { rawStatusDigest = nil }
            else if let value = rawWorktree["rawStatusDigest"] as? String, isDigest(value) { rawStatusDigest = value }
            else { throw ParseError.invalidRequest }
            let goalId: String?
            if rawWorktree["goalId"] is NSNull { goalId = nil }
            else if let value = rawWorktree["goalId"] as? String, isIdentifier(value) { goalId = value }
            else { throw ParseError.invalidRequest }
            guard let detached = rawWorktree["detached"] as? Bool,
                  let bare = rawWorktree["bare"] as? Bool,
                  let locked = rawWorktree["locked"] as? Bool,
                  let prunable = rawWorktree["prunable"] as? Bool else { throw ParseError.invalidRequest }
            let binding: DesktopGoalGitCustodyObservationV2WorktreeBinding?
            if hasBinding {
                guard let rawBinding = rawWorktree["binding"] as? [String: Any], Set(rawBinding.keys) == bindingKeys,
                      let repositoryBindingId = rawBinding["repositoryBindingId"] as? String, isUUID(repositoryBindingId),
                      let bindingGoalId = rawBinding["goalId"] as? String, isUUID(bindingGoalId),
                      let goalVersionId = rawBinding["goalVersionId"] as? String, isUUID(goalVersionId),
                      let custodyRevision = rawBinding["custodyRevision"] as? Int, custodyRevision >= 0,
                      let writerLeaseId = rawBinding["writerLeaseId"] as? String, isIdentifier(writerLeaseId),
                      let writerEpoch = rawBinding["writerEpoch"] as? Int, writerEpoch >= 0,
                      let writerFencingToken = rawBinding["writerFencingToken"] as? Int, writerFencingToken >= 0,
                      let authorityDigest = rawBinding["authorityDigest"] as? String, isDigest(authorityDigest),
                      bindingStatus == "MATCHED", goalId == bindingGoalId else { throw ParseError.invalidRequest }
                binding = DesktopGoalGitCustodyObservationV2WorktreeBinding(
                    repositoryBindingId: repositoryBindingId, goalId: bindingGoalId, goalVersionId: goalVersionId,
                    custodyRevision: custodyRevision, writerLeaseId: writerLeaseId, writerEpoch: writerEpoch,
                    writerFencingToken: writerFencingToken, authorityDigest: authorityDigest,
                )
            } else { binding = nil }
            if identityStatus == "PROVEN" && head == nil { throw ParseError.invalidRequest }
            if statusCompleteness == "COMPLETE" && (rawStatusDigest == nil || changedPathDigest == nil) { throw ParseError.invalidRequest }
            worktrees.append(DesktopGoalGitCustodyObservationV2Worktree(
                head: head, branchRef: branchRef, detached: detached, bare: bare, locked: locked, prunable: prunable,
                statusCompleteness: statusCompleteness, cleanliness: cleanliness, stagedPaths: stagedPaths,
                unstagedPaths: unstagedPaths, untrackedPaths: untrackedPaths, changedPaths: changedPaths,
                changedPathDigest: changedPathDigest, owner: owner, bindingStatus: bindingStatus, goalId: goalId,
                goalState: goalState, writerCustody: writerCustody, overlap: overlap, retirement: retirement,
                canonicalPathDigest: canonicalPathDigest, device: device, inode: inode, rawStatusDigest: rawStatusDigest,
                identityStatus: identityStatus, binding: binding,
            ))
        }
        guard Set(worktrees.map(\.canonicalPathDigest)).count == worktrees.count else { throw ParseError.invalidRequest }
        let orderedWorktrees = worktrees.sorted { $0.canonicalPathDigest < $1.canonicalPathDigest }
        if status == "PASS" {
            guard completeness == "COMPLETE", orderedWorktrees.allSatisfy({
                $0.statusCompleteness == "COMPLETE" && $0.identityStatus == "PROVEN" && $0.rawStatusDigest != nil && $0.changedPathDigest != nil
            }) else { throw ParseError.invalidRequest }
        }
        if completeness == "COMPLETE" && orderedWorktrees.contains(where: { $0.statusCompleteness != "COMPLETE" }) { throw ParseError.invalidRequest }
        guard (status == "PASS") == (completeness == "COMPLETE") else { throw ParseError.invalidRequest }
        return DesktopGoalGitCustodyObservationV2CompanionInventory(
            contractVersion: 2, repositoryPathDigest: repositoryPathDigest, observedAt: observedAt,
            status: status, completeness: completeness, worktrees: orderedWorktrees,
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
