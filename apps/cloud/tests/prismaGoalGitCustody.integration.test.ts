import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  computeWriterLeaseDigest,
  type WriterLease,
} from "@planloop/shared-contracts";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import {
  assertAuthoritativePredecessorCustody,
  readGoalGitCustody,
  recordGoalGitCustodyRevision,
} from "../src/goalGitCustodyService.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const BASELINE = "a".repeat(40);
const HASH = sha256("goal-git-custody-integration");

async function setup() {
  prisma ??= new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  const fixture = await createPrismaFixture(prisma);
  const repositoryId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();

  await prisma.device.create({
    data: {
      id: deviceId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      publicKeyPem: "goal-git-custody-integration-device",
      publicKeyHash: sha256(deviceId),
      membershipId: fixture.membershipId,
      status: "ACTIVE",
      desktopLeaseExpiresAt: new Date(Date.now() + 120_000),
    },
  });
  await prisma.logicalRepository.create({
    data: {
      id: repositoryId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      logicalKey: `goal-git-custody-${repositoryId}`,
      displayName: "Goal Git Custody Integration Repository",
      normalizedRemoteIdentity: "https://example.com/goal-git-custody-integration",
      defaultBranch: "main",
      status: "ACTIVE",
    },
  });
  await prisma.membershipRepositoryAssignment.create({
    data: {
      id: randomUUID(),
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      membershipId: fixture.membershipId,
      repositoryId,
    },
  });
  await prisma.controlSession.create({
    data: {
      id: sessionId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      deviceId,
      membershipId: fixture.membershipId,
      repositoryId,
      authorityRevision: 1,
      status: "ACTIVE",
    },
  });
  await prisma.goal.create({
    data: {
      id: goalId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      codexGoalId: `codex-goal-${goalId}`,
      createdByUserId: fixture.userId,
    },
  });
  const version = await createGoalVersion(prisma, {
    goalId,
    workspaceId: fixture.workspaceId,
    actorUserId: fixture.userId,
    version: 1,
    contractSchemaVersion: 1,
    contractPayload: {
      objective: "durable Goal Git custody",
      acceptanceCriteria: [{
        criterionId: "custody",
        description: "persist an authoritative custody revision",
        required: true,
        verification: {
          verifierId: "integration",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: {},
          expectedResult: {},
          freeFormCommand: false,
        },
      }],
      constraints: [],
      nonGoals: [],
      stopConditions: [],
      verificationPolicy: {},
    },
  });
  await transitionGoalVersion(prisma, {
    goalVersionId: version.id,
    workspaceId: fixture.workspaceId,
    actorUserId: fixture.userId,
    toStatus: "ACTIVE",
    changeReason: "activate custody integration fixture",
    diffDigest: sha256("activate-custody-integration"),
    evidenceValidityImpact: "none",
    planInvalidationAssessment: "none",
  });
  const binding = await bindGoalRepository(prisma, fixture.userId, {
    workspaceId: fixture.workspaceId,
    sessionId,
    goalId,
    goalVersionId: version.id,
    expectedAuthorityRevision: 1,
    repositoryId,
    canonicalRemoteIdentity: "https://example.com/goal-git-custody-integration",
    branch: "main",
    inheritedHead: BASELINE,
    inheritedStatusDigest: HASH,
  });

  return { fixture, repositoryId, goalId, goalVersionId: version.id, binding };
}

function sourceEvaluation(ids: Awaited<ReturnType<typeof setup>>, lease: WriterLease) {
  const leaseDigest = computeWriterLeaseDigest(lease);
  return {
    mode: "SOURCE_CHANGE" as const,
    acceptedIdentity: {
      repositoryBindingId: ids.binding.bindingId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      custodyRevision: 1,
      writerLease: { leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken, leaseDigest },
      acceptedCandidate: { baselineCommit: BASELINE, escrowDigest: HASH, diffSha256: HASH, changedPathsDigest: HASH },
    },
    currentAuthorityReadback: {
      repositoryBindingId: ids.binding.bindingId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      custodyRevision: 1,
      acceptedCandidate: { baselineCommit: BASELINE, escrowDigest: HASH, diffSha256: HASH, changedPathsDigest: HASH },
    },
    currentWriterAuthority: {
      status: "ACTIVE" as const,
      referencedLeaseId: lease.leaseId,
      referencedLeaseDigest: leaseDigest,
      currentEpoch: lease.epoch,
      currentFencingToken: lease.fencingToken,
      transitionProof: { valid: false, transition: "NONE" as const, referencesAcceptedLease: false, occurredAfterIntegration: false },
      supersedingWriterActive: false,
    },
    observation: {
      branchRef: "main",
      worktreeRealpath: "/private/tmp/goal-git-custody-integration",
      worktreeStatusDigest: HASH,
      worktreeState: "CLEAN" as const,
      indexState: "EMPTY" as const,
      currentHead: BASELINE,
      canonicalHead: BASELINE,
      remoteHead: BASELINE,
      committedSha: null,
      containment: "NOT_PROVEN" as const,
      uniqueCommits: [],
      untrackedState: "NONE" as const,
    },
    proofs: {
      pmAcceptance: "VALID" as const,
      verifier: "PASS" as const,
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
    },
  };
}

describe.skipIf(!databaseUrl)("Prisma Goal Git custody reconciliation", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("persists latest Phase A payloads, supports idempotency/concurrency, and enforces immutability", async () => {
    const ids = await setup();
    const writerAuditEventId = randomUUID();
    const leaseIssuedAt = new Date(Date.now() - 30_000).toISOString();
    const lease: WriterLease = {
      contractVersion: 1,
      messageType: "writer.lease",
      leaseId: `lease-${ids.goalId}`,
      ownerId: `owner-${ids.goalId}`,
      repositoryBindingId: ids.binding.bindingId,
      executionRunId: `run-${ids.goalId}`,
      scopeDigest: HASH,
      expectedHead: BASELINE,
      allowedRelativePaths: ["packages/shared-contracts"],
      issuedAt: leaseIssuedAt,
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      renewBy: new Date(Date.now() + 30 * 60_000).toISOString(),
      epoch: 1,
      fencingToken: 1,
    };
    const leaseDigest = computeWriterLeaseDigest(lease);
    await prisma!.auditEvent.create({
      data: {
        id: writerAuditEventId,
        organizationId: ids.fixture.organizationId,
        actorUserId: null,
        action: "WRITER_LEASE_ISSUED",
        resourceType: "WRITER_LEASE",
        resourceId: ids.binding.bindingId,
        metadata: {
          schemaVersion: 1,
          action: "WRITER_LEASE_ISSUED",
          organizationId: ids.fixture.organizationId,
          workspaceId: ids.fixture.workspaceId,
          repositoryBindingId: ids.binding.bindingId,
          lease: lease as unknown as Record<string, unknown>,
          occurredAt: lease.issuedAt,
          actorUserId: null,
          currentEpoch: lease.epoch,
          currentFencingToken: lease.fencingToken,
          recovery: null,
        } as unknown as Prisma.InputJsonValue,
      },
    });

    const evaluation = sourceEvaluation(ids, lease);
    const first = await recordGoalGitCustodyRevision(prisma!, {
      organizationId: ids.fixture.organizationId,
      workspaceId: ids.fixture.workspaceId,
      idempotencyKey: "integration-first",
      writerLeaseAuditEventId: writerAuditEventId,
      recordedByUserId: ids.fixture.userId,
      evaluation,
    });
    expect(first.currentRevision).toBe(1);
    expect(first.identityDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(first.decision.state).toBe("COMMIT_ELIGIBLE");
    expect(first.evaluation.mode).toBe("SOURCE_CHANGE");

    const retry = await recordGoalGitCustodyRevision(prisma!, {
      organizationId: ids.fixture.organizationId,
      workspaceId: ids.fixture.workspaceId,
      idempotencyKey: "integration-first",
      writerLeaseAuditEventId: writerAuditEventId,
      recordedByUserId: ids.fixture.userId,
      evaluation,
    });
    expect(retry.revisionId).toBe(first.revisionId);

    const [second, third] = await Promise.all([
      recordGoalGitCustodyRevision(prisma!, { organizationId: ids.fixture.organizationId, workspaceId: ids.fixture.workspaceId, idempotencyKey: "integration-concurrent-a", writerLeaseAuditEventId: writerAuditEventId, evaluation }),
      recordGoalGitCustodyRevision(prisma!, { organizationId: ids.fixture.organizationId, workspaceId: ids.fixture.workspaceId, idempotencyKey: "integration-concurrent-b", writerLeaseAuditEventId: writerAuditEventId, evaluation }),
    ]);
    expect(new Set([first.revision, second.revision, third.revision])).toEqual(new Set([1, 2, 3]));

    const read = await readGoalGitCustody(prisma!, { organizationId: ids.fixture.organizationId, workspaceId: ids.fixture.workspaceId, goalId: ids.goalId, custodyId: first.custodyId });
    expect(read.currentRevision).toBe(3);
    expect(read.currentDecisionDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(await prisma!.goalGitCustodyRevision.count({ where: { custodyId: first.custodyId } })).toBe(3);
    expect(await prisma!.goalGitCustodyRevision.findUnique({ where: { id: first.revisionId } })).toMatchObject({ evaluationDigest: expect.stringMatching(/^[a-f0-9]{64}$/), decisionDigest: expect.stringMatching(/^[a-f0-9]{64}$/), writerLeaseAuditEventId: writerAuditEventId });

    await expect(prisma!.goalGitCustodyRevision.update({ where: { id: first.revisionId }, data: { state: "WORKING" } })).rejects.toThrow(/immutable/i);
    await expect(prisma!.goalGitCustodyRevision.delete({ where: { id: first.revisionId } })).rejects.toThrow(/immutable/i);
    await expect(prisma!.goalGitCustody.update({ where: { id: first.custodyId }, data: { mode: "NO_SOURCE_CHANGE" } })).rejects.toThrow(/immutable/i);

    const noSource = await recordGoalGitCustodyRevision(prisma!, {
      organizationId: ids.fixture.organizationId,
      workspaceId: ids.fixture.workspaceId,
      idempotencyKey: "integration-no-source",
      evaluation: { mode: "NO_SOURCE_CHANGE", repositoryBindingId: ids.binding.bindingId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, explicitTerminalProof: true },
    });
    expect(noSource.mode).toBe("NO_SOURCE_CHANGE");
    expect(noSource.custodyRevision).toBeNull();
    expect(noSource.decision.successorAdmission).toBe("BLOCKED");
    await expect(assertAuthoritativePredecessorCustody(prisma!, ids.goalId, { custodyId: noSource.custodyId, revision: noSource.revision, identityDigest: noSource.identityDigest })).rejects.toMatchObject({ code: "RECONCILIATION_REQUIRED" });
    expect(leaseDigest).toBe(evaluation.acceptedIdentity.writerLease.leaseDigest);
  });
});
