import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalGoalVersionBytes, computePayloadDigest, parseGoalContractPayloadByVersion } from "@planloop/shared-contracts";

const mocks = vi.hoisted(() => ({
  assertAnchor: vi.fn(async () => undefined),
  verifyDisposition: vi.fn(async () => null as any),
  readCustody: vi.fn(async () => null as any),
  assertRepoCustody: vi.fn(async () => undefined),
  ledgerEvents: [] as any[],
}));
vi.mock("../src/goalGitCustodyService.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/goalGitCustodyService.js")>();
  return { ...original, assertAuthoritativePredecessorAnchor: mocks.assertAnchor };
});
vi.mock("../src/orphanExecutionDispositionService.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/orphanExecutionDispositionService.js")>();
  return { ...original, verifyStoredAppliedOrphanDispositionV1: mocks.verifyDisposition };
});
vi.mock("../src/executionAdmissionService.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/executionAdmissionService.js")>();
  return { ...original, assertRepoWideWriterCustodyInTransaction: mocks.assertRepoCustody };
});
vi.mock("../src/writerLeaseRecoveryService.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/writerLeaseRecoveryService.js")>();
  return { ...original, createWriterLeaseLedgerReaderInTransaction: () => ({ listEvents: async () => mocks.ledgerEvents }),
    readWriterLeaseCustody: mocks.readCustody };
});
import { validateOrphanV1ToV2BindingSuccessorTransition } from "../src/goalBindingService.js";

const org = "11111111-1111-4111-8111-111111111111";
const workspace = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const sourceVersionId = "44444444-4444-4444-8444-444444444444";
const targetVersionId = "55555555-5555-4555-8555-555555555555";
const sourceBindingId = "66666666-6666-4666-8666-666666666666";
const targetBindingId = "77777777-7777-4777-8777-777777777777";
const custodyId = "88888888-8888-4888-8888-888888888888";
const sessionId = "99999999-9999-4999-8999-999999999999";
const deviceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const repositoryId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const runId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const leaseId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function fixture() {
  const anchor = { kind: "SAME_GOAL_PREDECESSOR_ANCHOR", version: 1, predecessorGoalVersionId: sourceVersionId,
    predecessorGoalRepoBindingId: sourceBindingId, custodyId, revision: 4, identityDigest: "a".repeat(64) };
  const authorization = { contractVersion: 2, mode: "SAME_GOAL_ORPHAN_DISPOSITION", expiresAt: "2099-01-01T00:00:00.000Z",
    maxSuccessorJobs: 1, allowedCapabilities: ["LOCAL_SOURCE_WRITE"] };
  const sourcePayload = { objective: "original numeric V1", acceptanceClaims: [{ claimId: "c1", proposition: "old", scope: ["repo"], required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
    proofObligations: [{ obligationId: "p1", claimId: "c1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true } }],
    constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
  const targetPayload = { ...sourcePayload, objective: "same Goal numeric V2", verificationPolicy: { predecessorAnchor: anchor, orphanContinuationV2: authorization } };
  const sourceDigest = createHash("sha256").update(canonicalGoalVersionBytes(parseGoalContractPayloadByVersion(sourcePayload, 2), 2)).digest("hex");
  const targetDigest = createHash("sha256").update(canonicalGoalVersionBytes(parseGoalContractPayloadByVersion(targetPayload, 2), 2)).digest("hex");
  const sourceVersion = { id: sourceVersionId, organizationId: org, workspaceId: workspace, goalId, version: 1, status: "SUPERSEDED",
    contractSchemaVersion: 2, contractPayload: sourcePayload, contractDigest: sourceDigest };
  const targetVersion = { id: targetVersionId, organizationId: org, workspaceId: workspace, goalId, version: 2, status: "ACTIVE",
    contractSchemaVersion: 2, contractPayload: targetPayload, contractDigest: targetDigest };
  const predecessor = { id: sourceBindingId, organizationId: org, workspaceId: workspace, sessionId, goalId, goalVersionId: sourceVersionId,
    goalVersion: 1, goalVersionRecord: sourceVersion, repositoryId, canonicalRemoteIdentity: "https://github.com/acme/repo", branch: "main",
    inheritedHead: "b".repeat(40), inheritedStatusDigest: "c".repeat(64), authorityRevision: 4 };
  const applied = { goalVersionId: sourceVersionId, repositoryBindingId: sourceBindingId, executionRunId: runId, writerLeaseId: leaseId,
    dispositionId: "disposition-1", dispositionDigest: "e".repeat(64), fenceRecoveryId: "recovery-1", fenceEventDigest: "f".repeat(64),
    writerEpoch: 4, writerFencingToken: 5, currentEpoch: 5, currentFencingToken: 6,
    evidence: { savedExecutorEvidence: { sessionId, deviceId }, repositoryBaseline: { head: "1".repeat(40), statusDigest: "2".repeat(64) },
      supervisorObservation: { workspace: { snapshotDigest: "3".repeat(64) } } } };
  const fence = { action: "WRITER_LEASE_FENCED", lease: { leaseId, executionRunId: runId }, terminal: null, currentEpoch: 5, currentFencingToken: 6,
    recovery: { recoveryId: "recovery-1", canonicalHead: "1".repeat(40), canonicalStatusDigest: "2".repeat(64), fencedWorktreeDigests: ["3".repeat(64)] } };
  applied.fenceEventDigest = computePayloadDigest(fence);
  mocks.assertAnchor.mockClear(); mocks.verifyDisposition.mockReset(); mocks.verifyDisposition.mockResolvedValue(applied as any);
  mocks.readCustody.mockReset(); mocks.readCustody.mockResolvedValue({ resolutionStatus: "FENCED", writerAuthority: "RELEASED",
    currentEpoch: 5, currentFencingToken: 6, lease: { leaseId, executionRunId: runId } } as any);
  mocks.assertRepoCustody.mockClear(); mocks.ledgerEvents.splice(0, mocks.ledgerEvents.length, fence);
  const tx = {
    auditEvent: { findMany: async ({ where }: any) => {
      if (where.action === "GOAL_VERSION_TRANSITIONED") return [
        { resourceId: sourceVersionId, metadata: { fromStatus: "ACTIVE", toStatus: "SUPERSEDED" }, createdAt: new Date("2026-12-05T10:00:00.000Z") },
        { resourceId: targetVersionId, metadata: { fromStatus: "DRAFT", toStatus: "ACTIVE" }, createdAt: new Date("2026-12-05T11:00:00.000Z") },
      ];
      if (where.action === "GOAL_VERSION_CREATED") return [{ metadata: { goalId, version: 2, contractSchemaVersion: 2, contractDigest: targetDigest }, createdAt: new Date("2026-12-05T09:00:00.000Z") }];
      return [];
    } },
    engineeringExecutionJob: { findMany: async ({ where }: any) => where.status === "RUNNING"
      ? [{ id: "job-1", goalVersionId: sourceVersionId, repositoryBindingId: sourceBindingId, repositoryId, targetDeviceId: deviceId,
        executionRunId: runId, writerLeaseId: leaseId, status: "RUNNING", terminalResult: null, terminalAt: null, orphanDisposition: applied }]
      : [{ id: "job-1" }] },
  };
  return { anchor, sourceVersion, targetVersion, predecessor, applied, fence, tx, sourceDigest, targetDigest };
}

describe("V1 to V2 orphan Binding transition candidate", () => {
  it("requires separate numeric GoalVersion identities, schema digests, anchored lineage, disposition and closed custody", async () => {
    const f = fixture();
    const metadata = await validateOrphanV1ToV2BindingSuccessorTransition({ tx: f.tx, organizationId: org, workspaceId: workspace,
      goal: { id: goalId }, repository: { id: repositoryId }, predecessor: f.predecessor, targetVersion: f.targetVersion,
      supervisorVerifier: { verify: async () => ({ publicKeyFingerprint: "supervisor-key" }) } as any });
    expect(metadata).toMatchObject({ successorEdgeKind: "ORPHAN_CONTINUATION_V1_TO_V2", sourceGoalVersion: 1,
      sourceContractSchemaVersion: 2, targetGoalVersion: 2, targetContractSchemaVersion: 2,
      sourceContractDigest: f.sourceDigest, targetContractDigest: f.targetDigest,
      predecessorCustodyId: custodyId, orphanDispositionId: "disposition-1" });
    expect(mocks.assertAnchor).toHaveBeenCalledWith(f.tx, goalId, f.anchor);
    expect(mocks.assertRepoCustody).toHaveBeenCalledWith(expect.objectContaining({ allowAppliedOrphanBindingId: sourceBindingId }));
  });

  it("rejects a source Binding whose numeric revision contradicts its FK-backed GoalVersion", async () => {
    const f = fixture();
    await expect(validateOrphanV1ToV2BindingSuccessorTransition({ tx: f.tx, organizationId: org, workspaceId: workspace,
      goal: { id: goalId }, repository: { id: repositoryId }, predecessor: { ...f.predecessor, goalVersion: 2 },
      targetVersion: f.targetVersion, supervisorVerifier: { verify: async () => ({ publicKeyFingerprint: "supervisor-key" }) } as any }))
      .rejects.toMatchObject({ code: "GOAL_REPO_BINDING_CROSS_VERSION_EDGE_INVALID" });
  });
});
