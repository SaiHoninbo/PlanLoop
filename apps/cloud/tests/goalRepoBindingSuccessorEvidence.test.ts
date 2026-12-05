import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalGoalVersionBytes, parseGoalContractPayloadByVersion } from "@planloop/shared-contracts";
import { verifyExactGoalRepoBindingSuccessorEdgeV1, verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2 } from "../src/goalRepoBindingSuccessorEvidence.js";

const predecessorAnchorVerifier = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../src/goalGitCustodyService.js", () => ({ assertAuthoritativePredecessorAnchor: predecessorAnchorVerifier }));

const predecessor = {
  id: "binding-old", organizationId: "org-1", workspaceId: "workspace-1", sessionId: "session-1",
  goalId: "goal-1", goalVersionId: "goal-version-2", goalVersion: 2, repositoryId: "repo-1",
  canonicalRemoteIdentity: "https://github.com/acme/repo", branch: "main", inheritedHead: "a".repeat(40),
  inheritedStatusDigest: "b".repeat(64), authorityRevision: 4, boundAt: new Date("2026-12-05T01:00:00.000Z"),
};
const successor = {
  ...predecessor, id: "binding-new", authorityRevision: 5,
  boundAt: new Date("2026-12-05T02:00:00.000Z"),
};
const session = { id: "session-1", deviceId: "device-1", membershipId: "membership-1", currentGoalRepoBindingId: successor.id, authorityRevision: 5 };

function tx(overrides: { metadata?: Record<string, unknown>; pathChange?: boolean } = {}) {
  const currentLocation = { id: "location-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1",
    deviceId: "device-1", repositoryId: "repo-1", locationRevision: 2, canonicalRepoPathHash: "d".repeat(64),
    observedAt: new Date("2026-12-05T01:30:00.000Z") };
  const previous = { deviceRepositoryLocationId: "location-1", locationRevision: 1,
    canonicalRepoPathHash: overrides.pathChange === false ? currentLocation.canonicalRepoPathHash : "c".repeat(64),
    observedAt: new Date("2026-12-05T00:30:00.000Z") };
  return {
    auditEvent: { findMany: async () => [{ id: "audit-1", metadata: { predecessorBindingId: predecessor.id,
      authorityRevisionBefore: predecessor.authorityRevision, authorityRevisionAfter: successor.authorityRevision,
      goalVersion: successor.goalVersion, ...overrides.metadata } }] },
    deviceRepositoryLocation: { findUnique: async () => currentLocation },
    deviceRepositoryLocationRevision: { findUnique: async () => previous },
  };
}

describe("exact GoalRepoBinding successor evidence", () => {
  it("requires the one audited predecessor edge and an adjacent recorded path change", async () => {
    expect(await verifyExactGoalRepoBindingSuccessorEdgeV1({ tx: tx(), organizationId: "org-1", workspaceId: "workspace-1", session, predecessor, successor })).toBe(true);
    expect(await verifyExactGoalRepoBindingSuccessorEdgeV1({ tx: tx({ metadata: { predecessorBindingId: "binding-other" } }), organizationId: "org-1", workspaceId: "workspace-1", session, predecessor, successor })).toBe(false);
    expect(await verifyExactGoalRepoBindingSuccessorEdgeV1({ tx: tx({ pathChange: false }), organizationId: "org-1", workspaceId: "workspace-1", session, predecessor, successor })).toBe(false);
    expect(await verifyExactGoalRepoBindingSuccessorEdgeV1({ tx: tx(), organizationId: "other-org", workspaceId: "workspace-1", session, predecessor, successor })).toBe(false);
  });
});


describe("explicit orphan V1 to V2 Binding successor edge", () => {
  it("separates numeric GoalVersion from contract schema and requires the exact anchored edge", async () => {
    const organizationId = "11111111-1111-4111-8111-111111111111";
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const goalId = "33333333-3333-4333-8333-333333333333";
    const sourceVersionId = "44444444-4444-4444-8444-444444444444";
    const targetVersionId = "55555555-5555-4555-8555-555555555555";
    const sourceBindingId = "66666666-6666-4666-8666-666666666666";
    const targetBindingId = "77777777-7777-4777-8777-777777777777";
    const custodyId = "88888888-8888-4888-8888-888888888888";
    const anchor = { kind: "SAME_GOAL_PREDECESSOR_ANCHOR", version: 1, predecessorGoalVersionId: sourceVersionId,
      predecessorGoalRepoBindingId: sourceBindingId, custodyId, revision: 3, identityDigest: "a".repeat(64) };
    const authorization = { contractVersion: 2, mode: "SAME_GOAL_ORPHAN_DISPOSITION", expiresAt: "2099-01-01T00:00:00.000Z",
      maxSuccessorJobs: 1, allowedCapabilities: ["LOCAL_SOURCE_WRITE"] };
    const sourcePayload = { objective: "historical V1", acceptanceClaims: [{ claimId: "c1", proposition: "old", scope: ["repo"], required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
      proofObligations: [{ obligationId: "p1", claimId: "c1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true } }],
      constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const targetPayload = { ...sourcePayload, objective: "same Goal V2", verificationPolicy: { predecessorAnchor: anchor, orphanContinuationV2: authorization } };
    const sourceContract = parseGoalContractPayloadByVersion(sourcePayload, 2);
    const targetContract = parseGoalContractPayloadByVersion(targetPayload, 2);
    const sourceDigest = createHash("sha256").update(canonicalGoalVersionBytes(sourceContract, 2)).digest("hex");
    const targetDigest = createHash("sha256").update(canonicalGoalVersionBytes(targetContract, 2)).digest("hex");
    const sourceVersion = { id: sourceVersionId, goalId, organizationId, workspaceId, version: 1, status: "SUPERSEDED", contractSchemaVersion: 2, contractPayload: sourcePayload, contractDigest: sourceDigest };
    const targetVersion = { id: targetVersionId, goalId, organizationId, workspaceId, version: 2, status: "ACTIVE", contractSchemaVersion: 2, contractPayload: targetPayload, contractDigest: targetDigest };
    const predecessor = { id: sourceBindingId, organizationId, workspaceId, sessionId: "99999999-9999-4999-8999-999999999999", goalId,
      goalVersionId: sourceVersionId, goalVersion: 1, repositoryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", canonicalRemoteIdentity: "https://github.com/acme/repo",
      branch: "main", inheritedHead: "b".repeat(40), inheritedStatusDigest: "c".repeat(64), authorityRevision: 4, boundAt: new Date("2026-12-05T12:00:00.000Z") };
    const successor = { ...predecessor, id: targetBindingId, goalVersionId: targetVersionId, goalVersion: 2, authorityRevision: 6, boundAt: new Date("2026-12-05T14:00:00.000Z") };
    const session = { id: predecessor.sessionId, deviceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", membershipId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      currentGoalRepoBindingId: targetBindingId, authorityRevision: 6 };
    const lineage: any = { predecessorJobId: "job-old", predecessorRunId: "run-old", predecessorLeaseId: "lease-old",
      predecessorBindingId: sourceBindingId, successorBindingId: targetBindingId, goalId, repositoryId: predecessor.repositoryId,
      authorityRevision: 6,
      sourceGoalVersionId: sourceVersionId, sourceGoalVersion: 1, sourceContractSchemaVersion: 2, sourceGoalVersionDigest: sourceDigest,
      goalVersionId: targetVersionId, goalVersion: 2, contractSchemaVersion: 2, goalVersionDigest: targetDigest,
      dispositionId: "disposition-1", dispositionDigest: "e".repeat(64), fenceRecoveryId: "recovery-1", fenceEventDigest: "f".repeat(64),
      sourceWriterEpoch: 4, sourceWriterFencingToken: 5, sourceCurrentEpoch: 5, sourceCurrentFencingToken: 6 };
    const edgeMetadata = { successorEdgeContractVersion: 2, successorEdgeKind: "ORPHAN_CONTINUATION_V1_TO_V2",
      predecessorBindingId: sourceBindingId, authorityRevisionBefore: 5, authorityRevisionAfter: 6, goalVersion: 2,
      sourceGoalVersionId: sourceVersionId, sourceGoalVersion: 1, sourceContractSchemaVersion: 2, sourceContractDigest: sourceDigest,
      targetGoalVersionId: targetVersionId, targetGoalVersion: 2, targetContractSchemaVersion: 2, targetContractDigest: targetDigest,
      predecessorCustodyId: custodyId, predecessorCustodyRevision: 3, predecessorIdentityDigest: anchor.identityDigest,
      sourceJobId: lineage.predecessorJobId, sourceRunId: lineage.predecessorRunId, sourceWriterLeaseId: lineage.predecessorLeaseId,
      orphanDispositionId: lineage.dispositionId, orphanDispositionDigest: lineage.dispositionDigest,
      sourceFenceRecoveryId: lineage.fenceRecoveryId, sourceFenceEventDigest: lineage.fenceEventDigest,
      sourceWriterEpoch: lineage.sourceWriterEpoch, sourceWriterFencingToken: lineage.sourceWriterFencingToken,
      currentWriterEpoch: lineage.sourceCurrentEpoch, currentWriterFencingToken: lineage.sourceCurrentFencingToken };
    const rows = (resourceType: string, resourceId: string, action: string) => {
      if (resourceType === "GOAL_REPO_BINDING" && action === "GOAL_REPO_BINDING_SUCCESSOR_CREATED") return [{ id: "binding-edge", metadata: edgeMetadata }];
      if (resourceType === "GOAL_VERSION" && resourceId === sourceVersionId && action === "GOAL_VERSION_TRANSITIONED") return [{ id: "source-transition", metadata: { fromStatus: "ACTIVE", toStatus: "SUPERSEDED" }, createdAt: new Date("2026-12-05T10:00:00.000Z") }];
      if (resourceType === "GOAL_VERSION" && resourceId === targetVersionId && action === "GOAL_VERSION_TRANSITIONED") return [{ id: "target-transition", metadata: { fromStatus: "DRAFT", toStatus: "ACTIVE" }, createdAt: new Date("2026-12-05T11:00:00.000Z") }];
      if (resourceType === "GOAL_VERSION" && resourceId === targetVersionId && action === "GOAL_VERSION_CREATED") return [{ id: "target-created", metadata: { goalId, version: 2, contractSchemaVersion: 2, contractDigest: targetDigest }, createdAt: new Date("2026-12-05T09:00:00.000Z") }];
      return [];
    };
    const location = { id: "location-1", organizationId, workspaceId, membershipId: session.membershipId, deviceId: session.deviceId,
      repositoryId: predecessor.repositoryId, locationRevision: 2, canonicalRepoPathHash: "e".repeat(64),
      observedAt: new Date("2026-12-05T13:00:00.000Z"), updatedAt: new Date("2026-12-05T13:30:00.000Z") };
    const tx: any = {
      goalVersion: { findUnique: async ({ where }: any) => where.id === sourceVersionId ? sourceVersion : where.id === targetVersionId ? targetVersion : null },
      auditEvent: { findMany: async ({ where }: any) => rows(where.resourceType, where.resourceId, where.action) },
      deviceRepositoryLocation: { findUnique: async () => location },
      deviceRepositoryLocationRevision: { findUnique: async ({ where }: any) => where.deviceRepositoryLocationId_locationRevision.locationRevision === 1
        ? ({ deviceRepositoryLocationId: location.id, organizationId, workspaceId, membershipId: session.membershipId,
          deviceId: session.deviceId, repositoryId: predecessor.repositoryId, locationRevision: 1, canonicalRepoPathHash: "d".repeat(64),
          observedAt: new Date("2026-12-05T11:30:00.000Z"), createdAt: new Date("2026-12-05T11:30:00.000Z") })
        : ({ deviceRepositoryLocationId: location.id, organizationId, workspaceId, membershipId: session.membershipId,
          deviceId: session.deviceId, repositoryId: predecessor.repositoryId, locationRevision: 2,
          canonicalRepoPathHash: location.canonicalRepoPathHash, observedAt: location.observedAt,
          createdAt: new Date("2026-12-05T13:30:00.000Z") }) },
    };
    predecessorAnchorVerifier.mockClear();
    expect(await verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2({ tx, organizationId, workspaceId, session, predecessor, successor, lineage })).toBe(true);
    const mismatchedPredecessorHistory: any = { ...tx,
      deviceRepositoryLocationRevision: { findUnique: async ({ where }: any) => where.deviceRepositoryLocationId_locationRevision.locationRevision === 1
        ? ({ deviceRepositoryLocationId: location.id, organizationId, workspaceId, membershipId: session.membershipId,
          deviceId: "another-device", repositoryId: predecessor.repositoryId, locationRevision: 1,
          canonicalRepoPathHash: "d".repeat(64), observedAt: new Date("2026-12-05T11:30:00.000Z"),
          createdAt: new Date("2026-12-05T11:30:00.000Z") })
        : ({ deviceRepositoryLocationId: location.id, organizationId, workspaceId, membershipId: session.membershipId,
          deviceId: session.deviceId, repositoryId: predecessor.repositoryId, locationRevision: 2,
          canonicalRepoPathHash: location.canonicalRepoPathHash, observedAt: location.observedAt,
          createdAt: new Date("2026-12-05T13:30:00.000Z") }) },
    };
    expect(await verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2({ tx: mismatchedPredecessorHistory, organizationId, workspaceId, session, predecessor, successor, lineage })).toBe(false);
    expect(predecessorAnchorVerifier).toHaveBeenCalledWith(tx, goalId, anchor);
    expect(await verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2({ tx, organizationId, workspaceId, session, predecessor: { ...predecessor, goalVersion: 2 }, successor, lineage })).toBe(false);
    expect(await verifyExactGoalRepoBindingSuccessorEdgeV1({ tx, organizationId, workspaceId, session, predecessor, successor })).toBe(false);
  });
});
