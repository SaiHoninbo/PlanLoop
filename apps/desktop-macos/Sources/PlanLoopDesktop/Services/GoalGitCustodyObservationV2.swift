import Foundation
import CryptoKit

/// Ordered JSON mirrors the normalized TypeScript V2 canonical projection.
/// Encoding explicitly retains required nulls and omits only an absent binding.
private indirect enum CustodyV2JSON: Encodable {
    case string(String), number(Int), bool(Bool), null, array([Self]), object([(String, Self)])

    func encode(to encoder: Encoder) throws {
        switch self {
        case let .string(value): var c = encoder.singleValueContainer(); try c.encode(value)
        case let .number(value): var c = encoder.singleValueContainer(); try c.encode(value)
        case let .bool(value): var c = encoder.singleValueContainer(); try c.encode(value)
        case .null: var c = encoder.singleValueContainer(); try c.encodeNil()
        case let .array(values): var c = encoder.unkeyedContainer(); for value in values { try c.encode(value) }
        case let .object(fields):
            var c = encoder.container(keyedBy: Key.self)
            for (key, value) in fields { try c.encode(value, forKey: Key(stringValue: key)!) }
        }
    }

    struct Key: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { return nil }
    }

    var json: String {
        switch self {
        case let .string(value):
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            guard let data = try? encoder.encode(value) else { return "null" }
            return String(decoding: data, as: UTF8.self)
        case let .number(value): return String(value)
        case let .bool(value): return value ? "true" : "false"
        case .null: return "null"
        case let .array(values): return "[" + values.map(\.json).joined(separator: ",") + "]"
        case let .object(fields):
            return "{" + fields.map { Self.string($0.0).json + ":" + $0.1.json }.joined(separator: ",") + "}"
        }
    }

    static func optional(_ value: String?) -> Self { value.map(Self.string) ?? .null }
    static func strings(_ values: [String]) -> Self { .array(values.map(Self.string)) }
}

struct GoalGitCustodyObservationV2Facts: Codable, Equatable, Sendable {
    let v1: GoalGitCustodyObservationV1Facts
    let writerWorktreeIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity
    let readObservationAnchors: DesktopMCPReadObservationAnchorsV2
    let companionInventory: DesktopGoalGitCustodyObservationV2CompanionInventory

    private enum Keys: String, CodingKey {
        case writerWorktreeIdentity, readObservationAnchors, companionInventory
    }

    init(v1: GoalGitCustodyObservationV1Facts,
         writerWorktreeIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity,
         readObservationAnchors: DesktopMCPReadObservationAnchorsV2,
         companionInventory: DesktopGoalGitCustodyObservationV2CompanionInventory) {
        self.v1 = v1
        self.writerWorktreeIdentity = writerWorktreeIdentity
        self.readObservationAnchors = readObservationAnchors
        self.companionInventory = companionInventory
    }

    init(from decoder: Decoder) throws {
        self.v1 = try GoalGitCustodyObservationV1Facts(from: decoder)
        let c = try decoder.container(keyedBy: Keys.self)
        self.writerWorktreeIdentity = try c.decode(DesktopExecutionOwnerProtocolV2.WorkspaceIdentity.self, forKey: .writerWorktreeIdentity)
        self.readObservationAnchors = try c.decode(DesktopMCPReadObservationAnchorsV2.self, forKey: .readObservationAnchors)
        self.companionInventory = try c.decode(DesktopGoalGitCustodyObservationV2CompanionInventory.self, forKey: .companionInventory)
    }

    func encode(to encoder: Encoder) throws {
        try v1.encode(to: encoder)
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(writerWorktreeIdentity, forKey: .writerWorktreeIdentity)
        try c.encode(anchorsJSON, forKey: .readObservationAnchors)
        try c.encode(inventoryJSON, forKey: .companionInventory)
    }

    private var anchorsJSON: CustodyV2JSON {
        let a = readObservationAnchors
        let i = a.worktreeIdentity
        return .object([
            ("observedAt", .string(a.observedAt)), ("headAnchor", .optional(a.headAnchor)),
            ("statusDigest", .optional(a.statusDigest)), ("observationId", .optional(a.observationId)),
            ("observationCoherence", .string(a.observationCoherence)), ("gitProbeStatus", .string(a.gitProbeStatus)),
            ("worktreeIdentity", .object([("status", .string(i.status)), ("pathDigest", .optional(i.pathDigest)),
                                           ("device", .optional(i.device)), ("inode", .optional(i.inode))])),
        ])
    }

    private var inventoryJSON: CustodyV2JSON {
        let i = companionInventory
        let trees = i.worktrees.sorted { $0.canonicalPathDigest < $1.canonicalPathDigest }.map(Self.worktreeJSON)
        return .object([("contractVersion", .number(i.contractVersion)), ("repositoryPathDigest", .string(i.repositoryPathDigest)),
                        ("observedAt", .string(i.observedAt)), ("status", .string(i.status)),
                        ("completeness", .string(i.completeness)), ("worktrees", .array(trees))])
    }

    private static func worktreeJSON(_ w: DesktopGoalGitCustodyObservationV2Worktree) -> CustodyV2JSON {
        // JavaScript Array.sort orders strings by UTF-16 code units.
        func sorted(_ values: [String]) -> [String] { values.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) } }
        var fields: [(String, CustodyV2JSON)] = [
            ("head", .optional(w.head)), ("branchRef", .optional(w.branchRef)),
            ("detached", .bool(w.detached)), ("bare", .bool(w.bare)), ("locked", .bool(w.locked)), ("prunable", .bool(w.prunable)),
            ("statusCompleteness", .string(w.statusCompleteness)), ("cleanliness", .string(w.cleanliness)),
            ("stagedPaths", .strings(sorted(w.stagedPaths))), ("unstagedPaths", .strings(sorted(w.unstagedPaths))),
            ("untrackedPaths", .strings(sorted(w.untrackedPaths))), ("changedPaths", .strings(sorted(w.changedPaths))),
            ("changedPathDigest", .optional(w.changedPathDigest)), ("owner", .string(w.owner)),
            ("bindingStatus", .string(w.bindingStatus)), ("goalId", .optional(w.goalId)),
            ("goalState", .string(w.goalState)), ("writerCustody", .string(w.writerCustody)),
            ("overlap", .string(w.overlap)), ("retirement", .string(w.retirement)),
            ("canonicalPathDigest", .string(w.canonicalPathDigest)), ("device", .string(w.device)), ("inode", .string(w.inode)),
            ("rawStatusDigest", .optional(w.rawStatusDigest)), ("identityStatus", .string(w.identityStatus)),
        ]
        if let b = w.binding {
            fields.append(("binding", .object([
                ("repositoryBindingId", .string(b.repositoryBindingId)), ("goalId", .string(b.goalId)),
                ("goalVersionId", .string(b.goalVersionId)), ("custodyRevision", .number(b.custodyRevision)),
                ("writerLeaseId", .string(b.writerLeaseId)), ("writerEpoch", .number(b.writerEpoch)),
                ("writerFencingToken", .number(b.writerFencingToken)), ("authorityDigest", .string(b.authorityDigest)),
            ])))
        }
        return .object(fields)
    }

    var canonicalBytes: Data {
        let i = writerWorktreeIdentity
        let writer = CustodyV2JSON.object([("pathDigest", .string(i.pathDigest)), ("device", .string(i.device)), ("inode", .string(i.inode))])
        let inventory = companionInventory
        let fields = [
            ("request_version", "2"), ("purpose", "GOAL_GIT_CUSTODY_OBSERVATION_V2"),
            ("v1_canonical_facts_base64", ProviderContractV11.goalGitCustodyObservationV1Bytes(facts: v1).base64EncodedString()),
            ("writer_worktree_identity", writer.json), ("mcp_read_observation_anchors", anchorsJSON.json),
            ("companion_inventory_contract_version", String(inventory.contractVersion)),
            ("companion_inventory_repository_path_digest", inventory.repositoryPathDigest),
            ("companion_inventory_observed_at", inventory.observedAt), ("companion_inventory_status", inventory.status),
            ("companion_inventory_completeness", inventory.completeness),
            ("companion_inventory_worktrees", CustodyV2JSON.array(inventory.worktrees.sorted { $0.canonicalPathDigest < $1.canonicalPathDigest }.map(Self.worktreeJSON)).json),
            ("http_method", "POST"), ("request_path", "/v2/goals/\(v1.goalId.lowercased())/git-custody/observations"),
        ]
        var bytes = Data("PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_V2\n".utf8)
        for (key, value) in fields {
            for part in [key, value] {
                bytes.append(contentsOf: "\(part.utf8.count):".utf8)
                bytes.append(contentsOf: part.utf8)
            }
        }
        return bytes
    }
}

/// Exact shared-contract lease and accepted-candidate identity digest.
enum GoalGitCustodyAuthorityDigestV2 {
    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func canonical(header: String, fields: [(String, String)]) -> Data {
        var data = Data((header + "\n").utf8)
        for (key, value) in fields {
            for part in [key, value] {
                data.append(contentsOf: "\(part.utf8.count):".utf8)
                data.append(contentsOf: part.utf8)
            }
        }
        return data
    }

    static func compute(facts: GoalGitCustodyObservationV1Facts,
                        lease: DesktopWriterLeaseCustodyReadback.Lease) throws -> String {
        let object: [String: Any] = [
            "leaseId": lease.leaseId, "ownerId": lease.ownerId,
            "repositoryBindingId": lease.repositoryBindingId, "executionRunId": lease.executionRunId,
            "scopeDigest": lease.scopeDigest, "expectedHead": lease.expectedHead,
            "allowedRelativePaths": lease.allowedRelativePaths, "issuedAt": lease.issuedAt,
            "expiresAt": lease.expiresAt, "renewBy": lease.renewBy,
            "epoch": lease.epoch, "fencingToken": lease.fencingToken,
        ]
        // Shared stableValue recursively sorts keys. This object contains only
        // ASCII keys and contract strings, numbers, and string arrays.
        let json = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
        let leaseDigest = sha256(canonical(header: "PLANLOOP_EXECUTION_COMPANION_BRIDGE_V1.1",
                                           fields: [("payload", String(decoding: json, as: UTF8.self))]))
        return sha256(canonical(header: "PLANLOOP_GOAL_GIT_CUSTODY_IDENTITY_V1.1", fields: [
            ("repository_binding_id", facts.repositoryBindingId), ("goal_id", facts.goalId),
            ("goal_version_id", facts.goalVersionId), ("custody_revision", String(facts.custodyRevision)),
            ("lease_id", lease.leaseId), ("lease_epoch", String(lease.epoch)),
            ("lease_fencing_token", String(lease.fencingToken)), ("lease_digest", leaseDigest),
            ("baseline_commit", facts.baselineCommit), ("escrow_digest", facts.escrowDigest),
            ("diff_sha256", facts.diffSha256), ("changed_paths_digest", facts.changedPathsDigest),
        ]))
    }
}

enum GoalGitCustodyObservationV2FactsProducer {
    /// Requires a fresh Cloud lease readback as well as the same retained terminal
    /// context used to obtain the MCP anchors. No authority is inferred locally.
    static func produce(
        v1: GoalGitCustodyObservationV1Facts,
        terminalContext context: DesktopVerifiedTerminalExecutionContext,
        activeLease: DesktopWriterLeaseCustodyReadback,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        now: Date = Date(),
    ) throws -> GoalGitCustodyObservationV2Facts {
        guard context.isValid, context.hasV2CompanionEvidence,
              context.v2ObservationBlocker(now: now) == nil,
              CloudDeviceClient.isValidGoalGitCustodyObservation(v1),
              let repository = context.repositoryObservation, let workspace = context.workspaceObservation,
              let identity = workspace.workspaceIdentity, let anchors = context.readObservationAnchors,
              let inventory = context.companionInventory,
              activeLease.resolutionStatus == .active, activeLease.writerAuthority == .active,
              activeLease.authorityScope == "CUSTODY_LEDGER_ONLY",
              activeLease.repositoryBindingId == context.repositoryBindingId,
              let lease = activeLease.lease, lease.leaseId == context.writerLeaseId,
              lease.ownerId == context.deviceId, lease.executionRunId == context.executionRunId,
              lease.repositoryBindingId == context.repositoryBindingId,
              lease.epoch == context.writerEpoch, lease.fencingToken == context.writerFencingToken,
              activeLease.currentEpoch == lease.epoch, activeLease.currentFencingToken == lease.fencingToken,
              lease.expiresAtDate > now, lease.expectedHead == context.expectedHead,
              v1.organizationId == context.organizationId, v1.workspaceId == context.workspaceId,
              v1.sessionId == context.sessionId, v1.deviceId == context.deviceId,
              v1.repositoryId == context.repositoryId, v1.goalId == context.goalId,
              v1.goalVersionId == context.goalVersionId, v1.repositoryBindingId == context.repositoryBindingId,
              v1.engineeringExecutionJobId == context.engineeringExecutionJobId,
              v1.executionRunId == context.executionRunId, v1.writerLeaseId == context.writerLeaseId,
              v1.terminalProofDigest == context.terminalProofDigest,
              v1.worktreeIdentity == repository.worktreeIdentity, v1.head == repository.head,
              v1.observation.currentHead == workspace.currentHead,
              v1.changedPathsDigest == context.changedPathsDigest,
              acceptedAuthority.organizationId == context.organizationId,
              acceptedAuthority.workspaceId == context.workspaceId, acceptedAuthority.deviceId == context.deviceId,
              acceptedAuthority.goalId == context.goalId, acceptedAuthority.goalVersionId == context.goalVersionId,
              acceptedAuthority.repositoryBindingId == context.repositoryBindingId,
              acceptedAuthority.repositoryId == context.repositoryId,
              acceptedAuthority.jobId == context.engineeringExecutionJobId,
              acceptedAuthority.executionRunId == context.executionRunId,
              acceptedAuthority.terminalProofDigest == context.terminalProofDigest,
              acceptedAuthority.custodyRevision == v1.custodyRevision,
              acceptedAuthority.baselineCommit == v1.baselineCommit,
              acceptedAuthority.acceptedEscrowDigest == v1.escrowDigest,
              acceptedAuthority.acceptedDiffSha256 == v1.diffSha256,
              acceptedAuthority.changedPathsDigest == v1.changedPathsDigest,
              let writer = inventory.worktrees.first(where: { $0.canonicalPathDigest == identity.pathDigest && $0.device == identity.device && $0.inode == identity.inode }),
              writer.owner == "CURRENT_GOAL", writer.bindingStatus == "MATCHED", writer.goalId == context.goalId,
              writer.goalState == "ACTIVE", writer.writerCustody == "ACTIVE",
              inventory.contractVersion == 2, inventory.worktrees.count <= 2048,
              Set(inventory.worktrees.map(\.canonicalPathDigest)).count == inventory.worktrees.count else {
            throw GoalGitCustodyObservationV1FactsProducerError.identityMismatch
        }
        // Join the historical terminal inventory to independently read Cloud
        // acceptance and the active lease. Preserve all observed fields and
        // timestamps; Cloud recomputes this digest from its immutable ledger.
        let binding = DesktopGoalGitCustodyObservationV2WorktreeBinding(
            repositoryBindingId: context.repositoryBindingId, goalId: context.goalId,
            goalVersionId: context.goalVersionId, custodyRevision: v1.custodyRevision,
            writerLeaseId: lease.leaseId, writerEpoch: lease.epoch, writerFencingToken: lease.fencingToken,
            authorityDigest: try GoalGitCustodyAuthorityDigestV2.compute(facts: v1, lease: lease),
        )
        guard writer.binding == nil || writer.binding == binding else {
            throw GoalGitCustodyObservationV1FactsProducerError.identityMismatch
        }
        let joinedWriter = DesktopGoalGitCustodyObservationV2Worktree(
            head: writer.head, branchRef: writer.branchRef, detached: writer.detached, bare: writer.bare,
            locked: writer.locked, prunable: writer.prunable, statusCompleteness: writer.statusCompleteness,
            cleanliness: writer.cleanliness, stagedPaths: writer.stagedPaths, unstagedPaths: writer.unstagedPaths,
            untrackedPaths: writer.untrackedPaths, changedPaths: writer.changedPaths,
            changedPathDigest: writer.changedPathDigest, owner: writer.owner, bindingStatus: writer.bindingStatus,
            goalId: writer.goalId, goalState: writer.goalState, writerCustody: writer.writerCustody,
            overlap: writer.overlap, retirement: writer.retirement, canonicalPathDigest: writer.canonicalPathDigest,
            device: writer.device, inode: writer.inode, rawStatusDigest: writer.rawStatusDigest,
            identityStatus: writer.identityStatus, binding: binding,
        )
        let joinedInventory = DesktopGoalGitCustodyObservationV2CompanionInventory(
            contractVersion: inventory.contractVersion, repositoryPathDigest: inventory.repositoryPathDigest,
            observedAt: inventory.observedAt, status: inventory.status, completeness: inventory.completeness,
            worktrees: inventory.worktrees.map { $0.canonicalPathDigest == identity.pathDigest ? joinedWriter : $0 },
        )
        return GoalGitCustodyObservationV2Facts(v1: v1, writerWorktreeIdentity: identity,
                                                 readObservationAnchors: anchors, companionInventory: joinedInventory)
    }

    static func reidentify(
        _ observed: GoalGitCustodyObservationV1Facts,
        requestId: String = UUID().uuidString.lowercased(),
        nonce: String = UUID().uuidString.lowercased(),
        now: Date = Date(),
    ) -> GoalGitCustodyObservationV1Facts {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return GoalGitCustodyObservationV1Facts(
            organizationId: observed.organizationId, workspaceId: observed.workspaceId,
            sessionId: observed.sessionId, deviceId: observed.deviceId, intentId: observed.intentId,
            repositoryId: observed.repositoryId, goalId: observed.goalId, goalVersionId: observed.goalVersionId,
            repositoryBindingId: observed.repositoryBindingId, branch: observed.branch, head: observed.head,
            statusDigest: observed.statusDigest, worktreeIdentity: observed.worktreeIdentity,
            requestId: requestId, nonce: nonce, issuedAt: formatter.string(from: now),
            engineeringExecutionJobId: observed.engineeringExecutionJobId, executionRunId: observed.executionRunId,
            writerLeaseId: observed.writerLeaseId, terminalProofDigest: observed.terminalProofDigest,
            custodyRevision: observed.custodyRevision, baselineCommit: observed.baselineCommit,
            expectedCommitTreeOid: observed.expectedCommitTreeOid, escrowDigest: observed.escrowDigest,
            diffSha256: observed.diffSha256, changedPathsDigest: observed.changedPathsDigest, observation: observed.observation,
        )
    }

    /// Refreshes only the selected writer after an exact local commit and
    /// independently observed remote integration. The full inventory's
    /// original timestamp is retained as the oldest observation. No other
    /// worktree is read or promoted.
    static func producePostPush(
        original: GoalGitCustodyObservationV2Facts,
        observed: GoalGitCustodyObservationV1Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
        anchors: DesktopMCPReadObservationAnchorsV2,
        activeLease: DesktopWriterLeaseCustodyReadback,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext context: DesktopVerifiedTerminalExecutionContext,
        now: Date = Date(),
    ) throws -> GoalGitCustodyObservationV2Facts {
        let checked = try produce(v1: original.v1, terminalContext: context, activeLease: activeLease,
                                  acceptedAuthority: acceptedAuthority, now: now)
        let emptyDigest = SHA256.hash(data: Data()).map { String(format: "%02x", $0) }.joined()
        let source = original.v1
        let observation = observed.observation
        let identity = original.writerWorktreeIdentity
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        func fresh(_ value: String?, within seconds: TimeInterval) -> Bool {
            guard let value, let date = formatter.date(from: value), date <= now else { return false }
            return now.timeIntervalSince(date) <= seconds
        }
        guard checked == original,
              CloudDeviceClient.isValidGoalGitCustodyObservation(observed),
              observed.organizationId == source.organizationId, observed.workspaceId == source.workspaceId,
              observed.sessionId == source.sessionId, observed.deviceId == source.deviceId,
              observed.intentId == source.intentId, observed.repositoryId == source.repositoryId,
              observed.goalId == source.goalId, observed.goalVersionId == source.goalVersionId,
              observed.repositoryBindingId == source.repositoryBindingId, observed.branch == source.branch,
              observed.head == source.head, observed.statusDigest == source.statusDigest,
              observed.worktreeIdentity == source.worktreeIdentity,
              observed.engineeringExecutionJobId == source.engineeringExecutionJobId,
              observed.executionRunId == source.executionRunId, observed.writerLeaseId == source.writerLeaseId,
              observed.terminalProofDigest == source.terminalProofDigest, observed.custodyRevision == source.custodyRevision,
              observed.baselineCommit == source.baselineCommit, observed.expectedCommitTreeOid == source.expectedCommitTreeOid,
              observed.escrowDigest == source.escrowDigest, observed.diffSha256 == source.diffSha256,
              observed.changedPathsDigest == source.changedPathsDigest,
              observed.requestId != source.requestId, observed.nonce != source.nonce,
              fresh(observed.issuedAt, within: 300), fresh(original.companionInventory.observedAt, within: 300),
              fresh(anchors.observedAt, within: 300), fresh(observation.remoteObservedAt, within: 300),
              anchors.isValid, anchors.gitProbeStatus == "COMPLETE", anchors.observationCoherence == "COHERENT",
              anchors.worktreeIdentity.status == "PROVEN",
              anchors.worktreeIdentity.pathDigest == identity.pathDigest,
              anchors.worktreeIdentity.device == identity.device, anchors.worktreeIdentity.inode == identity.inode,
              anchors.headAnchor == readback.committedSha, anchors.statusDigest == emptyDigest,
              readback.worktreeStatusDigest == emptyDigest, readback.indexState == "EMPTY", readback.worktreeState == "CLEAN",
              readback.currentHead == readback.committedSha, readback.canonicalHead == readback.committedSha,
              readback.expectedParent == source.baselineCommit, readback.commitTree == source.expectedCommitTreeOid,
              readback.uniqueCommits == [readback.committedSha], readback.changedPaths == source.observation.changedPaths,
              readback.changedPathsDigest == source.changedPathsDigest,
              readback.candidateContentDigest == source.observation.currentCandidateBytesDigest,
              observation.currentHead == readback.committedSha, observation.canonicalHead == readback.committedSha,
              observation.committedSha == readback.committedSha, observation.commitTree == readback.commitTree,
              observation.expectedParent == readback.expectedParent, observation.worktreeState == "CLEAN",
              observation.indexState == "EMPTY", observation.worktreeStatusDigest == emptyDigest,
              observation.changedPaths == readback.changedPaths, observation.changedPathsDigest == readback.changedPathsDigest,
              observation.currentCandidateBytesDigest == readback.candidateContentDigest,
              observation.remoteHead == readback.committedSha,
              observation.remoteAncestors.contains(readback.committedSha),
              observation.canonicalAncestors.contains(readback.committedSha),
              observation.remoteContainment == "PROVEN", observation.integrationContainment == "PROVEN",
              let writer = original.companionInventory.worktrees.first(where: {
                  $0.canonicalPathDigest == identity.pathDigest && $0.device == identity.device && $0.inode == identity.inode
              }) else { throw GoalGitCustodyObservationV1FactsProducerError.identityMismatch }
        let refreshedWriter = DesktopGoalGitCustodyObservationV2Worktree(
            head: readback.committedSha, branchRef: writer.branchRef, detached: writer.detached,
            bare: writer.bare, locked: writer.locked, prunable: writer.prunable, statusCompleteness: "COMPLETE",
            cleanliness: "CLEAN", stagedPaths: [], unstagedPaths: [], untrackedPaths: [], changedPaths: [],
            changedPathDigest: emptyDigest, owner: writer.owner, bindingStatus: writer.bindingStatus,
            goalId: writer.goalId, goalState: writer.goalState, writerCustody: writer.writerCustody,
            overlap: writer.overlap, retirement: writer.retirement, canonicalPathDigest: writer.canonicalPathDigest,
            device: writer.device, inode: writer.inode, rawStatusDigest: emptyDigest,
            identityStatus: writer.identityStatus, binding: writer.binding,
        )
        let inventory = original.companionInventory
        let refreshedInventory = DesktopGoalGitCustodyObservationV2CompanionInventory(
            contractVersion: inventory.contractVersion, repositoryPathDigest: inventory.repositoryPathDigest,
            observedAt: inventory.observedAt, status: inventory.status, completeness: inventory.completeness,
            worktrees: inventory.worktrees.map { $0.canonicalPathDigest == identity.pathDigest ? refreshedWriter : $0 },
        )
        return GoalGitCustodyObservationV2Facts(v1: observed, writerWorktreeIdentity: identity,
                                               readObservationAnchors: anchors, companionInventory: refreshedInventory)
    }

}

struct GoalGitCustodyObservationV2Request: Codable, Equatable, Sendable {
    let requestVersion: Int
    let purpose: String
    let facts: GoalGitCustodyObservationV2Facts
    let signature: String

    init(facts: GoalGitCustodyObservationV2Facts, signature: String) {
        requestVersion = 2
        purpose = "GOAL_GIT_CUSTODY_OBSERVATION_V2"
        self.facts = facts
        self.signature = signature
    }
}

struct PreparedGoalGitCustodyObservationV2Request: Codable, Equatable, Sendable {
    let goalId: String
    let requestId: String
    let encodedBody: Data
    let canonicalDigest: String
}

extension PreparedGoalGitCustodyObservationV2Request {
    /// Verify the saved exact body against the current facts before any retry.
    func matches(_ facts: GoalGitCustodyObservationV2Facts) -> Bool {
        guard goalId == facts.v1.goalId, requestId == facts.v1.requestId, encodedBody.count <= 2_000_000,
              canonicalDigest == SHA256.hash(data: facts.canonicalBytes).map({ String(format: "%02x", $0) }).joined(),
              let body = try? JSONSerialization.jsonObject(with: encodedBody) as? [String: Any],
              Set(body.keys) == Set(["requestVersion", "purpose", "facts", "signature"]),
              body["requestVersion"] as? Int == 2, body["purpose"] as? String == "GOAL_GIT_CUSTODY_OBSERVATION_V2",
              let signature = body["signature"] as? String,
              signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil,
              let actual = body["facts"] as? NSDictionary,
              let expectedBytes = try? JSONEncoder().encode(facts),
              let expected = try? JSONSerialization.jsonObject(with: expectedBytes) as? NSDictionary else { return false }
        return actual.isEqual(expected)
    }
}

enum GoalGitCustodyIntegrationPreparedRequest: Sendable {
    case v1(PreparedGoalGitCustodyObservationRequest)
    case v2(PreparedGoalGitCustodyObservationV2Request, GoalGitCustodyObservationV2Facts)
}

protocol DesktopGoalGitCustodyV2CloudAPI: Sendable {
    func prepareGoalGitCustodyObservationV2(
        facts: GoalGitCustodyObservationV2Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        activeLease: DesktopWriterLeaseCustodyReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> PreparedGoalGitCustodyObservationV2Request

    func prepareGoalGitCustodyPostPushObservationV2(
        facts: GoalGitCustodyObservationV2Facts,
        original: GoalGitCustodyObservationV2Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
        anchors: DesktopMCPReadObservationAnchorsV2,
        activeLease: DesktopWriterLeaseCustodyReadback,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> PreparedGoalGitCustodyObservationV2Request

    func fetchGoalGitCustodyV2IntegrationReceipt(
        accessToken: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        context: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyIntegrationReceiptV1

    func fetchGoalGitCustodyV2CommitAdmission(
        accessToken: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        context: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> GoalGitCustodyCommitActionAdmissionV1

    func submitGoalGitCustodyObservationV2(
        _ prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
    ) async throws -> GoalGitCustodyObservationCloudReadback
}

extension CloudDeviceClient: DesktopGoalGitCustodyV2CloudAPI {}
