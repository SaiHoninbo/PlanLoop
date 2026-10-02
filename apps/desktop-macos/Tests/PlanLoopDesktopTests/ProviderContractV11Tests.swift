import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct ProviderContractV11Tests {
    @Test
    func deviceProofGoldenVector() {
        let bytes = ProviderContractV11.deviceProofBytes(
            organizationId: "org-1",
            workspaceId: "workspace-1",
            deviceId: "device-1",
            challengeId: "challenge-1",
            nonce: "nonce-1",
            issuedAt: "2026-07-17T00:00:00.000Z",
        )
        #expect(bytes.base64EncodedString() == "UExBTkxPT1BfREVWSUNFX1BST09GX1YxLjEKMTU6b3JnYW5pemF0aW9uX2lkNTpvcmctMTEyOndvcmtzcGFjZV9pZDExOndvcmtzcGFjZS0xOTpkZXZpY2VfaWQ4OmRldmljZS0xMTI6Y2hhbGxlbmdlX2lkMTE6Y2hhbGxlbmdlLTE1Om5vbmNlNzpub25jZS0xOTppc3N1ZWRfYXQyNDoyMDI2LTA3LTE3VDAwOjAwOjAwLjAwMFo=")
    }

    @Test
    func heartbeatRequestDoesNotUseHumanBearerToken() throws {
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, identity: TestSigner())
        let request = try client.makeHeartbeatRequest(
            deviceId: "device-1",
            organizationId: "org-1",
            issuedAt: "2026-07-17T00:00:00.000Z",
            nonce: "nonce-1",
            status: "ONLINE",
            runtimeVersion: "1.0.0",
        )
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(request.httpMethod == "POST")
    }

    @Test
    func engineeringObservationV1RemainsRepositoryOnlyAndV2IsExplicitlySeparated() {
        let v1 = ProviderContractV11.engineeringWorkStatusObservationBytes(
            organizationId: "org-1",
            workspaceId: "workspace-1",
            sessionId: "session-1",
            deviceId: "signing-device-1",
            intentId: "intent-1",
            currentBranch: "main",
            currentHead: String(repeating: "a", count: 40),
            currentStatusDigest: String(repeating: "b", count: 64),
            requestId: "request-1",
            nonce: "nonce-12345678",
            issuedAt: "2026-09-16T00:00:00.000Z",
        )
        let v2 = ProviderContractV11.engineeringWorkStatusObservationV2Bytes(
            organizationId: "org-1",
            workspaceId: "workspace-1",
            sessionId: "session-1",
            deviceId: "signing-device-1",
            intentId: "intent-1",
            repositoryId: "repository-1",
            goalId: "goal-1",
            goalVersionId: "goal-version-1",
            goalRepoBindingId: "goal-binding-1",
            currentBranch: "main",
            currentHead: String(repeating: "a", count: 40),
            currentStatusDigest: String(repeating: "b", count: 64),
            worktreePathDigest: String(repeating: "c", count: 64),
            worktreeDevice: "42",
            worktreeInode: "9001",
            worktreeLocationRevision: 7,
            requestId: "request-1",
            nonce: "nonce-12345678",
            issuedAt: "2026-09-16T00:00:00.000Z",
        )
        let v1Text = String(decoding: v1, as: UTF8.self)
        let v2Text = String(decoding: v2, as: UTF8.self)
        #expect(v1Text.hasPrefix("PLANLOOP_ENGINEERING_WORK_STATUS_OBSERVATION_V1.1\n"))
        #expect(!v1Text.contains("worktree_path_digest"))
        #expect(v2Text.hasPrefix("PLANLOOP_ENGINEERING_WORK_STATUS_OBSERVATION_V2_V1.1\n"))
        #expect(v2Text.contains("proof_version2:V2"))
        #expect(v2Text.contains("worktree_path_digest64:" + String(repeating: "c", count: 64)))
        #expect(v2Text.contains("worktree_device2:42"))
        #expect(v2Text.contains("worktree_inode4:9001"))
        #expect(v2Text.contains("worktree_location_revision1:7"))
    }

    @Test
    func executionAdmissionObservationMatchesSharedGoldenVector() throws {
        let fixtureURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appending(path: "packages/shared-contracts/fixtures/executionAdmissionObservationV1.json")
        let fixture = try JSONDecoder().decode(ExecutionAdmissionObservationFixture.self, from: Data(contentsOf: fixtureURL))
        let payload = fixture.payload
        let bytes = ProviderContractV11.executionAdmissionObservationV1Bytes(
            organizationId: payload.organizationId,
            workspaceId: payload.workspaceId,
            sessionId: payload.sessionId,
            deviceId: payload.deviceId,
            intentId: payload.intentId,
            repositoryId: payload.repositoryId,
            goalId: payload.goalId,
            goalVersionId: payload.goalVersionId,
            repositoryBindingId: payload.repositoryBindingId,
            branch: payload.branch,
            head: payload.head,
            statusDigest: payload.statusDigest,
            worktreePathDigest: payload.worktreeIdentity.pathDigest,
            worktreeDevice: payload.worktreeIdentity.device,
            worktreeInode: payload.worktreeIdentity.inode,
            worktreeLocationRevision: payload.worktreeIdentity.locationRevision,
            requestId: payload.requestId,
            nonce: payload.nonce,
            issuedAt: payload.issuedAt,
        )
        #expect(bytes.base64EncodedString() == fixture.canonicalBase64)
        #expect(String(decoding: bytes, as: UTF8.self).hasPrefix("PLANLOOP_EXECUTION_ADMISSION_OBSERVATION_V1\n"))
    }

    @Test
    func goalGitCustodyObservationMatchesSharedGoldenVector() throws {
        let fixtureURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appending(path: "packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json")
        let fixture = try JSONDecoder().decode(GoalGitCustodyObservationFixture.self, from: Data(contentsOf: fixtureURL))
        let value = fixture.payload
        let facts = GoalGitCustodyObservationV1Facts(
            organizationId: value.organizationId,
            workspaceId: value.workspaceId,
            sessionId: value.sessionId,
            deviceId: value.deviceId,
            intentId: value.intentId,
            repositoryId: value.repositoryId,
            goalId: value.goalId,
            goalVersionId: value.goalVersionId,
            repositoryBindingId: value.repositoryBindingId,
            branch: value.branch,
            head: value.head,
            statusDigest: value.statusDigest,
            worktreeIdentity: .init(
                pathDigest: value.worktreeIdentity.pathDigest,
                device: value.worktreeIdentity.device,
                inode: value.worktreeIdentity.inode,
                locationRevision: value.worktreeIdentity.locationRevision,
            ),
            requestId: value.requestId,
            nonce: value.nonce,
            issuedAt: value.issuedAt,
            engineeringExecutionJobId: value.engineeringExecutionJobId,
            executionRunId: value.executionRunId,
            writerLeaseId: value.writerLeaseId,
            terminalProofDigest: value.terminalProofDigest,
            custodyRevision: value.custodyRevision,
            baselineCommit: value.baselineCommit,
            escrowDigest: value.escrowDigest,
            diffSha256: value.diffSha256,
            changedPathsDigest: value.changedPathsDigest,
            observation: .init(
                branchRef: value.observation.branchRef,
                worktreeStatusDigest: value.observation.worktreeStatusDigest,
                worktreeState: value.observation.worktreeState,
                indexState: value.observation.indexState,
                currentHead: value.observation.currentHead,
                canonicalHead: value.observation.canonicalHead,
                remoteHead: value.observation.remoteHead,
                committedSha: value.observation.committedSha,
                commitTree: value.observation.commitTree,
                expectedParent: value.observation.expectedParent,
                canonicalAncestors: value.observation.canonicalAncestors,
                remoteAncestors: value.observation.remoteAncestors,
                uniqueCommits: value.observation.uniqueCommits,
                changedPaths: value.observation.changedPaths,
                changedPathsDigest: value.observation.changedPathsDigest,
                currentCandidateBytesDigest: value.observation.currentCandidateBytesDigest,
                escrowBytesDigest: value.observation.escrowBytesDigest,
                escrowStorageClass: value.observation.escrowStorageClass,
                escrowManifestDigest: value.observation.escrowManifestDigest,
                remoteObservedAt: value.observation.remoteObservedAt,
                integrationContainment: value.observation.integrationContainment,
                remoteContainment: value.observation.remoteContainment,
                retirementObservedAt: value.observation.retirementObservedAt,
                retirementReferenceDigest: value.observation.retirementReferenceDigest,
            ),
        )

        let bytes = ProviderContractV11.goalGitCustodyObservationV1Bytes(facts: facts)
        #expect(bytes.base64EncodedString() == fixture.canonicalBase64)
        #expect(String(decoding: bytes, as: UTF8.self).hasPrefix("PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_V1\n"))
    }
}

private struct ExecutionAdmissionObservationFixture: Decodable {
    let payload: Payload
    let canonicalBase64: String

    struct Payload: Decodable {
        let organizationId: String
        let workspaceId: String
        let sessionId: String
        let deviceId: String
        let intentId: String
        let repositoryId: String?
        let goalId: String?
        let goalVersionId: String?
        let repositoryBindingId: String?
        let branch: String?
        let head: String?
        let statusDigest: String?
        let worktreeIdentity: WorktreeIdentity
        let requestId: String
        let nonce: String
        let issuedAt: String
    }

    struct WorktreeIdentity: Decodable {
        let pathDigest: String?
        let device: String?
        let inode: String?
        let locationRevision: Int?
    }
}

private struct GoalGitCustodyObservationFixture: Decodable {
    let payload: Payload
    let canonicalBase64: String

    struct Payload: Decodable {
        let organizationId: String
        let workspaceId: String
        let sessionId: String
        let deviceId: String
        let intentId: String
        let repositoryId: String
        let goalId: String
        let goalVersionId: String
        let repositoryBindingId: String
        let branch: String
        let head: String
        let statusDigest: String
        let worktreeIdentity: WorktreeIdentity
        let requestId: String
        let nonce: String
        let issuedAt: String
        let engineeringExecutionJobId: String
        let executionRunId: String
        let writerLeaseId: String
        let terminalProofDigest: String
        let custodyRevision: Int
        let baselineCommit: String
        let escrowDigest: String
        let diffSha256: String
        let changedPathsDigest: String
        let observation: Observation
    }

    struct WorktreeIdentity: Decodable {
        let pathDigest: String
        let device: String
        let inode: String
        let locationRevision: Int
    }

    struct Observation: Decodable {
        let branchRef: String?
        let worktreeStatusDigest: String?
        let worktreeState: String
        let indexState: String
        let currentHead: String?
        let canonicalHead: String?
        let remoteHead: String?
        let committedSha: String?
        let commitTree: String?
        let expectedParent: String?
        let canonicalAncestors: [String]
        let remoteAncestors: [String]
        let uniqueCommits: [String]
        let changedPaths: [String]
        let changedPathsDigest: String
        let currentCandidateBytesDigest: String
        let escrowBytesDigest: String
        let escrowStorageClass: String
        let escrowManifestDigest: String?
        let remoteObservedAt: String?
        let integrationContainment: String
        let remoteContainment: String
        let retirementObservedAt: String?
        let retirementReferenceDigest: String?
    }
}

private struct TestSigner: DeviceProofSigner {
    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "signature" }
}
