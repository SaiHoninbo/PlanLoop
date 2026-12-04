import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { computePayloadDigest, computeWriterLeaseDigest, engineeringIntentDigest, type EngineeringIntent } from "@planloop/shared-contracts";
import { persistEngineeringExecutionTerminalResult } from "../src/engineeringExecutionJobService.js";
import { bindGoalRepository, createGoalVersion, getWorkspaceAdminStaleBindingDiagnostics, transitionGoalVersion } from "../src/goalBindingService.js";
import {
  issueWriterLeaseWithinLockedTransaction,
  PrismaWriterLeaseCustodyStore,
  recordWriterLeaseTerminal,
} from "../src/writerLeaseRecoveryService.js";
import { createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const clients: PrismaClient[] = [];

function createClient(): PrismaClient {
  if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required for PostgreSQL integration tests");
  const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  clients.push(client);
  return client;
}

interface Fixture {
  prisma: PrismaClient;
  identity: PrismaFixture;
  jobId: string;
  intentId: string;
  executionRunId: string;
  deviceId: string;
  repositoryId: string;
  repositoryBindingId: string;
  writerLeaseId: string;
  expectedHead: string;
  changedPaths: string[];
  changedPathsDigest: string;
  terminalProofDigest: string;
  candidateContentDigest: string;
  testSummary: string;
  buildSummary: string;
  now: Date;
  custody: PrismaWriterLeaseCustodyStore;
}

async function createFixture(): Promise<Fixture> {
  const prisma = createClient();
  const identity = await createPrismaFixture(prisma);
  const fixtureStartedAt = Date.now();
  const repositoryId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  const intentId = `integration-${randomUUID()}`;
  const intentRevisionId = `revision-${randomUUID()}`;
  const jobId = randomUUID();
  const executionRunId = randomUUID();
  const expectedHead = "a".repeat(40);
  const changedPaths = ["apps/cloud/src/engineeringExecutionJobService.ts"];
  const changedPathsDigest = computePayloadDigest({ changedPaths: [...changedPaths].sort() });
  const terminalProofDigest = "c".repeat(64);
  const candidateContentDigest = "d".repeat(64);
  const testSummary = "PostgreSQL terminal persistence integration passed";
  const buildSummary = "Cloud source build passed";
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");

  await prisma.device.create({ data: {
    id: deviceId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    publicKeyPem: "postgres-terminal-integration-device",
    publicKeyHash: digest(deviceId),
    membershipId: identity.membershipId,
    status: "ACTIVE",
    desktopLeaseExpiresAt: new Date(fixtureStartedAt + 120_000),
  } });
  await prisma.logicalRepository.create({ data: {
    id: repositoryId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    logicalKey: `terminal-integration-${repositoryId}`,
    displayName: "Execution Job Persistence Integration",
    normalizedRemoteIdentity: `https://example.test/${repositoryId}`,
    defaultBranch: "main",
    status: "ACTIVE",
  } });
  await prisma.membershipRepositoryAssignment.create({ data: {
    id: randomUUID(),
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    membershipId: identity.membershipId,
    repositoryId,
  } });
  await prisma.controlSession.create({ data: {
    id: sessionId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    deviceId,
    membershipId: identity.membershipId,
    repositoryId,
    authorityRevision: 1,
    status: "ACTIVE",
  } });

  await prisma.goal.create({ data: {
    id: goalId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    codexGoalId: `terminal-integration-${goalId}`,
    createdByUserId: identity.userId,
  } });
  const version = await createGoalVersion(prisma, {
    goalId,
    workspaceId: identity.workspaceId,
    actorUserId: identity.userId,
    version: 1,
    contractSchemaVersion: 1,
    contractPayload: {
      objective: "Persist a Writer terminal proof in PostgreSQL.",
      acceptanceCriteria: [{
        criterionId: "terminal-proof",
        description: "The terminal result survives a fresh Prisma client.",
        required: true,
        verification: {
          verifierId: "planloop.integration",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: {},
          expectedResult: { outcome: "PASS" },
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
    workspaceId: identity.workspaceId,
    actorUserId: identity.userId,
    toStatus: "ACTIVE",
    changeReason: "activate integration fixture",
    diffDigest: digest("activate integration fixture"),
    evidenceValidityImpact: "none",
    planInvalidationAssessment: "none",
  });
  const binding = await bindGoalRepository(prisma, identity.userId, {
    workspaceId: identity.workspaceId,
    sessionId,
    goalId,
    goalVersionId: version.id,
    expectedAuthorityRevision: 1,
    repositoryId,
    canonicalRemoteIdentity: `https://example.test/${repositoryId}`,
    branch: "main",
    inheritedHead: expectedHead,
    inheritedStatusDigest: "e".repeat(64),
  });

  const payload: EngineeringIntent = {
    kind: "planloop.engineering-intent",
    version: 1,
    intentId,
    state: "INTENT_READY",
    originalHumanIntentReference: `postgres-terminal-${goalId}`,
    problem: "A terminal Writer result must survive database client restart.",
    desiredOutcome: "The exact terminal result is durably readable.",
    currentReality: "A disposable PostgreSQL fixture is active.",
    targetCapability: "PostgreSQL terminal result persistence.",
    engineeringDelta: "Persist one Writer terminal result.",
    requestedPaths: ["apps/cloud/src/engineeringExecutionJobService.ts"],
    nonGoals: [],
    acceptance: [{
      criterionId: "terminal-proof",
      description: "An exact retry is idempotent and conflicting bytes reject.",
      required: true,
      verification: {
        verifierId: "planloop.integration",
        verifierVersion: "1",
        verifierPolicyVersion: "1",
        typedParameters: {},
        expectedResult: { outcome: "PASS" },
        freeFormCommand: false,
      },
    }],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: intentRevisionId, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  };
  await prisma.engineeringIntent.create({ data: {
    id: intentId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    currentRevision: 1,
    currentState: "INTENT_READY",
    goalId,
    createdByUserId: identity.userId,
  } });
  await prisma.engineeringIntentRevision.create({ data: {
    id: intentRevisionId,
    intentId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    revisionNumber: 1,
    payload: payload as unknown as Prisma.InputJsonValue,
    payloadDigest: engineeringIntentDigest(payload),
    reason: "HUMAN_REQUIREMENT_CHANGED",
    recordedByUserId: identity.userId,
  } });

  const nowMs = Date.now();
  const observationAt = new Date(nowMs - 1_500);
  const custody = new PrismaWriterLeaseCustodyStore(prisma);
  const scope = { organizationId: identity.organizationId, workspaceId: identity.workspaceId, repositoryBindingId: binding.bindingId, actorUserId: identity.userId };
  const issued = await custody.withScopeLock(scope, lockedStore => issueWriterLeaseWithinLockedTransaction(lockedStore, {
    ...scope,
    actorUserId: identity.userId,
    deviceId,
    executionRunId,
    expectedHead,
    allowedRelativePaths: ["apps/cloud/src"],
    scopeApprovalId: randomUUID(),
    scopeDigest: "f".repeat(64),
    requestId: `admission-${jobId}`,
    requestDigest: "1".repeat(64),
    sessionId,
    now: nowMs - 1_800,
    leaseTtlMs: 120_000,
  }));

  await prisma.engineeringExecutionJob.create({ data: {
    id: jobId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    intentId,
    intentRevisionId,
    goalId,
    goalVersionId: version.id,
    repositoryBindingId: binding.bindingId,
    repositoryId,
    targetDeviceId: deviceId,
    executionRunId,
    status: "RUNNING",
    repositoryObservationId: `observation-${jobId}`,
    repositoryObservationDigest: "2".repeat(64),
    repositoryObservationHead: expectedHead,
    repositoryObservationBranch: "main",
    writerLeaseId: issued.lease.leaseId,
    createdAt: new Date(nowMs - 2_500),
    claimedAt: new Date(nowMs - 2_000),
    startedAt: observationAt,
  } });

  await recordWriterLeaseTerminal(custody, {
    ...scope,
    leaseId: issued.lease.leaseId,
    expectedEpoch: issued.lease.epoch,
    expectedFencingToken: issued.lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(issued.lease),
    terminalProofDigest,
    canonicalHead: expectedHead,
    changedPathsDigest,
    actorUserId: identity.userId,
    occurredAt: new Date(nowMs - 200).toISOString(),
    terminalAt: new Date(nowMs - 500).toISOString(),
    executionStatus: "completed",
    testSummary,
    buildSummary,
    candidateContentDigest,
    now: nowMs,
  });

  return {
    prisma,
    identity,
    jobId,
    intentId,
    executionRunId,
    deviceId,
    repositoryId,
    repositoryBindingId: binding.bindingId,
    writerLeaseId: issued.lease.leaseId,
    expectedHead,
    changedPaths,
    changedPathsDigest,
    terminalProofDigest,
    candidateContentDigest,
    testSummary,
    buildSummary,
    now: new Date(nowMs),
    custody,
  };
}

describe.skipIf(!databaseUrl)("PostgreSQL EngineeringExecutionJob terminal persistence", () => {
  afterAll(async () => { await Promise.all(clients.map(client => client.$disconnect())); });

  it("observes a stale RUNNING Job with conflicting historical admission and terminal evidence without mutation", async () => {
    const fixture = await createFixture();
    const { prisma, identity } = fixture;
    const binding = await prisma.goalRepoBinding.findUniqueOrThrow({ where: { id: fixture.repositoryBindingId } });
    const session = await prisma.controlSession.update({ where: { id: binding.sessionId }, data: { authorityRevision: { increment: 1 } } });
    const count = await prisma.auditEvent.count({ where: { organizationId: identity.organizationId } });
    const result = await getWorkspaceAdminStaleBindingDiagnostics(prisma, session.id, identity.organizationId, identity.workspaceId, identity.userId, session.authorityRevision, binding.id);
    if ("reason" in result) throw new Error("Expected a scoped stale Binding observation");
    expect(result.historicalRunRecovery).toMatchObject({ authority: "NOT_PROVEN", executionAuthority: false, processTermination: "NOT_PROVEN", originalMembership: { membershipId: identity.membershipId, sameAsObserver: true }, runs: [{ job: { id: fixture.jobId, executionRunId: fixture.executionRunId, status: "RUNNING" }, admission: { recordMatchesOriginalJob: false }, custody: { matchesJob: true, lease: { leaseId: fixture.writerLeaseId } }, evidence: { dispatchedRunEvidenceClear: false, terminalLedgerEventCount: 1 } }] });
    await expect(prisma.auditEvent.count({ where: { organizationId: identity.organizationId } })).resolves.toBe(count);
    await expect(prisma.engineeringExecutionJob.findUnique({ where: { id: fixture.jobId } })).resolves.toMatchObject({ status: "RUNNING", terminalAt: null, writerLeaseId: fixture.writerLeaseId });
    await expect(prisma.controlSession.findUnique({ where: { id: session.id } })).resolves.toMatchObject({ authorityRevision: session.authorityRevision, currentGoalRepoBindingId: binding.id });
  });

  it("commits an exact Writer terminal proof, reads it after a client restart, and rejects conflicting retry content", async () => {
    const fixture = await createFixture();
    // These append-only rows intentionally remain in this job's disposable
    // PostgreSQL database; the GitHub service container is destroyed per job.
    const result = {
      jobId: fixture.jobId,
      organizationId: fixture.identity.organizationId,
      workspaceId: fixture.identity.workspaceId,
      deviceId: fixture.deviceId,
      repositoryBindingId: fixture.repositoryBindingId,
      executionRunId: fixture.executionRunId,
      writerLeaseId: fixture.writerLeaseId,
      status: "COMPLETED" as const,
      finalHead: fixture.expectedHead,
      changedPaths: fixture.changedPaths,
      changedPathsDigest: fixture.changedPathsDigest,
      terminalProofDigest: fixture.terminalProofDigest,
      candidateContentDigest: fixture.candidateContentDigest,
      testSummary: fixture.testSummary,
      buildSummary: fixture.buildSummary,
      failureReason: null,
    };

    const first = await persistEngineeringExecutionTerminalResult({
      prisma: fixture.prisma,
      writerLeaseCustody: fixture.custody,
      result,
      now: fixture.now,
    });
    expect(first).toMatchObject({ id: fixture.jobId, status: "COMPLETED" });

    clients.splice(clients.indexOf(fixture.prisma), 1);
    await fixture.prisma.$disconnect();
    const restarted = createClient();
    const persisted = await restarted.engineeringExecutionJob.findUnique({ where: { id: fixture.jobId } });
    expect(persisted).toMatchObject({
      id: fixture.jobId,
      status: "COMPLETED",
      writerLeaseId: fixture.writerLeaseId,
      executionRunId: fixture.executionRunId,
      terminalResult: {
        terminalProofDigest: fixture.terminalProofDigest,
        candidateContentDigest: fixture.candidateContentDigest,
        evidenceReference: `writer-lease-release:${fixture.writerLeaseId}:${fixture.terminalProofDigest}`,
      },
    });

    const restartedCustody = new PrismaWriterLeaseCustodyStore(restarted);
    const ledgerEvents = await restartedCustody.listEvents({
      organizationId: fixture.identity.organizationId,
      workspaceId: fixture.identity.workspaceId,
      repositoryBindingId: fixture.repositoryBindingId,
    });
    expect(ledgerEvents.some(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED"
      && event.lease.leaseId === fixture.writerLeaseId
      && event.terminal?.terminalProofDigest === fixture.terminalProofDigest)).toBe(true);

    const retry = await persistEngineeringExecutionTerminalResult({
      prisma: restarted,
      writerLeaseCustody: restartedCustody,
      result,
      now: fixture.now,
    });
    expect(retry).toMatchObject({ id: fixture.jobId, status: "COMPLETED", terminalResult: persisted?.terminalResult });

    await expect(persistEngineeringExecutionTerminalResult({
      prisma: restarted,
      writerLeaseCustody: restartedCustody,
      result: { ...result, changedPaths: ["apps/cloud/src/changed-after-signing.ts"] },
      now: fixture.now,
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_PROOF_INVALID" });

    await expect(persistEngineeringExecutionTerminalResult({
      prisma: restarted,
      writerLeaseCustody: restartedCustody,
      result: { ...result, failureReason: "conflicting terminal retry content" },
      now: fixture.now,
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_RESULT_CONFLICT" });
  });
});
