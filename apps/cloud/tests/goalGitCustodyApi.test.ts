import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evaluateGoalGitLifecycleReconciliation, evaluateGoalGitLifecycleReconciliationV2, goalGitCustodyIdentityDigest, parseGoalGitCustodyObservationV1, parseGoalGitCustodyObservationV2, type GoalGitCustodyObservationV2Envelope } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { readGoalGitCustodyObservationReceipt, readGoalGitCustodyObservationV2Receipt } from "../src/goalGitCustodyObservationService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "66666666-6666-4666-8666-666666666666";
const goalVersionId = "77777777-7777-4777-8777-777777777777";
const repositoryBindingId = "88888888-8888-4888-8888-888888888888";
const repositoryId = "55555555-5555-4555-8555-555555555555";

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
    .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function digest(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function signedEnvelope() {
  const fixture = JSON.parse(readFileSync(new URL("../../../packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as { payload: unknown };
  return parseGoalGitCustodyObservationV1({
    requestVersion: 1,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
    facts: fixture.payload,
    signature: "A".repeat(86),
  });
}

function signedV2Envelope(): GoalGitCustodyObservationV2Envelope {
  const v1 = signedEnvelope().facts;
  const writerWorktreeIdentity = { pathDigest: "a".repeat(64), device: "12", inode: "34" };
  const binding = {
    repositoryBindingId: v1.repositoryBindingId,
    goalId: v1.goalId,
    goalVersionId: v1.goalVersionId,
    custodyRevision: v1.custodyRevision,
    writerLeaseId: v1.writerLeaseId,
    writerEpoch: 3,
    writerFencingToken: 7,
    authorityDigest: "b".repeat(64),
  };
  const worktree = {
    head: v1.head,
    branchRef: v1.branch,
    detached: false,
    bare: false,
    locked: false,
    prunable: false,
    statusCompleteness: "COMPLETE" as const,
    cleanliness: "CLEAN" as const,
    stagedPaths: [] as string[],
    unstagedPaths: [] as string[],
    untrackedPaths: [] as string[],
    changedPaths: [] as string[],
    changedPathDigest: "c".repeat(64),
    owner: "CURRENT_GOAL" as const,
    bindingStatus: "MATCHED" as const,
    goalId: v1.goalId,
    goalState: "ACTIVE" as const,
    writerCustody: "ACTIVE" as const,
    overlap: "NONE" as const,
    retirement: "NOT_APPLICABLE" as const,
    canonicalPathDigest: writerWorktreeIdentity.pathDigest,
    device: writerWorktreeIdentity.device,
    inode: writerWorktreeIdentity.inode,
    rawStatusDigest: v1.statusDigest,
    identityStatus: "PROVEN" as const,
    binding,
  };
  return parseGoalGitCustodyObservationV2({
    requestVersion: 2,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2",
    facts: {
      ...v1,
      writerWorktreeIdentity,
      readObservationAnchors: {
        observedAt: v1.issuedAt,
        headAnchor: v1.head,
        statusDigest: v1.statusDigest,
        observationId: v1.requestId,
        observationCoherence: "COHERENT",
        gitProbeStatus: "COMPLETE",
        worktreeIdentity: {
          status: "PROVEN",
          ...writerWorktreeIdentity,
        },
      },
      companionInventory: {
        contractVersion: 2,
        repositoryPathDigest: v1.worktreeIdentity.pathDigest,
        observedAt: v1.issuedAt,
        status: "PASS",
        completeness: "COMPLETE",
        worktrees: [worktree],
      },
    },
    signature: "A".repeat(86),
  });
}

describe("Goal Git custody write boundary", () => {
  it("recovers only the exact durable signed observation receipt", async () => {
    const envelope = signedEnvelope();
    const evaluation = { deviceAttestation: envelope };
    const decision = { state: "WORKING" };
    const row = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      custodyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      revision: 4,
      state: "WORKING",
      decisionDigest: digest(decision),
      decision,
      evaluationDigest: digest(evaluation),
      evaluation,
      custody: { organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId },
    };
    const prisma = { goalGitCustodyRevision: { findMany: async () => [row] } };

    await expect(readGoalGitCustodyObservationReceipt(prisma as any, envelope)).resolves.toEqual({
      custodyId: row.custodyId,
      revisionId: row.id,
      revision: row.revision,
      state: row.state,
      decisionDigest: row.decisionDigest,
    });

    const changedFacts = { ...envelope.facts, branch: "release" };
    await expect(readGoalGitCustodyObservationReceipt(prisma as any, { ...envelope, facts: changedFacts }))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT" });
  });

  it("keeps V1 receipts readable only when they do not claim lifecycle closeout", async () => {
    const envelope = signedEnvelope();
    const lifecycleReconciliation = evaluateGoalGitLifecycleReconciliation({ sourceCustodyClosed: true, classifications: [] });
    const evaluation = { deviceAttestation: envelope, lifecycleReconciliation };
    const decision = { state: "SOURCE_CUSTODY_CLOSED", sourceCustodyClosed: true, lifecycleReconciliation };
    const row = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      custodyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      revision: 6,
      state: decision.state,
      sourceCustodyClosed: true,
      decisionDigest: digest(decision),
      decision,
      evaluationDigest: digest(evaluation),
      evaluation,
      custody: { organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId },
    };
    const prisma = { goalGitCustodyRevision: { findMany: async () => [row] } };

    await expect(readGoalGitCustodyObservationReceipt(prisma as any, envelope))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_V1_CANNOT_AUTHORIZE_LIFECYCLE_CLOSEOUT" });
  });

  it("recovers only an audit-bound V2 historical receipt for the exact signed request", async () => {
    const envelope = signedV2Envelope();
    const f = envelope.facts;
    const lifecycleReconciliation = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation: envelope, classifications: [] });
    const acceptedIdentity = {
      repositoryBindingId: f.repositoryBindingId, goalId: f.goalId, goalVersionId: f.goalVersionId,
      custodyRevision: f.custodyRevision,
      writerLease: { leaseId: f.writerLeaseId, epoch: 3, fencingToken: 7, leaseDigest: "f".repeat(64) },
      acceptedCandidate: { baselineCommit: f.baselineCommit, escrowDigest: f.escrowDigest,
        diffSha256: f.diffSha256, changedPathsDigest: f.changedPathsDigest },
    };
    const evaluation = {
      mode: "SOURCE_CHANGE",
      acceptedIdentity,
      currentAuthorityReadback: { repositoryBindingId: f.repositoryBindingId, goalId: f.goalId,
        goalVersionId: f.goalVersionId, custodyRevision: f.custodyRevision, acceptedCandidate: acceptedIdentity.acceptedCandidate },
      currentWriterAuthority: { status: "ACTIVE", referencedLeaseId: f.writerLeaseId,
        referencedLeaseDigest: acceptedIdentity.writerLease.leaseDigest, currentEpoch: 3, currentFencingToken: 7,
        transitionProof: { valid: true, transition: "NONE", referencesAcceptedLease: true, occurredAfterIntegration: false },
        supersedingWriterActive: false },
      observation: { branchRef: f.observation.branchRef, worktreeRealpath: null,
        worktreeStatusDigest: f.observation.worktreeStatusDigest, worktreeState: f.observation.worktreeState,
        indexState: f.observation.indexState, currentHead: f.observation.currentHead,
        canonicalHead: f.observation.canonicalHead, remoteHead: f.observation.remoteHead,
        committedSha: f.observation.committedSha, containment: "NOT_PROVEN",
        uniqueCommits: f.observation.uniqueCommits, untrackedState: "PRESENT" },
      proofs: { pmAcceptance: "VALID", verifier: "PASS", durableEscrowVerified: true,
        currentCandidateBytesMatchEscrow: true, observedGoalOwnedDeltaMatches: true,
        outOfScopeBytes: false, overlappingWriter: false, canonicalAncestryAdmissible: true,
        matchingCommitObserved: false, commitTreeMatchesAcceptedRevision: false, expectedParentMatches: false,
        extraLocalCommits: false, freshRemoteReadback: true, remoteContainsMatchingCommit: false,
        forcePushRequired: false, explicitPushAuthority: false, canonicalLineageAdvanced: false,
        remoteLineageAdvanced: false, integrationContainmentProven: false, remoteContainmentProven: false,
        ambiguousUniqueSourceBytes: false, childGoalReferencesCustody: true,
        durableEscrowOutsideDisposableWorkspace: true, retirementObserved: false },
      deviceAttestation: envelope, lifecycleReconciliation,
    };
    const decision = { state: "CANDIDATE_ACCEPTED", sourceCustodyClosed: false };
    const identityDigest = goalGitCustodyIdentityDigest(acceptedIdentity);
    const custody = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", organizationId, workspaceId, goalId,
      goalVersionId, repositoryBindingId, repositoryId, mode: "SOURCE_CHANGE", custodyRevision: f.custodyRevision,
      acceptedIdentity, identityDigest, currentRevision: 6, currentState: "COMMITTED", currentDecisionDigest: "c".repeat(64) };
    const row = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", custodyId: custody.id, custody,
      organizationId, workspaceId, goalId, mode: "SOURCE_CHANGE", identityDigest,
      revision: 5, idempotencyKey: f.requestId, state: decision.state, decisionDigest: digest(decision), decision,
      evaluationDigest: digest(evaluation), evaluation,
      writerLeaseAuditEventId: null, requestDigest: digest({ evaluation, writerLeaseAuditEventId: null }),
      auditEventId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", recordedByUserId: null,
      observedAt: new Date(), createdAt: new Date(),
    };
    const audit = { id: row.auditEventId, organizationId, actorUserId: null, action: "GOAL_GIT_CUSTODY_REVISION_RECORDED",
      resourceType: "GOAL_GIT_CUSTODY", resourceId: custody.id, metadata: {
        custodyId: custody.id, goalId, mode: row.mode, revision: row.revision, identityDigest,
        state: row.state, decisionDigest: row.decisionDigest, evaluationDigest: row.evaluationDigest,
        requestDigest: row.requestDigest, writerLeaseAuditEventId: null,
      } };
    const prisma = { goalGitCustodyRevision: { findMany: async () => [row] },
      auditEvent: { findUnique: async () => audit } };
    await expect(readGoalGitCustodyObservationV2Receipt(prisma as any, envelope)).resolves.toEqual({
      custodyId: row.custodyId, revisionId: row.id, revision: row.revision,
      state: row.state, decisionDigest: row.decisionDigest,
    });
    const changedFacts = { ...envelope.facts, branch: "release" };
    await expect(readGoalGitCustodyObservationV2Receipt(prisma as any, { ...envelope, facts: changedFacts }))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT" });
    const requestDigest = row.requestDigest;
    row.requestDigest = "e".repeat(64);
    await expect(readGoalGitCustodyObservationV2Receipt(prisma as any, envelope))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE" });
    row.requestDigest = requestDigest;
    audit.metadata.requestDigest = "e".repeat(64);
    await expect(readGoalGitCustodyObservationV2Receipt(prisma as any, envelope))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE" });
    audit.metadata.requestDigest = requestDigest;
    custody.identityDigest = "e".repeat(64);
    await expect(readGoalGitCustodyObservationV2Receipt(prisma as any, envelope))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE" });
  });

  it("fails closed on the historical caller-supplied revision route", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "workspace_member", userId: null }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/v1/goals/66666666-6666-4666-8666-666666666666/git-custody/revisions",
      payload: { evaluation: { proofs: { pmAcceptance: "VALID", explicitPushAuthority: true } } },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "GOAL_GIT_CUSTODY_SIGNED_OBSERVATION_REQUIRED" });
    await app.close();
  });

  it("keeps observation API versions on separate strict routes", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      controlPlaneStore: {} as any,
      goalBindingPrisma: {} as any,
      authoritySnapshotStore: {} as any,
      writerLeaseCustody: {} as any,
      resolveMembership: async () => ({ membershipActive: false, role: "workspace_member", userId: null }),
    });

    const v2OnV1 = await app.inject({
      method: "POST",
      url: "/v1/goals/66666666-6666-4666-8666-666666666666/git-custody/observations",
      payload: { requestVersion: 2, purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2" },
    });
    const v1OnV2 = await app.inject({
      method: "POST",
      url: "/v2/goals/66666666-6666-4666-8666-666666666666/git-custody/observations",
      payload: { requestVersion: 1, purpose: "GOAL_GIT_CUSTODY_OBSERVATION" },
    });

    expect(v2OnV1.statusCode).toBe(400);
    expect(v1OnV2.statusCode).toBe(400);
    await app.close();
  });
});
