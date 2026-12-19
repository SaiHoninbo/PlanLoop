import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canonicalJson,
  computeWriterLeaseDigest,
  evaluateGoalGitCustody,
  evaluateGoalGitLifecycleReconciliation,
  evaluateGoalGitLifecycleReconciliationV2,
  goalGitCustodyIdentityDigest,
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
} from "@planloop/shared-contracts";
import {
  assertAuthoritativeCloseoutCustody,
  assertAuthoritativePredecessorCustody,
  finalizeGoalGitCustodyAfterWriterRelease,
  assertNoChangeClosureIsCurrent,
  readGoalGitCustody,
  recordGoalGitCustodyRevision,
} from "../src/goalGitCustodyService.js";
import { hasGoalGitCustodyIssuedPushAuthority, issueGoalGitCustodyPushAuthorityV1, persistGoalGitCustodyPushAuthority } from "../src/goalGitCustodyPushAuthorityService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
  repositoryId: "44444444-4444-4444-8444-444444444444",
  repositoryBindingId: "55555555-5555-4555-8555-555555555555",
  goalVersionId: "66666666-6666-4666-8666-666666666666",
  userId: "77777777-7777-4777-8777-777777777777",
  writerAuditId: "88888888-8888-4888-8888-888888888888",
};

const HASH = "a".repeat(64);
const HASH_B = "b".repeat(64);
const BASELINE = "c".repeat(40);
const COMMITTED = "d".repeat(40);
const INTEGRATION = "e".repeat(64);
const LEASE = {
  contractVersion: 1,
  messageType: "writer.lease",
  leaseId: "lease-1",
  ownerId: "44444444-4444-4444-8444-444444444444",
  repositoryBindingId: ids.repositoryBindingId,
  executionRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  scopeDigest: HASH_B,
  expectedHead: BASELINE,
  allowedRelativePaths: ["apps/cloud"],
  issuedAt: "2026-09-04T00:00:00.000Z",
  expiresAt: "2026-09-07T00:00:00.000Z",
  renewBy: "2026-09-06T00:00:00.000Z",
  epoch: 3,
  fencingToken: 7,
} as const;
const LEASE_DIGEST = computeWriterLeaseDigest(LEASE);

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sourceEvaluation(overrides: Record<string, any> = {}): any {
  const acceptedIdentity = {
    repositoryBindingId: ids.repositoryBindingId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    custodyRevision: 3,
    writerLease: { leaseId: "lease-1", epoch: 3, fencingToken: 7, leaseDigest: LEASE_DIGEST },
    acceptedCandidate: { baselineCommit: BASELINE, escrowDigest: HASH_B, diffSha256: HASH, changedPathsDigest: HASH_B },
  };
  const currentAuthorityReadback = {
    repositoryBindingId: ids.repositoryBindingId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    custodyRevision: 3,
    acceptedCandidate: { ...acceptedIdentity.acceptedCandidate },
  };
  const currentWriterAuthority = {
    status: "ACTIVE",
    referencedLeaseId: "lease-1",
    referencedLeaseDigest: LEASE_DIGEST,
    currentEpoch: 3,
    currentFencingToken: 7,
    transitionProof: { valid: false, transition: "NONE", referencesAcceptedLease: false, occurredAfterIntegration: false },
    supersedingWriterActive: false,
  };
  const observation = {
    branchRef: "phase-b-candidate",
    worktreeRealpath: "/private/tmp/phase-b-candidate",
    worktreeStatusDigest: HASH,
    worktreeState: "CLEAN",
    indexState: "EMPTY",
    currentHead: BASELINE,
    canonicalHead: BASELINE,
    remoteHead: BASELINE,
    committedSha: null,
    containment: "NOT_PROVEN",
    uniqueCommits: [],
    untrackedState: "NONE",
  };
  const proofs = {
    pmAcceptance: "VALID",
    verifier: "PASS",
    durableEscrowVerified: true,
    currentCandidateBytesMatchEscrow: true,
    observedGoalOwnedDeltaMatches: true,
    outOfScopeBytes: false,
    overlappingWriter: false,
    canonicalAncestryAdmissible: true,
    matchingCommitObserved: false,
    commitTreeMatchesAcceptedRevision: true,
    expectedParentMatches: true,
    extraLocalCommits: false,
    freshRemoteReadback: true,
    remoteContainsMatchingCommit: false,
    forcePushRequired: false,
    explicitPushAuthority: true,
    canonicalLineageAdvanced: false,
    remoteLineageAdvanced: false,
    integrationContainmentProven: false,
    remoteContainmentProven: false,
    ambiguousUniqueSourceBytes: false,
    childGoalReferencesCustody: false,
    durableEscrowOutsideDisposableWorkspace: true,
    retirementObserved: false,
  };
  return {
    mode: "SOURCE_CHANGE",
    acceptedIdentity: { ...acceptedIdentity, ...(overrides.acceptedIdentity ?? {}) },
    currentAuthorityReadback: { ...currentAuthorityReadback, ...(overrides.currentAuthorityReadback ?? {}) },
    currentWriterAuthority: { ...currentWriterAuthority, ...(overrides.currentWriterAuthority ?? {}) },
    observation: { ...observation, ...(overrides.observation ?? {}) },
    proofs: { ...proofs, ...(overrides.proofs ?? {}) },
    ...(overrides.deviceAttestation ? { deviceAttestation: overrides.deviceAttestation } : {}),
    ...(overrides.lifecycleReconciliation ? { lifecycleReconciliation: overrides.lifecycleReconciliation } : {}),
  };
}

function noSourceEvaluation(): any {
  return {
    mode: "NO_SOURCE_CHANGE",
    repositoryBindingId: ids.repositoryBindingId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    explicitTerminalProof: true,
  };
}

function signedObservation(
  requestId: string,
  overrides: { issuedAt?: string; expectedCommitTreeOid?: string; observation?: Record<string, unknown> } = {},
) {
  const fixture = JSON.parse(readFileSync(new URL("../../../packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as { payload: Record<string, any> };
  const payload = fixture.payload;
  return parseGoalGitCustodyObservationV1({
    requestVersion: 1,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
    signature: "A".repeat(86),
    facts: {
      ...payload,
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      repositoryId: ids.repositoryId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      repositoryBindingId: ids.repositoryBindingId,
      requestId,
      engineeringExecutionJobId: "99999999-9999-4999-8999-999999999999",
      executionRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      writerLeaseId: LEASE.leaseId,
      terminalProofDigest: HASH,
      custodyRevision: 3,
      baselineCommit: BASELINE,
      ...(overrides.expectedCommitTreeOid ? { expectedCommitTreeOid: overrides.expectedCommitTreeOid } : {}),
      escrowDigest: HASH_B,
      diffSha256: HASH,
      changedPathsDigest: HASH_B,
      observation: {
        ...payload.observation,
        branchRef: "refs/heads/main",
        canonicalHead: BASELINE,
        expectedParent: BASELINE,
        changedPathsDigest: HASH_B,
        currentCandidateBytesDigest: HASH,
        escrowBytesDigest: HASH_B,
        ...(overrides.observation ?? {}),
      },
      ...(overrides.issuedAt ? { issuedAt: overrides.issuedAt } : {}),
    },
  });
}

function signedObservationV2(requestId: string, issuedAt: string, writerCustody: "ACTIVE" | "RELEASED" | "FENCED" = "RELEASED") {
  const v1 = signedObservation(requestId, {
    issuedAt,
    observation: {
      branchRef: "refs/heads/main",
      worktreeState: "CLEAN",
      indexState: "EMPTY",
      currentHead: COMMITTED,
      canonicalHead: COMMITTED,
      remoteHead: COMMITTED,
      committedSha: COMMITTED,
      commitTree: "e".repeat(40),
      expectedParent: BASELINE,
      remoteObservedAt: new Date(Date.parse(issuedAt) - 1_000).toISOString(),
      canonicalAncestors: [BASELINE, COMMITTED],
      remoteAncestors: [BASELINE, COMMITTED],
      uniqueCommits: [],
    },
  }).facts;
  const acceptedIdentity = sourceEvaluation().acceptedIdentity;
  const writerWorktreeIdentity = { pathDigest: "a".repeat(64), device: "12", inode: "34" };
  const binding = {
    repositoryBindingId: v1.repositoryBindingId,
    goalId: v1.goalId,
    goalVersionId: v1.goalVersionId,
    custodyRevision: v1.custodyRevision,
    writerLeaseId: v1.writerLeaseId,
    writerEpoch: acceptedIdentity.writerLease.epoch,
    writerFencingToken: acceptedIdentity.writerLease.fencingToken,
    authorityDigest: goalGitCustodyIdentityDigest(acceptedIdentity),
  };
  return parseGoalGitCustodyObservationV2({
    requestVersion: 2,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2",
    signature: "A".repeat(86),
    facts: {
      ...v1,
      writerWorktreeIdentity,
      readObservationAnchors: {
        observedAt: issuedAt,
        headAnchor: COMMITTED,
        statusDigest: HASH_B,
        observationId: requestId,
        observationCoherence: "COHERENT",
        gitProbeStatus: "COMPLETE",
        worktreeIdentity: { status: "PROVEN", ...writerWorktreeIdentity },
      },
      companionInventory: {
        contractVersion: 2,
        repositoryPathDigest: v1.worktreeIdentity.pathDigest,
        observedAt: issuedAt,
        status: "PASS",
        completeness: "COMPLETE",
        worktrees: [{
          head: COMMITTED,
          branchRef: "refs/heads/main",
          detached: false,
          bare: false,
          locked: false,
          prunable: false,
          statusCompleteness: "COMPLETE",
          cleanliness: "CLEAN",
          stagedPaths: [],
          unstagedPaths: [],
          untrackedPaths: [],
          changedPaths: [],
          changedPathDigest: HASH_B,
          owner: "CURRENT_GOAL",
          bindingStatus: "MATCHED",
          goalId: v1.goalId,
          goalState: "ACTIVE",
          writerCustody,
          overlap: "NONE",
          retirement: "NOT_APPLICABLE",
          canonicalPathDigest: writerWorktreeIdentity.pathDigest,
          device: writerWorktreeIdentity.device,
          inode: writerWorktreeIdentity.inode,
          rawStatusDigest: HASH_B,
          identityStatus: "PROVEN",
          binding,
        }],
      },
    },
  });
}

function closedV2Evidence(requestId: string, writerCustody: "ACTIVE" | "RELEASED" | "FENCED" = "RELEASED") {
  const deviceAttestation = signedObservationV2(requestId, new Date().toISOString(), writerCustody);
  const lifecycleReconciliation = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation, classifications: [] });
  expect(lifecycleReconciliation.status).toBe("PASS");
  return { deviceAttestation, lifecycleReconciliation };
}

function makePrisma() {
  const state: any = {
    goals: new Map([[ids.goalId, { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId }]]),
    bindings: new Map([[ids.repositoryBindingId, { id: ids.repositoryBindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, repositoryId: ids.repositoryId }]]),
    versions: new Map([[ids.goalVersionId, { id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId }]]),
    repositories: new Map([[ids.repositoryId, { id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE" }]]),
    custodies: new Map(),
    revisions: [],
    audits: new Map(),
    transactions: Promise.resolve(),
  };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) },
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    goalRepoBinding: { findUnique: async ({ where }: any) => state.bindings.get(where.id) ?? null },
    goalVersion: { findUnique: async ({ where }: any) => state.versions.get(where.id) ?? null },
    logicalRepository: { findUnique: async ({ where }: any) => state.repositories.get(where.id) ?? null },
    auditEvent: {
      findUnique: async ({ where }: any) => state.audits.get(where.id) ?? null,
      findMany: async ({ where }: any) => [...state.audits.values()]
        .filter((row: any) => row.resourceType === where.resourceType && row.resourceId === where.resourceId
          && (typeof where.action === "string" ? where.action === row.action : where.action?.in?.includes(row.action)))
        .sort((a: any, b: any) => Number(a.createdAt) - Number(b.createdAt)),
      create: async ({ data }: any) => { const row = { ...data }; state.audits.set(row.id, row); return row; },
    },
    goalGitCustody: {
      findFirst: async ({ where }: any) => [...state.custodies.values()].find((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      findMany: async ({ where }: any) => [...state.custodies.values()].filter((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)),
      findUnique: async ({ where }: any) => state.custodies.get(where.id) ?? null,
      create: async ({ data }: any) => { const row = { ...data, createdAt: new Date(), updatedAt: new Date() }; state.custodies.set(row.id, row); return row; },
      update: async ({ where, data }: any) => { const row = state.custodies.get(where.id); Object.assign(row, data, { updatedAt: new Date() }); return row; },
    },
    goalGitCustodyRevision: {
      findUnique: async ({ where }: any) => state.revisions.find((row: any) =>
        where.id ? row.id === where.id : row.custodyId === where.custodyId_revision?.custodyId && row.revision === where.custodyId_revision?.revision) ?? null,
      findFirst: async ({ where, orderBy }: any) => {
        const rows = state.revisions.filter((row: any) => Object.entries(where).every(([key, value]) => row[key] === value));
        return rows.sort((a: any, b: any) => (orderBy?.revision === "desc" ? b.revision - a.revision : a.revision - b.revision))[0] ?? null;
      },
      create: async ({ data }: any) => { const row = { ...data, createdAt: new Date() }; state.revisions.push(row); return row; },
    },
  };
  tx.$transaction = async (work: any) => {
    const previous = state.transactions;
    let release!: () => void;
    state.transactions = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await work(tx); } finally { release(); }
  };
  tx._state = state;
  return tx;
}

function addWriterAudit(prisma: any) {
  prisma._state.audits.set(ids.writerAuditId, {
    id: ids.writerAuditId,
    organizationId: ids.organizationId,
    resourceId: ids.repositoryBindingId,
    resourceType: "WRITER_LEASE",
    action: "WRITER_LEASE_ISSUED",
    actorUserId: null,
    createdAt: new Date(LEASE.issuedAt),
    metadata: {
      schemaVersion: 1,
      action: "WRITER_LEASE_ISSUED",
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      repositoryBindingId: ids.repositoryBindingId,
      lease: LEASE,
      occurredAt: LEASE.issuedAt,
      actorUserId: null,
      currentEpoch: LEASE.epoch,
      currentFencingToken: LEASE.fencingToken,
      recovery: null,
    },
  });
}

function addWriterFence(prisma: any) {
  prisma._state.audits.set(`${ids.writerAuditId}-fence`, {
    id: `${ids.writerAuditId}-fence`,
    organizationId: ids.organizationId,
    resourceId: ids.repositoryBindingId,
    resourceType: "WRITER_LEASE",
    action: "WRITER_LEASE_FENCED",
    actorUserId: null,
    createdAt: new Date("2026-09-05T10:00:00.000Z"),
    metadata: {
      schemaVersion: 1,
      action: "WRITER_LEASE_FENCED",
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      repositoryBindingId: ids.repositoryBindingId,
      lease: LEASE,
      occurredAt: "2026-09-05T10:00:00.000Z",
      actorUserId: null,
      currentEpoch: 4,
      currentFencingToken: 8,
      recovery: {
        recoveryId: "recovery-1",
        idempotencyKey: "recovery-1",
        requestDigest: HASH,
        reason: "LEASE_EXPIRED_AND_FENCED",
        canonicalHead: BASELINE,
        canonicalStatusDigest: HASH_B,
        fencedWorktreeDigests: [],
        overlappingPaths: [],
      },
    },
  });
}

describe("Phase B durable custody reconciled with Phase A", () => {
  // This suite models a live lease issued on 2026-09-04 and expires on
  // 2026-09-07. Pin the evaluation clock within that interval so advancing
  // wall time cannot silently turn the intended ACTIVE-lease scenarios into
  // expiry/fencing tests.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-06T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("persists the latest SOURCE_CHANGE payload and exact durable readback", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const result = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "custody-source",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation(),
      recordedByUserId: ids.userId,
    });
    expect(result.currentRevision).toBe(1);
    expect(result.mode).toBe("SOURCE_CHANGE");
    expect(result.repositoryBindingId).toBe(ids.repositoryBindingId);
    expect(result.goalVersionId).toBe(ids.goalVersionId);
    expect(result.custodyRevision).toBe(3);
    expect(result.evaluation.mode).toBe("SOURCE_CHANGE");
    expect(result.decision.state).toBe("COMMIT_ELIGIBLE");
    expect(result.decision.successorAdmission).toBe("BLOCKED");
    const row = [...prisma._state.revisions][0];
    expect(row.evaluationDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(row.decisionDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns the exact immutable signed observation binding and rejects stale or tampered ledger readback", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const envelope = signedObservation("custody-binding");
    const result = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: envelope.facts.requestId,
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({ deviceAttestation: envelope }),
    });
    const revision = prisma._state.revisions[0];
    const binding = result.signedObservationBinding;

    expect(binding).toMatchObject({
      schemaVersion: 1,
      purpose: "GOAL_GIT_CUSTODY_OBSERVATION_BINDING",
      signedObservation: envelope,
      writerLease: { leaseId: LEASE.leaseId, epoch: LEASE.epoch, fencingToken: LEASE.fencingToken },
      custody: { custodyId: result.custodyId, revisionId: result.revisionId, revision: result.revision },
      integrity: {
        requestDigest: revision.requestDigest,
        evaluationDigest: revision.evaluationDigest,
        decisionDigest: revision.decisionDigest,
        auditEventId: revision.auditEventId,
        writerLeaseAuditEventId: ids.writerAuditId,
      },
    });
    const { bindingDigest, ...bindingPayload } = binding!;
    expect(bindingDigest).toBe(createHash("sha256").update(stableSerialize({
      domain: "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V1",
      ...bindingPayload,
    })).digest("hex"));

    const read = await readGoalGitCustody(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      custodyId: result.custodyId,
      revision: result.revision,
    });
    expect(read.signedObservationBinding).toEqual(binding);
    await expect(readGoalGitCustody(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      custodyId: result.custodyId,
      revision: result.revision + 1,
    })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_REVISION_STALE" });

    revision.requestDigest = HASH_B;
    await expect(readGoalGitCustody(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      custodyId: result.custodyId,
    })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE" });
  });

  it("rejects a V1 observation carrying a lifecycle PASS", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const envelope = signedObservation("v1-cannot-closeout");
    const { contentDigest: _digest, ...summary } = evaluateGoalGitLifecycleReconciliation({
      sourceCustodyClosed: true, classifications: [],
    });
    // Historical V1 records can contain PASS; new evaluations fail closed.
    const historical = { ...summary, status: "PASS" as const, sourceCustodyClosed: true, reasons: [] };
    const lifecycleReconciliation = {
      ...historical,
      contentDigest: createHash("sha256").update(canonicalJson(historical), "utf8").digest("hex"),
    };

    await expect(recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: envelope.facts.requestId,
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({ deviceAttestation: envelope, lifecycleReconciliation }),
    })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_V1_CANNOT_AUTHORIZE_LIFECYCLE_CLOSEOUT" });
    expect(prisma._state.revisions).toHaveLength(0);
  });

  it("requires the independently proven commit tree and limits push authority to both current leases", () => {
    const committedSha = "d".repeat(40);
    const commitTree = "e".repeat(40);
    const issuedAt = "2026-09-05T23:59:01.000Z";
    const remoteObservedAt = "2026-09-05T23:59:00.000Z";
    const envelope = signedObservation("99999999-9999-4999-8999-999999999998", {
      issuedAt,
      expectedCommitTreeOid: commitTree,
      observation: {
        worktreeState: "CLEAN",
        indexState: "EMPTY",
        currentHead: committedSha,
        canonicalHead: committedSha,
        remoteHead: BASELINE,
        committedSha,
        commitTree,
        expectedParent: BASELINE,
        canonicalAncestors: [committedSha, BASELINE],
        remoteAncestors: [BASELINE],
        uniqueCommits: [committedSha],
        remoteObservedAt,
      },
    });
    const evaluation = sourceEvaluation({
      deviceAttestation: envelope,
      observation: {
        ...sourceEvaluation().observation,
        worktreeState: "CLEAN",
        indexState: "EMPTY",
        uniqueCommits: [committedSha],
        currentHead: committedSha,
        canonicalHead: committedSha,
        remoteHead: BASELINE,
        committedSha,
      },
      proofs: {
        matchingCommitObserved: true,
        canonicalLineageAdvanced: true,
        commitTreeMatchesAcceptedRevision: false,
        expectedParentMatches: true,
        freshRemoteReadback: true,
        remoteContainsMatchingCommit: false,
        integrationContainmentProven: false,
        explicitPushAuthority: false,
      },
    });
    const custodyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const revisionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const readback: any = {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      repositoryId: ids.repositoryId,
      repositoryBindingId: ids.repositoryBindingId,
      custodyId,
      revisionId,
      revision: 4,
      currentRevision: 4,
      currentState: "COMMITTED",
      currentDecisionDigest: HASH,
      mode: "SOURCE_CHANGE",
      decision: { state: "COMMITTED" },
      evaluation,
      signedObservationBinding: {
        bindingDigest: HASH_B,
        signedObservation: envelope,
        custody: { custodyId, revisionId, revision: 4 },
      },
    };

    const now = Date.parse("2026-09-06T00:00:00.000Z");
    const authorityInput = {
      readback,
      registeredRemoteIdentity: "https://github.com/example/planloop.git",
      registeredDefaultBranch: "main",
      writerLeaseExpiresAt: LEASE.expiresAt,
      desktopLeaseExpiresAt: now + 60_000,
      now,
    };
    expect(() => issueGoalGitCustodyPushAuthorityV1(authorityInput))
      .toThrowError(expect.objectContaining({ code: "GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY" }));

    readback.evaluation.proofs.commitTreeMatchesAcceptedRevision = true;
    expect(evaluateGoalGitCustody(evaluation).state).toBe("COMMITTED");
    expect(evaluateGoalGitCustody({ ...evaluation, proofs: { ...evaluation.proofs, remoteLineageAdvanced: true } }).state)
      .toBe("RECONCILIATION_REQUIRED");
    expect(issueGoalGitCustodyPushAuthorityV1(authorityInput).expiresAt).toBe(new Date(now + 15_000).toISOString());
    const writerExpiry = new Date(now + 750).toISOString();
    expect(issueGoalGitCustodyPushAuthorityV1({ ...authorityInput, writerLeaseExpiresAt: writerExpiry }).expiresAt).toBe(writerExpiry);
    const desktopExpiry = now + 500;
    expect(issueGoalGitCustodyPushAuthorityV1({ ...authorityInput, desktopLeaseExpiresAt: desktopExpiry }).expiresAt)
      .toBe(new Date(desktopExpiry).toISOString());
    expect(() => issueGoalGitCustodyPushAuthorityV1({ ...authorityInput, writerLeaseExpiresAt: new Date(now).toISOString() }))
      .toThrowError(expect.objectContaining({ code: "GOAL_GIT_CUSTODY_PUSH_AUTHORITY_WRITER_INVALID" }));
    expect(() => issueGoalGitCustodyPushAuthorityV1({ ...authorityInput, desktopLeaseExpiresAt: now }))
      .toThrowError(expect.objectContaining({ code: "DESKTOP_LEASE_REQUIRED" }));

    const withWorktreeBranch = (branchRef: string) => {
      const signed = signedObservation(envelope.facts.requestId, {
        issuedAt,
        expectedCommitTreeOid: commitTree,
        observation: { ...envelope.facts.observation, branchRef },
      });
      return {
        ...authorityInput,
        readback: {
          ...readback,
          evaluation: { ...evaluation, deviceAttestation: signed },
          signedObservationBinding: { ...readback.signedObservationBinding, signedObservation: signed },
        },
      };
    };
    const worktreeBranch = `codex/planloop-run-${envelope.facts.executionRunId}`;
    for (const ref of [worktreeBranch, `refs/heads/${worktreeBranch}`]) {
      expect(issueGoalGitCustodyPushAuthorityV1(withWorktreeBranch(ref)).target.ref).toBe("refs/heads/main");
    }
    expect(() => issueGoalGitCustodyPushAuthorityV1(withWorktreeBranch("codex/planloop-run-55555555-5555-4555-8555-555555555555")))
      .toThrowError(expect.objectContaining({ code: "GOAL_GIT_CUSTODY_PUSH_AUTHORITY_BINDING_INVALID" }));
  });

  it("persists one exact push grant and rejects mismatched or out-of-window integration", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const requestId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const initial = signedObservationV2(requestId, new Date().toISOString(), "ACTIVE");
    const deviceAttestation = parseGoalGitCustodyObservationV2({ ...initial, facts: {
      ...initial.facts, expectedCommitTreeOid: "e".repeat(40),
      observation: { ...initial.facts.observation, branchRef: "main", remoteHead: BASELINE, remoteAncestors: [BASELINE],
        integrationContainment: "NOT_PROVEN", remoteContainment: "NOT_PROVEN", uniqueCommits: [COMMITTED] },
    } });
    const lifecycleReconciliation = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation, classifications: [] });
    const evaluation = sourceEvaluation({
      deviceAttestation, lifecycleReconciliation,
      observation: { currentHead: COMMITTED, canonicalHead: COMMITTED, remoteHead: BASELINE, committedSha: COMMITTED },
      proofs: { matchingCommitObserved: true, commitTreeMatchesAcceptedRevision: true, expectedParentMatches: true,
        freshRemoteReadback: true, remoteContainsMatchingCommit: false, integrationContainmentProven: false,
        canonicalLineageAdvanced: false, remoteLineageAdvanced: false, explicitPushAuthority: false },
    });
    const readback = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: requestId,
      writerLeaseAuditEventId: ids.writerAuditId, evaluation,
    });
    expect(readback.decision.state).toBe("COMMITTED");
    const binding = prisma._state.bindings.get(ids.repositoryBindingId);
    Object.assign(binding, { sessionId: deviceAttestation.facts.sessionId,
      canonicalRemoteIdentity: "https://github.com/example/planloop", branch: "main" });
    const desktopLeaseExpiresAt = Date.now() + 60_000;
    const input = { prisma, readback, registeredRemoteIdentity: binding.canonicalRemoteIdentity,
      registeredDefaultBranch: "main", actorUserId: ids.userId,
      writerLeaseExpiresAt: LEASE.expiresAt, desktopLeaseExpiresAt };
    const grant = await persistGoalGitCustodyPushAuthority(input);
    expect((await persistGoalGitCustodyPushAuthority(input)).authorityId).toBe(grant.authorityId);
    const issued = prisma._state.audits.get(grant.authorityId);
    expect(issued.metadata.grant).toEqual(grant);
    const facts = { ...deviceAttestation.facts, issuedAt: "2026-09-06T00:00:01.000Z",
      observation: { ...deviceAttestation.facts.observation, remoteHead: COMMITTED,
        remoteAncestors: [COMMITTED, BASELINE], remoteObservedAt: "2026-09-06T00:00:01.000Z" } };
    const check = (candidate: typeof facts) => hasGoalGitCustodyIssuedPushAuthority({
      prisma, facts: candidate, acceptedIdentity: evaluation.acceptedIdentity,
      registeredRemoteIdentity: binding.canonicalRemoteIdentity, registeredDefaultBranch: "main",
    });
    expect(await check(facts)).toBe(true);
    expect(await check({ ...facts, deviceId: ids.userId })).toBe(false);
    expect(await check({ ...facts, observation: { ...facts.observation, commitTree: "8".repeat(40) } })).toBe(false);
    expect(await check({ ...facts, issuedAt: "2026-09-06T00:00:30.000Z",
      observation: { ...facts.observation, remoteObservedAt: "2026-09-06T00:00:30.000Z" } })).toBe(false);
    issued.metadata.grant.commit.sha = "8".repeat(40);
    expect(await check(facts)).toBe(false);
  });

  it("fails closed when the persisted custody audit metadata diverges from its revision", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const result = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "custody-audit-binding",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation(),
    });
    const revision = prisma._state.revisions[0];
    const audit = prisma._state.audits.get(revision.auditEventId);
    audit.metadata.requestDigest = HASH_B;
    await expect(readGoalGitCustody(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      custodyId: result.custodyId,
    })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE" });
  });

  it("persists NO_SOURCE_CHANGE without fabricating a candidate identity", async () => {
    const prisma: any = makePrisma();
    const result = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "custody-no-source",
      evaluation: noSourceEvaluation(),
    });
    expect(result.mode).toBe("NO_SOURCE_CHANGE");
    expect(result.custodyRevision).toBeNull();
    expect(result.evaluation).toEqual(noSourceEvaluation());
    expect(result.decision.state).toBe("WORKING");
    expect(result.decision.successorAdmission).toBe("ALLOWED");
    expect([...prisma._state.custodies.values()][0].acceptedIdentity).toBe(Prisma.DbNull);
  });

  it("blocks a previously exact no-change closure after a later WriterLease event", () => {
    const evaluation = {
      mode: "NO_SOURCE_CHANGE",
      schemaVersion: 2,
      repositoryBindingId: ids.repositoryBindingId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      explicitTerminalProof: true,
      closureEventId: ids.writerAuditId,
      closureDigest: HASH,
      terminalAuditEventId: "99999999-9999-4999-8999-999999999999",
      terminalEventDigest: HASH_B,
      terminalProofDigest: HASH,
      observationDigest: HASH_B,
      requestId: "no-change-request-1",
      requestDigest: HASH,
      writerLeaseId: LEASE.leaseId,
      writerEpoch: LEASE.epoch,
      writerFencingToken: LEASE.fencingToken,
      writerLeaseDigest: computeWriterLeaseDigest(LEASE as any),
      jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      repositoryId: ids.repositoryId,
      baselineHead: BASELINE,
    } as any;
    const currentReadback = {
      resolutionStatus: "FENCED",
      reason: "NO_CHANGE_CLOSED",
      nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE",
      lease: LEASE,
      currentEpoch: LEASE.epoch + 1,
      currentFencingToken: LEASE.fencingToken + 1,
      noChangeClosure: {
        eventId: evaluation.closureEventId,
        closureDigest: evaluation.closureDigest,
        terminalProofDigest: evaluation.terminalProofDigest,
        observationDigest: evaluation.observationDigest,
      },
    } as any;
    expect(() => assertNoChangeClosureIsCurrent(currentReadback, evaluation)).not.toThrow();
    expect(() => assertNoChangeClosureIsCurrent({
      ...currentReadback,
      resolutionStatus: "ACTIVE",
      reason: "LEASE_ACTIVE",
      nextGoalAdmission: "HOLD",
      noChangeClosure: undefined,
    }, evaluation)).toThrow(/later WriterLease event/u);
    expect(() => assertNoChangeClosureIsCurrent({
      ...currentReadback,
      noChangeClosure: { ...currentReadback.noChangeClosure, eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    }, evaluation)).toThrow(/later WriterLease event/u);
  });

  it("is idempotent and rejects altered evaluation for the same key", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const input = {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "custody-retry",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation(),
    };
    const first = await recordGoalGitCustodyRevision(prisma, input);
    const retry = await recordGoalGitCustodyRevision(prisma, input);
    expect(retry.revisionId).toBe(first.revisionId);
    await expect(recordGoalGitCustodyRevision(prisma, { ...input, evaluation: sourceEvaluation({ proofs: { canonicalLineageAdvanced: true } }) })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT" });
    expect(prisma._state.revisions).toHaveLength(1);
  });

  it("serializes concurrent writes into monotonic revisions", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const [first, second] = await Promise.all([
      recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "concurrent-a", writerLeaseAuditEventId: ids.writerAuditId, evaluation: sourceEvaluation() }),
      recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "concurrent-b", writerLeaseAuditEventId: ids.writerAuditId, evaluation: sourceEvaluation({ observation: { currentHead: COMMITTED } }) }),
    ]);
    expect(new Set([first.revision, second.revision])).toEqual(new Set([1, 2]));
    expect(prisma._state.revisions).toHaveLength(2);
  });

  it("requires a scoped WriterLease AuditEvent for ACTIVE or terminal authority", async () => {
    const prisma: any = makePrisma();
    await expect(recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "writer-missing", evaluation: sourceEvaluation() })).rejects.toMatchObject({ code: "WRITER_LEASE_AUDIT_REQUIRED" });
    addWriterAudit(prisma);
    const result = await recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "writer-valid", writerLeaseAuditEventId: ids.writerAuditId, evaluation: sourceEvaluation() });
    expect(result.writerLeaseAuditEventId).toBe(ids.writerAuditId);
  });

  it("requires exact ACTIVE lease for commit and accepts a valid terminal transition only after integration", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const active = await recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "active", writerLeaseAuditEventId: ids.writerAuditId, evaluation: sourceEvaluation() });
    expect(active.decision.commitEligible).toBe(true);
    addWriterFence(prisma);
    const releasedTooEarly = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "released-early",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({
        currentWriterAuthority: {
          status: "RELEASED",
          currentEpoch: 4,
          currentFencingToken: 8,
          transitionProof: { valid: true, transition: "RELEASE", referencesAcceptedLease: true, occurredAfterIntegration: true },
        },
      }),
    });
    expect(releasedTooEarly.decision.state).toBe("CUSTODY_STALE");
    const evidence = closedV2Evidence("released-after-integration");
    const closed = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "released-after-integration",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({
        ...evidence,
        currentWriterAuthority: {
          status: "RELEASED",
          currentEpoch: 4,
          currentFencingToken: 8,
          transitionProof: { valid: true, transition: "RELEASE", referencesAcceptedLease: true, occurredAfterIntegration: true },
        },
        observation: { currentHead: COMMITTED, canonicalHead: COMMITTED, remoteHead: COMMITTED,
          committedSha: COMMITTED, containment: "PROVEN" },
        proofs: { matchingCommitObserved: true, remoteContainsMatchingCommit: true, integrationContainmentProven: true },
      }),
    });
    expect(closed.decision.state).toBe("SOURCE_CUSTODY_CLOSED");
    expect(closed.decision.sourceCustodyClosed).toBe(true);
  });

  it("classifies stale and reconciliation before successor admission", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const stale = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "stale",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({ currentAuthorityReadback: { custodyRevision: 4 } }),
    });
    expect(stale.decision.state).toBe("CUSTODY_STALE");
    await expect(assertAuthoritativePredecessorCustody(prisma, ids.goalId, { custodyId: stale.custodyId, revision: stale.revision, identityDigest: stale.identityDigest })).rejects.toMatchObject({ code: "CUSTODY_STALE" });

    const reconciliation = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "reconciliation",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({ proofs: { canonicalLineageAdvanced: true } }),
    });
    expect(reconciliation.decision.state).toBe("RECONCILIATION_REQUIRED");
  });

  it("keeps closure, retirement eligibility, and retired admission monotonic", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    addWriterFence(prisma);
    const baseOverrides = {
      currentWriterAuthority: {
        status: "FENCED",
        currentEpoch: 4,
        currentFencingToken: 8,
        transitionProof: { valid: true, transition: "FENCE", referencesAcceptedLease: true, occurredAfterIntegration: true },
      },
      observation: { currentHead: COMMITTED, canonicalHead: COMMITTED, remoteHead: COMMITTED,
        committedSha: COMMITTED, containment: "PROVEN" },
      proofs: { matchingCommitObserved: true, remoteContainsMatchingCommit: true, integrationContainmentProven: true, remoteContainmentProven: true },
    };
    const closeEvidence = closedV2Evidence("retirement-eligible", "FENCED");
    const closed = await recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "retirement-eligible", writerLeaseAuditEventId: ids.writerAuditId, evaluation: sourceEvaluation({ ...baseOverrides, ...closeEvidence }) });
    expect(closed.decision.state).toBe("RETIREMENT_ELIGIBLE");
    expect(closed.decision.sourceCustodyClosed).toBe(true);
    await expect(assertAuthoritativePredecessorCustody(prisma, ids.goalId, { custodyId: closed.custodyId, revision: closed.revision, identityDigest: closed.identityDigest })).resolves.toBeUndefined();

    const retired = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: "retired",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({ ...baseOverrides, ...closedV2Evidence("retired", "FENCED"), proofs: { ...baseOverrides.proofs, retirementObserved: true } }),
    });
    expect(retired.decision.state).toBe("RETIRED");
    expect(retired.decision.sourceCustodyClosed).toBe(true);
    await expect(assertAuthoritativePredecessorCustody(prisma, ids.goalId, { custodyId: retired.custodyId, revision: retired.revision, identityDigest: retired.identityDigest })).resolves.toBeUndefined();
  });

  it("rejects tampered durable payloads", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const result = await recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "tamper", writerLeaseAuditEventId: ids.writerAuditId, evaluation: sourceEvaluation() });
    prisma._state.revisions[0].decisionDigest = createHash("sha256").update("tampered").digest("hex");
    await expect(readGoalGitCustody(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE" });
    expect(result.currentRevision).toBe(1);
  });

  it("requires custody closure for lifecycle closeout", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const open = await recordGoalGitCustodyRevision(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "open", writerLeaseAuditEventId: ids.writerAuditId, evaluation: sourceEvaluation() });
    await expect(assertAuthoritativeCloseoutCustody(prisma as any, ids.goalId, { custodyId: open.custodyId, revision: open.revision, identityDigest: open.identityDigest })).rejects.toMatchObject({ code: "SOURCE_CUSTODY_NOT_CLOSED" });
  });

  it("rejects missing V2 lifecycle evidence and cannot close with another observation's lifecycle", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    addWriterFence(prisma);
    const evidence = closedV2Evidence("v2-bound", "RELEASED");
    const other = closedV2Evidence("v2-other", "RELEASED");
    await expect(recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "v2-bound",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({ deviceAttestation: evidence.deviceAttestation }),
    })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_V2_LIFECYCLE_REQUIRED" });
    const mismatched = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "v2-bound",
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({
        deviceAttestation: evidence.deviceAttestation,
        lifecycleReconciliation: other.lifecycleReconciliation,
        currentWriterAuthority: { status: "RELEASED", currentEpoch: 4, currentFencingToken: 8,
          transitionProof: { valid: true, transition: "RELEASE", referencesAcceptedLease: true, occurredAfterIntegration: true } },
        observation: { currentHead: COMMITTED, canonicalHead: COMMITTED, remoteHead: COMMITTED,
          committedSha: COMMITTED, containment: "PROVEN" },
        proofs: { matchingCommitObserved: true, remoteContainsMatchingCommit: true, integrationContainmentProven: true },
      }),
    });
    expect(mismatched.decision.sourceCustodyClosed).toBe(false);
  });

  it("closes only from the exact signed integration and later WriterLease release audit, idempotently", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    const evidence = closedV2Evidence("v2-integrated", "ACTIVE");
    const evaluation = sourceEvaluation({
      ...evidence,
      currentWriterAuthority: { transitionProof: { valid: true, transition: "NONE", referencesAcceptedLease: true, occurredAfterIntegration: false } },
      observation: { currentHead: COMMITTED, canonicalHead: COMMITTED, remoteHead: COMMITTED,
        committedSha: COMMITTED, containment: "PROVEN" },
      proofs: { matchingCommitObserved: true, remoteContainsMatchingCommit: true, integrationContainmentProven: true,
        remoteContainmentProven: true, explicitPushAuthority: true, canonicalLineageAdvanced: true, remoteLineageAdvanced: true,
        childGoalReferencesCustody: true },
    });
    const source = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId, workspaceId: ids.workspaceId, idempotencyKey: "v2-integrated",
      writerLeaseAuditEventId: ids.writerAuditId, evaluation,
    });
    expect(source.decision.state).toBe("INTEGRATION_PROVEN");
    const terminal = { terminalProofDigest: HASH, canonicalHead: BASELINE, changedPathsDigest: HASH_B,
      terminalAt: "2026-09-05T23:59:58.000Z", executionStatus: "completed",
      testSummary: null, buildSummary: null, candidateContentDigest: HASH };
    const terminalAt = "2026-09-05T23:59:59.000Z";
    const releaseAt = "2026-09-06T00:00:01.000Z";
    const releaseId = "99999999-9999-4999-8999-999999999999";
    const proof = { organizationId: ids.organizationId, workspaceId: ids.workspaceId,
      repositoryBindingId: ids.repositoryBindingId, goalId: ids.goalId,
      jobId: evidence.deviceAttestation.facts.engineeringExecutionJobId,
      executionRunId: evidence.deviceAttestation.facts.executionRunId,
      writerLeaseId: LEASE.leaseId, writerEpoch: 3, writerFencingToken: 7,
      terminalProofDigest: HASH, candidateContentDigest: HASH,
      custodyId: source.custodyId, revision: source.revision,
      decisionDigest: source.currentDecisionDigest, observedAt: source.observedAt };
    function addEvent(id: string, action: string, occurredAt: string, schemaVersion: number, currentEpoch: number, currentFencingToken: number, integrationProof?: unknown) {
      prisma._state.audits.set(id, { id, organizationId: ids.organizationId, resourceId: ids.repositoryBindingId,
        resourceType: "WRITER_LEASE", action, actorUserId: null, createdAt: new Date(occurredAt),
        metadata: { schemaVersion, action, organizationId: ids.organizationId, workspaceId: ids.workspaceId,
          repositoryBindingId: ids.repositoryBindingId, lease: LEASE, occurredAt, currentEpoch, currentFencingToken,
          recovery: null, terminal, ...(integrationProof ? { integrationProof } : {}) } });
    }
    addEvent("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "WRITER_LEASE_TERMINAL_RECORDED", terminalAt, 6, 3, 7);
    vi.setSystemTime(new Date(releaseAt));
    addEvent(releaseId, "WRITER_LEASE_RELEASED", releaseAt, 7, 4, 8, proof);
    await finalizeGoalGitCustodyAfterWriterRelease(prisma, releaseId, source.custodyId, source.revision);
    const closed = await readGoalGitCustody(prisma, { organizationId: ids.organizationId,
      workspaceId: ids.workspaceId, goalId: ids.goalId, custodyId: source.custodyId });
    expect(closed.decision.state).toBe("SOURCE_CUSTODY_CLOSED");
    expect(closed.evaluation.mode === "SOURCE_CHANGE" && closed.evaluation.deviceAttestation?.facts.requestId).toBe("v2-integrated");
    await finalizeGoalGitCustodyAfterWriterRelease(prisma, releaseId, source.custodyId, source.revision);
    expect(prisma._state.revisions).toHaveLength(2);
    prisma._state.audits.get(releaseId).metadata.integrationProof.decisionDigest = HASH;
    await expect(readGoalGitCustody(prisma, { organizationId: ids.organizationId,
      workspaceId: ids.workspaceId, goalId: ids.goalId, custodyId: source.custodyId }))
      .rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE" });
  });

  it("does not honor a persisted V2 lifecycle PASS after its observation freshness window", async () => {
    const prisma: any = makePrisma();
    addWriterAudit(prisma);
    addWriterFence(prisma);
    const issuedAt = new Date().toISOString();
    const deviceAttestation = signedObservationV2("v2-stale-closeout", issuedAt);
    const lifecycleReconciliation = evaluateGoalGitLifecycleReconciliationV2({ deviceAttestation, classifications: [] });
    expect(lifecycleReconciliation.status).toBe("PASS");
    const result = await recordGoalGitCustodyRevision(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      idempotencyKey: deviceAttestation.facts.requestId,
      writerLeaseAuditEventId: ids.writerAuditId,
      evaluation: sourceEvaluation({
        deviceAttestation,
        lifecycleReconciliation,
        currentWriterAuthority: {
          status: "RELEASED",
          currentEpoch: 4,
          currentFencingToken: 8,
          transitionProof: { valid: true, transition: "RELEASE", referencesAcceptedLease: true, occurredAfterIntegration: true },
        },
        observation: {
          worktreeState: "CLEAN",
          indexState: "EMPTY",
          currentHead: COMMITTED,
          canonicalHead: COMMITTED,
          remoteHead: COMMITTED,
          committedSha: COMMITTED,
          containment: "PROVEN",
          untrackedState: "NONE",
        },
        proofs: {
          matchingCommitObserved: true,
          remoteContainsMatchingCommit: true,
          integrationContainmentProven: true,
          remoteContainmentProven: true,
        },
      }),
    });
    expect(result.decision.sourceCustodyClosed).toBe(true);

    vi.setSystemTime(new Date(Date.parse(issuedAt) + 5 * 60_000 + 1));
    await expect(assertAuthoritativeCloseoutCustody(prisma, ids.goalId, {
      custodyId: result.custodyId,
      revision: result.revision,
      identityDigest: result.identityDigest,
    })).rejects.toMatchObject({ code: "SOURCE_CUSTODY_NOT_CLOSED" });
  });

  it("fails closed when the durable custody models are not configured", async () => {
    const unavailable: any = { $transaction: async (work: any) => work({ goal: { findUnique: async () => ({ id: ids.goalId }) } }) };
    await expect(assertAuthoritativePredecessorCustody(unavailable, ids.goalId, undefined)).rejects.toMatchObject({ code: "RUNTIME_NOT_READY" });
    await expect(assertAuthoritativeCloseoutCustody(unavailable, ids.goalId, undefined)).rejects.toMatchObject({ code: "RUNTIME_NOT_READY" });
  });
});
