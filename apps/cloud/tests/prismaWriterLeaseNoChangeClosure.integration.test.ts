import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  canonicalWriterLeaseNoChangeObservationV1Bytes,
  computePayloadDigest,
  computeWriterLeaseDigest,
  writerLeaseNoChangeObservationV1EnvelopeDigest,
  writerLeaseNoChangeObservationStatusDigest,
  writerLeaseNoChangePathDigest,
  writerLeaseNoChangeTerminalWorkspaceObservationDigest,
  type WriterLease,
  type WriterLeaseNoChangeObservationV1Envelope,
  type WriterLeaseNoChangeObservationV1Facts,
} from "@planloop/shared-contracts";
import {
  bindGoalRepository,
  createGoalVersion,
  transitionGoalVersion,
} from "../src/goalBindingService.js";
import { recordGoalGitCustodyRevision } from "../src/goalGitCustodyService.js";
import { createGoalSuccessor, terminalizeBlockedGoal } from "../src/goalService.js";
import {
  closeNoChangeWriterLease,
  InMemoryWriterLeaseCustodyStore,
  PrismaWriterLeaseCustodyStore,
  readWriterLeaseCustody,
  recordWriterLeaseTerminal,
  type WriterLeaseLedgerStore,
} from "../src/writerLeaseRecoveryService.js";
import { publicKeyHashFromPem } from "../src/deviceService.js";
import {
  verifySignedRepositoryObservationV2,
  WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PROFILE,
} from "../src/repositoryObservationV2.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prismaA: PrismaClient | null = null;
let prismaB: PrismaClient | null = null;
let prismaProbe: PrismaClient | null = null;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const EMPTY_CHANGED_PATHS_DIGEST = computePayloadDigest({ changedPaths: [] });

async function appendAdmittedFixtureLease(store: WriterLeaseLedgerStore, input: {
  organizationId: string; workspaceId: string; sessionId: string; lease: WriterLease;
}): Promise<void> {
  const { lease } = input;
  await store.appendEvent({
    action: "WRITER_LEASE_ISSUED",
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: lease.repositoryBindingId,
    lease,
    occurredAt: lease.issuedAt,
    actorUserId: null,
    currentEpoch: lease.epoch,
    currentFencingToken: lease.fencingToken,
    recovery: null,
    terminal: null,
    admission: {
      requestId: `fixture-admission-${lease.leaseId}`,
      requestDigest: sha256(`fixture-admission:${lease.leaseId}`),
      scopeApprovalId: randomUUID(),
      scopeDigest: lease.scopeDigest,
      sessionId: input.sessionId,
    },
  });
}

function sourceStatus() {
  return {
    policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1" as const,
    gitStatusOutputDigest: sha256("git status --porcelain=v2 --branch"),
    indexState: "EMPTY" as const,
    worktreeState: "CLEAN" as const,
    changedPaths: [] as string[],
    changedPathsDigest: writerLeaseNoChangePathDigest("changedPaths", []),
    generatedMetadataPaths: [] as string[],
    generatedMetadataPathsDigest: writerLeaseNoChangePathDigest("generatedMetadataPaths", []),
    untrackedState: "NONE" as const,
    untrackedPaths: [] as string[],
    untrackedPathsDigest: writerLeaseNoChangePathDigest("untrackedPaths", []),
    ignoredPaths: [] as string[],
    ignoredPathsDigest: writerLeaseNoChangePathDigest("ignoredPaths", []),
    submoduleState: "CLEAN" as const,
    submoduleStatusDigest: sha256("git submodule status"),
  };
}

function envelopeFor(input: {
  facts: WriterLeaseNoChangeObservationV1Facts;
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
}): WriterLeaseNoChangeObservationV1Envelope {
  return {
    requestVersion: 1,
    purpose: "WRITER_LEASE_NO_CHANGE_OBSERVATION",
    facts: input.facts,
    signature: sign(null, Buffer.from(canonicalWriterLeaseNoChangeObservationV1Bytes(input.facts)), input.privateKey).toString("base64url"),
  };
}

async function waitForPostgresLockWait(prisma: PrismaClient): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const waiting = await prisma.$queryRaw<Array<{ pid: number; wait_event_type: string | null; query: string }>>`
      SELECT pid, wait_event_type, query
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND state = 'active'
    `;
    const row = waiting.find(item => /"Organization"|"Workspace"/u.test(item.query));
    if (row) return row.query;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("second independent PostgreSQL connection never reached the scope-row lock wait");
}

describe.skipIf(!databaseUrl)("PostgreSQL WriterLease no-change closure concurrency", () => {
  beforeAll(() => {
    prismaA = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    prismaB = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    prismaProbe = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await Promise.all([prismaA?.$disconnect(), prismaB?.$disconnect(), prismaProbe?.$disconnect()]);
    prismaA = null;
    prismaB = null;
    prismaProbe = null;
  });

  it("serializes independent clients, permits exact replay, rejects conflicts, and gates successors on the exact event", async () => {
    const dbA = prismaA!;
    const dbB = prismaB!;
    const storeA = new PrismaWriterLeaseCustodyStore(dbA);
    const storeB = new PrismaWriterLeaseCustodyStore(dbB);
    const fixture = await createPrismaFixture(dbA);
    const ids = {
      repositoryId: randomUUID(),
      deviceId: randomUUID(),
      sessionId: randomUUID(),
      goalId: randomUUID(),
      goalVersionId: "",
      repositoryBindingId: "",
      jobId: randomUUID(),
      executionRunId: randomUUID(),
      intentId: randomUUID(),
      intentRevisionId: randomUUID(),
    };
    const keyPair = generateKeyPairSync("ed25519");
    const publicKeyPem = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const baselineHead = "a5".repeat(20);
    const terminalWorkspaceObservation = {
      branchRef: "main",
      worktreeStatusDigest: sha256("clean-managed-worktree-status"),
      worktreeState: "CLEAN" as const,
      indexState: "EMPTY" as const,
      currentHead: baselineHead,
      workspaceIdentity: { pathDigest: sha256("managed-worktree-path"), device: "11", inode: "912" },
    };
    const terminalWorkspaceObservationDigest = writerLeaseNoChangeTerminalWorkspaceObservationDigest(terminalWorkspaceObservation);

    await dbA.device.create({ data: {
      id: ids.deviceId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      publicKeyPem,
      publicKeyHash: publicKeyHashFromPem(publicKeyPem),
      membershipId: fixture.membershipId,
      status: "ACTIVE",
      desktopLeaseExpiresAt: new Date(Date.now() + 60 * 60_000),
    } });
    await dbA.logicalRepository.create({ data: {
      id: ids.repositoryId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      logicalKey: `no-change-${ids.repositoryId}`,
      displayName: "No-change closure integration repository",
      normalizedRemoteIdentity: `https://example.test/${ids.repositoryId}`,
      defaultBranch: "main",
      status: "ACTIVE",
    } });
    await dbA.membershipRepositoryAssignment.create({ data: {
      id: randomUUID(),
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      membershipId: fixture.membershipId,
      repositoryId: ids.repositoryId,
    } });
    const worktreePathDigest = sha256("registered-worktree");
    await dbA.deviceRepositoryLocation.create({ data: {
      id: randomUUID(),
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      membershipId: fixture.membershipId,
      deviceId: ids.deviceId,
      repositoryId: ids.repositoryId,
      canonicalRepoPathHash: worktreePathDigest,
      locationRevision: 1,
      observedAt: new Date(Date.now() - 10_000),
    } });
    await dbA.controlSession.create({ data: {
      id: ids.sessionId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      deviceId: ids.deviceId,
      membershipId: fixture.membershipId,
      repositoryId: ids.repositoryId,
      authorityRevision: 1,
      status: "ACTIVE",
    } });
    await dbA.goal.create({ data: {
      id: ids.goalId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      codexGoalId: `provider-goal-${ids.goalId}`,
      createdByUserId: fixture.userId,
    } });
    const version = await createGoalVersion(dbA, {
      goalId: ids.goalId,
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      version: 1,
      contractSchemaVersion: 1,
      contractPayload: {
        objective: "close a completed run that changed no source files",
        acceptanceCriteria: [{
          criterionId: "no-change-closure",
          description: "record a signed, clean no-change closure",
          required: true,
          verification: {
            verifierId: "postgres-integration",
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
    ids.goalVersionId = version.id;
    await transitionGoalVersion(dbA, {
      goalVersionId: version.id,
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      toStatus: "ACTIVE",
      changeReason: "activate no-change closure fixture",
      diffDigest: sha256("activate-no-change-closure"),
      evidenceValidityImpact: "none",
      planInvalidationAssessment: "none",
    });
    const binding = await bindGoalRepository(dbA, fixture.userId, {
      workspaceId: fixture.workspaceId,
      sessionId: ids.sessionId,
      goalId: ids.goalId,
      goalVersionId: version.id,
      expectedAuthorityRevision: 1,
      repositoryId: ids.repositoryId,
      canonicalRemoteIdentity: `https://example.test/${ids.repositoryId}`,
      branch: "main",
      inheritedHead: baselineHead,
      inheritedStatusDigest: sha256("clean-baseline"),
    });
    ids.repositoryBindingId = binding.bindingId;

    const issuedMs = Date.now() - 60_000;
    const terminalMs = Date.now() - 30_000;
    const lease: WriterLease = {
      contractVersion: 1,
      messageType: "writer.lease",
      leaseId: `no-change-writer-${randomUUID()}`,
      ownerId: ids.deviceId,
      repositoryBindingId: ids.repositoryBindingId,
      executionRunId: ids.executionRunId,
      scopeDigest: sha256("no-change-scope"),
      expectedHead: baselineHead,
      allowedRelativePaths: ["src"],
      issuedAt: new Date(issuedMs).toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      renewBy: new Date(Date.now() + 4 * 60_000).toISOString(),
      epoch: 1,
      fencingToken: 1,
    };
    const terminalAt = new Date(terminalMs).toISOString();
    const terminalProofDigest = sha256("initial-no-change-terminal");
    const changedPathsDigest = EMPTY_CHANGED_PATHS_DIGEST;

    await dbA.engineeringIntent.create({ data: {
      id: ids.intentId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      currentRevision: 1,
      currentState: "INTENT_READY",
      frozenScopeDigest: sha256("no-change-frozen-scope"),
      goalId: ids.goalId,
      createdByUserId: fixture.userId,
    } });
    await dbA.engineeringIntentRevision.create({ data: {
      id: ids.intentRevisionId,
      intentId: ids.intentId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      revisionNumber: 1,
      payload: { intent: "no-change closure integration" },
      payloadDigest: sha256("no-change-intent-revision"),
      reason: "integration fixture",
      recordedByUserId: fixture.userId,
    } });
    const makeTerminalResult = (jobId: string, executionRunId: string, proofDigest: string, time: string) => ({
      jobId,
      executionRunId,
      deviceId: ids.deviceId,
      repositoryId: ids.repositoryId,
      repositoryBindingId: ids.repositoryBindingId,
      status: "COMPLETED",
      finalHead: baselineHead,
      changedPaths: [],
      changedPathsDigest,
      testSummary: null,
      buildSummary: null,
      failureReason: null,
      terminalProofDigest: proofDigest,
      workspaceObservation: terminalWorkspaceObservation,
      evidenceReference: `writer-lease-release:${lease.leaseId}:${proofDigest}`,
      terminalAt: time,
    });
    await dbA.engineeringExecutionJob.create({ data: {
      id: ids.jobId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      intentId: ids.intentId,
      intentRevisionId: ids.intentRevisionId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      repositoryBindingId: ids.repositoryBindingId,
      repositoryId: ids.repositoryId,
      targetDeviceId: ids.deviceId,
      executionRunId: ids.executionRunId,
      repositoryObservationId: `observation-${ids.jobId}`,
      repositoryObservationDigest: sha256("initial-no-change-observation"),
      repositoryObservationHead: baselineHead,
      repositoryObservationBranch: "main",
      status: "COMPLETED",
      writerLeaseId: lease.leaseId,
      claimedAt: new Date(issuedMs),
      startedAt: new Date(issuedMs + 500),
      terminalAt: new Date(terminalAt),
      terminalResult: makeTerminalResult(ids.jobId, ids.executionRunId, terminalProofDigest, terminalAt),
    } });

    const scope = { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, repositoryBindingId: ids.repositoryBindingId };
    await appendAdmittedFixtureLease(storeA, {
      organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, sessionId: ids.sessionId, lease,
    });
    await recordWriterLeaseTerminal(storeA, {
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      repositoryBindingId: ids.repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      terminalProofDigest,
      canonicalHead: baselineHead,
      changedPathsDigest,
      terminalAt,
      occurredAt: terminalAt,
      executionStatus: "completed",
      now: Date.now(),
    });

    const source = sourceStatus();
    const deviceRecord = { id: ids.deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, status: "ACTIVE", publicKeyPem, publicKeyHash: publicKeyHashFromPem(publicKeyPem), membershipId: fixture.membershipId };
    const sessionBinding = { id: ids.sessionId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, deviceId: ids.deviceId };
    const signObservation = (facts: WriterLeaseNoChangeObservationV1Facts) => envelopeFor({ facts, privateKey: keyPair.privateKey });
    const factsFor = (args: { requestId: string; nonce: string; issuedAt: string; activeLease?: WriterLease; jobId?: string; executionRunId?: string; intentId?: string; terminalProof?: string }) => {
      const activeLease = args.activeLease ?? lease;
      return {
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        sessionId: ids.sessionId,
        deviceId: ids.deviceId,
        intentId: args.intentId ?? ids.intentId,
        repositoryId: ids.repositoryId,
        goalId: ids.goalId,
        goalVersionId: ids.goalVersionId,
        repositoryBindingId: ids.repositoryBindingId,
        branch: "main",
        head: baselineHead,
        statusDigest: writerLeaseNoChangeObservationStatusDigest(source),
        worktreeIdentity: { pathDigest: worktreePathDigest, device: "1", inode: "991", locationRevision: 1 },
        requestId: args.requestId,
        nonce: args.nonce,
        issuedAt: args.issuedAt,
        engineeringExecutionJobId: args.jobId ?? ids.jobId,
        executionRunId: args.executionRunId ?? activeLease.executionRunId,
        writerLeaseId: activeLease.leaseId,
        writerEpoch: activeLease.epoch,
        writerFencingToken: activeLease.fencingToken,
        writerLeaseDigest: computeWriterLeaseDigest(activeLease),
        expectedHead: activeLease.expectedHead,
        terminalProofDigest: args.terminalProof ?? terminalProofDigest,
        terminalStatus: "completed" as const,
        terminalChangedPathsDigest: changedPathsDigest,
        terminalWorkspaceObservationDigest,
        sourceStatus: source,
      } satisfies WriterLeaseNoChangeObservationV1Facts;
    };
    const verify = (envelope: WriterLeaseNoChangeObservationV1Envelope, now: number) => verifySignedRepositoryObservationV2({
      profile: WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PROFILE,
      envelope,
      session: sessionBinding,
      deviceStore: { getDevice: async () => deviceRecord } as any,
      consumeNonce: false,
      enforceFreshness: true,
      now,
    });
    const close = async (store: WriterLeaseLedgerStore, envelope: WriterLeaseNoChangeObservationV1Envelope, now: number) => {
      await verify(envelope, now);
      return closeNoChangeWriterLease(store, {
        observation: envelope,
        verifiedObservationDigest: writerLeaseNoChangeObservationV1EnvelopeDigest(envelope),
        verifiedDevicePublicKeyHash: deviceRecord.publicKeyHash,
        now,
      });
    };

    const holdTerminalBinding = (
      base: PrismaWriterLeaseCustodyStore,
      entered: () => void,
      release: Promise<void>,
    ): WriterLeaseLedgerStore => {
      const wrap = (locked: WriterLeaseLedgerStore): WriterLeaseLedgerStore => ({
        listEvents: requestedScope => locked.listEvents(requestedScope),
        appendEvent: event => locked.appendEvent(event),
        readNoChangeTerminalBinding: async input => {
          const binding = await locked.readNoChangeTerminalBinding!(input);
          entered();
          await release;
          return binding;
        },
        consumeNoChangeObservationNonce: input => locked.consumeNoChangeObservationNonce!(input),
      });
      return {
        listEvents: requestedScope => base.listEvents(requestedScope),
        appendEvent: event => base.appendEvent(event),
        withScopeLock: (scope, work) => base.withScopeLock!(scope, locked => work(wrap(locked))),
      };
    };

    const [pidA, pidB] = await Promise.all([
      dbA.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
      dbB.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
    ]);
    expect(pidA[0]?.pid).not.toBe(pidB[0]?.pid);

    const raceNow = Date.now();
    const wrongPathFacts = factsFor({ requestId: "no-change-wrong-worktree", nonce: "nonce_wrong_worktree_123456", issuedAt: new Date(raceNow - 1000).toISOString() });
    const wrongPathEnvelope = signObservation({
      ...wrongPathFacts,
      worktreeIdentity: { ...wrongPathFacts.worktreeIdentity, pathDigest: sha256("different-worktree") },
    });
    await expect(close(storeB, wrongPathEnvelope, raceNow)).rejects.toMatchObject({ code: "WRITER_LEASE_NO_CHANGE_JOB_MISMATCH" });
    const wrongLocationFacts = factsFor({ requestId: "no-change-wrong-location-revision", nonce: "nonce_wrong_location_revision_123456", issuedAt: new Date(raceNow - 1000).toISOString() });
    const wrongLocationEnvelope = signObservation({
      ...wrongLocationFacts,
      worktreeIdentity: { ...wrongLocationFacts.worktreeIdentity, locationRevision: 2 },
    });
    await expect(close(storeB, wrongLocationEnvelope, raceNow)).rejects.toMatchObject({ code: "WRITER_LEASE_NO_CHANGE_JOB_MISMATCH" });
    const envelopeA = signObservation(factsFor({ requestId: "no-change-race-a", nonce: "nonce_race_a_123456", issuedAt: new Date(raceNow - 1000).toISOString() }));
    const envelopeB = signObservation(factsFor({ requestId: "no-change-race-b", nonce: "nonce_race_b_123456", issuedAt: new Date(raceNow - 1000).toISOString() }));

    const failingClient = dbA.$extends({
      query: {
        $allModels: {
          async $allOperations({ model, operation, args, query }) {
            const createArgs = args as { data?: { action?: string } };
            if (model === "AuditEvent" && operation === "create"
              && createArgs.data?.action === "WRITER_LEASE_NO_CHANGE_CLOSED") {
              throw new Error("injected closure audit append failure");
            }
            return query(args);
          },
        },
      },
    });
    const failingStore = new PrismaWriterLeaseCustodyStore(failingClient as unknown as PrismaClient);
    await expect(close(failingStore, envelopeA, raceNow)).rejects.toThrow("injected closure audit append failure");
    expect(await dbA.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: envelopeA.facts.nonce } })).toBe(0);
    expect(await dbA.auditEvent.count({ where: {
      organizationId: fixture.organizationId,
      resourceType: "WRITER_LEASE",
      resourceId: ids.repositoryBindingId,
      action: "WRITER_LEASE_NO_CHANGE_CLOSED",
    } })).toBe(0);
    expect((await readWriterLeaseCustody(storeA, scope, raceNow)).resolutionStatus).toBe("ACTIVE");

    let releaseFirst!: () => void;
    let markFirstEntered!: () => void;
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
    const firstEntered = new Promise<void>(resolve => { markFirstEntered = resolve; });
    const heldStore = holdTerminalBinding(storeA, () => markFirstEntered(), firstGate);
    const first = close(heldStore, envelopeA, raceNow);
    await firstEntered;
    const second = close(storeB, envelopeB, raceNow);
    await waitForPostgresLockWait(prismaProbe!);
    releaseFirst();
    const raceResults = await Promise.allSettled([first, second]);
    const winner = raceResults.findIndex(result => result.status === "fulfilled");
    expect(raceResults.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(raceResults.filter(result => result.status === "rejected")).toHaveLength(1);
    const winnerEnvelope = winner === 0 ? envelopeA : envelopeB;
    const winnerReadback = raceResults[winner]!.status === "fulfilled" ? raceResults[winner]!.value : null;
    expect(winnerReadback).toMatchObject({
      resolutionStatus: "FENCED",
      reason: "NO_CHANGE_CLOSED",
      currentEpoch: lease.epoch + 1,
      currentFencingToken: lease.fencingToken + 1,
      nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE",
    });

    const exactRetry = await close(storeB, winnerEnvelope, raceNow + 2000);
    expect(exactRetry.noChangeClosure?.eventId).toBe(winnerReadback?.noChangeClosure?.eventId);
    const changedFacts = { ...winnerEnvelope.facts, worktreeIdentity: { ...winnerEnvelope.facts.worktreeIdentity, inode: "992" } };
    const changedRetry = signObservation(changedFacts);
    await expect(close(storeB, changedRetry, raceNow + 3000)).rejects.toMatchObject({ code: "WRITER_LEASE_NO_CHANGE_REQUEST_CONFLICT" });

    const closure = winnerReadback!.noChangeClosure!;
    await terminalizeBlockedGoal(dbA, fixture.userId, ids.goalId, {
      workspaceId: fixture.workspaceId,
      sessionId: ids.sessionId,
      deviceId: ids.deviceId,
      membershipId: fixture.membershipId,
      repositoryId: ids.repositoryId,
      expectedAuthorityRevision: binding.authorityRevision,
      expectedHead: baselineHead,
      providerGoalId: `provider-goal-${ids.goalId}`,
      providerThreadId: `provider-thread-${ids.goalId}`,
      providerState: "BLOCKED",
      reason: "no-change closure predecessor",
      idempotencyKey: `terminal-${ids.goalId}`,
    });
    const custody = await recordGoalGitCustodyRevision(dbA, {
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      idempotencyKey: `no-change-closure-${closure.eventId}`,
      writerLeaseAuditEventId: closure.eventId,
      evaluation: {
        mode: "NO_SOURCE_CHANGE",
        schemaVersion: 2,
        repositoryBindingId: ids.repositoryBindingId,
        goalId: ids.goalId,
        goalVersionId: ids.goalVersionId,
        explicitTerminalProof: true,
        closureEventId: closure.eventId,
        closureDigest: closure.closureDigest,
        terminalAuditEventId: closure.terminalAuditEventId,
        terminalEventDigest: closure.terminalEventDigest,
        terminalProofDigest: closure.terminalProofDigest,
        observationDigest: closure.observationDigest,
        requestId: closure.requestId,
        requestDigest: closure.requestDigest,
        writerLeaseId: lease.leaseId,
        writerEpoch: lease.epoch,
        writerFencingToken: lease.fencingToken,
        writerLeaseDigest: computeWriterLeaseDigest(lease),
        jobId: ids.jobId,
        executionRunId: ids.executionRunId,
        repositoryId: ids.repositoryId,
        baselineHead,
      },
    });
    const successorInput = {
      workspaceId: fixture.workspaceId,
      predecessorProviderGoalId: `provider-goal-${ids.goalId}`,
      predecessorProviderThreadId: `provider-thread-${ids.goalId}`,
      successorProviderGoalId: `successor-goal-${ids.goalId}`,
      successorProviderThreadId: `successor-thread-${ids.goalId}`,
      successorProviderState: "ACTIVE",
      goalGitCustodyId: custody.custodyId,
      goalGitCustodyRevision: custody.revision,
      goalGitCustodyIdentityDigest: custody.identityDigest,
      reason: "advance after exact no-change closure",
      idempotencyKey: `successor-${ids.goalId}`,
    };
    const nextIssueMs = Date.now();
    const nextTerminalMs = nextIssueMs + 1000;
    const nextExpiresMs = nextIssueMs + 30_000;
    const nextRunId = randomUUID();
    const nextJobId = randomUUID();
    const nextIntentId = randomUUID();
    const nextIntentRevisionId = randomUUID();
    const nextTerminalProofDigest = sha256("nonce-replay-terminal");
    const nextLease: WriterLease = {
      ...lease,
      leaseId: `no-change-writer-${randomUUID()}`,
      executionRunId: nextRunId,
      issuedAt: new Date(nextIssueMs).toISOString(),
      expiresAt: new Date(nextExpiresMs).toISOString(),
      renewBy: new Date(nextIssueMs + 20_000).toISOString(),
      epoch: lease.epoch + 2,
      fencingToken: lease.fencingToken + 2,
    };
    const nextTerminalAt = new Date(nextTerminalMs).toISOString();
    await dbA.engineeringIntent.create({ data: {
      id: nextIntentId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      currentRevision: 1,
      currentState: "INTENT_READY",
      frozenScopeDigest: sha256("next-no-change-frozen-scope"),
      goalId: ids.goalId,
      createdByUserId: fixture.userId,
    } });
    await dbA.engineeringIntentRevision.create({ data: {
      id: nextIntentRevisionId,
      intentId: nextIntentId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      revisionNumber: 1,
      payload: { intent: "second no-change closure" },
      payloadDigest: sha256("second-no-change-intent-revision"),
      reason: "integration fixture",
      recordedByUserId: fixture.userId,
    } });
    await dbA.engineeringExecutionJob.create({ data: {
      id: nextJobId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      intentId: nextIntentId,
      intentRevisionId: nextIntentRevisionId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      repositoryBindingId: ids.repositoryBindingId,
      repositoryId: ids.repositoryId,
      targetDeviceId: ids.deviceId,
      executionRunId: nextRunId,
      repositoryObservationId: `observation-${nextJobId}`,
      repositoryObservationDigest: sha256("next-no-change-observation"),
      repositoryObservationHead: baselineHead,
      repositoryObservationBranch: "main",
      status: "COMPLETED",
      writerLeaseId: nextLease.leaseId,
      claimedAt: new Date(nextIssueMs),
      startedAt: new Date(nextIssueMs + 500),
      terminalAt: new Date(nextTerminalAt),
      terminalResult: {
        jobId: nextJobId,
        executionRunId: nextRunId,
        deviceId: ids.deviceId,
        repositoryId: ids.repositoryId,
        repositoryBindingId: ids.repositoryBindingId,
        status: "COMPLETED",
        finalHead: baselineHead,
        changedPaths: [],
        changedPathsDigest,
        testSummary: null,
        buildSummary: null,
        failureReason: null,
        terminalProofDigest: nextTerminalProofDigest,
        workspaceObservation: terminalWorkspaceObservation,
        evidenceReference: `writer-lease-release:${nextLease.leaseId}:${nextTerminalProofDigest}`,
        terminalAt: nextTerminalAt,
      },
    } });
    await appendAdmittedFixtureLease(storeA, {
      organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, sessionId: ids.sessionId, lease: nextLease,
    });
    await recordWriterLeaseTerminal(storeA, {
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      repositoryBindingId: ids.repositoryBindingId,
      leaseId: nextLease.leaseId,
      expectedEpoch: nextLease.epoch,
      expectedFencingToken: nextLease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(nextLease),
      terminalProofDigest: nextTerminalProofDigest,
      canonicalHead: baselineHead,
      changedPathsDigest,
      terminalAt: nextTerminalAt,
      occurredAt: nextTerminalAt,
      executionStatus: "completed",
      now: nextTerminalMs,
    });
    const nextFacts = factsFor({
      requestId: "no-change-close-next",
      nonce: "nonce_next_close_123456",
      issuedAt: new Date(nextIssueMs + 2000).toISOString(),
      activeLease: nextLease,
      jobId: nextJobId,
      executionRunId: nextRunId,
      intentId: nextIntentId,
      terminalProof: nextTerminalProofDigest,
    });
    const mismatchedFacts = { ...nextFacts, intentId: randomUUID(), requestId: "no-change-job-mismatch" };
    const mismatchedEnvelope = signObservation(mismatchedFacts);
    await expect(close(storeB, mismatchedEnvelope, nextIssueMs + 2500))
      .rejects.toMatchObject({ code: "WRITER_LEASE_NO_CHANGE_JOB_MISMATCH" });

    const nextEnvelope = signObservation(nextFacts);
    const nextClosureAt = nextIssueMs + 3000;
    let releaseNextClosure!: () => void;
    let markNextClosureEntered!: () => void;
    const nextClosureGate = new Promise<void>(resolve => { releaseNextClosure = resolve; });
    const nextClosureEntered = new Promise<void>(resolve => { markNextClosureEntered = resolve; });
    const heldNextStore = holdTerminalBinding(storeA, () => markNextClosureEntered(), nextClosureGate);
    const nextClosurePromise = close(heldNextStore, nextEnvelope, nextClosureAt);
    await nextClosureEntered;
    const staleSuccessorPromise = createGoalSuccessor(dbB, fixture.userId, ids.goalId, successorInput);
    let lockWaitQuery: string | null = null;
    let lockWaitError: unknown;
    try {
      lockWaitQuery = await waitForPostgresLockWait(prismaProbe!);
    } catch (error) {
      lockWaitError = error;
    } finally {
      releaseNextClosure();
    }
    const [nextClosureResult, staleSuccessorResult] = await Promise.allSettled([nextClosurePromise, staleSuccessorPromise]);
    if (lockWaitError) throw lockWaitError;
    expect(lockWaitQuery).toMatch(/"Organization"|"Workspace"/u);
    expect(nextClosureResult.status).toBe("fulfilled");
    expect(staleSuccessorResult).toMatchObject({ status: "rejected", reason: { code: "WRITER_LEASE_NO_CHANGE_CLOSURE_STALE" } });
    expect(await dbA.goalSuccession.count({ where: { predecessorGoalId: ids.goalId } })).toBe(0);

    const nextClosureReadback = nextClosureResult.status === "fulfilled" ? nextClosureResult.value : null;
    const nextClosure = nextClosureReadback!.noChangeClosure!;
    const exactRetryNext = await close(storeB, nextEnvelope, nextClosureAt + 1000);
    expect(exactRetryNext.noChangeClosure?.eventId).toBe(nextClosure.eventId);
    const nextCustody = await recordGoalGitCustodyRevision(dbA, {
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      idempotencyKey: `no-change-closure-${nextClosure.eventId}`,
      writerLeaseAuditEventId: nextClosure.eventId,
      evaluation: {
        mode: "NO_SOURCE_CHANGE",
        schemaVersion: 2,
        repositoryBindingId: ids.repositoryBindingId,
        goalId: ids.goalId,
        goalVersionId: ids.goalVersionId,
        explicitTerminalProof: true,
        closureEventId: nextClosure.eventId,
        closureDigest: nextClosure.closureDigest,
        terminalAuditEventId: nextClosure.terminalAuditEventId,
        terminalEventDigest: nextClosure.terminalEventDigest,
        terminalProofDigest: nextClosure.terminalProofDigest,
        observationDigest: nextClosure.observationDigest,
        requestId: nextClosure.requestId,
        requestDigest: nextClosure.requestDigest,
        writerLeaseId: nextLease.leaseId,
        writerEpoch: nextLease.epoch,
        writerFencingToken: nextLease.fencingToken,
        writerLeaseDigest: computeWriterLeaseDigest(nextLease),
        jobId: nextJobId,
        executionRunId: nextRunId,
        repositoryId: ids.repositoryId,
        baselineHead,
      },
    });
    const currentSuccessorInput = {
      ...successorInput,
      goalGitCustodyId: nextCustody.custodyId,
      goalGitCustodyRevision: nextCustody.revision,
      goalGitCustodyIdentityDigest: nextCustody.identityDigest,
    };
    await createGoalSuccessor(dbB, fixture.userId, ids.goalId, currentSuccessorInput);
    await createGoalSuccessor(dbA, fixture.userId, ids.goalId, currentSuccessorInput);
    expect(await dbA.goalSuccession.count({ where: { predecessorGoalId: ids.goalId } })).toBe(1);

    await expect(storeB.withScopeLock!(scope, locked => locked.consumeNoChangeObservationNonce!({
      deviceId: ids.deviceId,
      sessionId: ids.sessionId,
      requestId: "nonce-replay-after-closure",
      nonce: nextEnvelope.facts.nonce,
      purpose: nextEnvelope.purpose,
      issuedAt: Date.parse(nextEnvelope.facts.issuedAt),
      retentionExpiresAt: nextExpiresMs,
    }))).rejects.toMatchObject({ code: "REPOSITORY_OBSERVATION_PROOF_REPLAY" });

    const expiryIssueMs = Math.max(Date.now(), nextClosureAt + 2000);
    const expiryRunId = randomUUID();
    const expiryLease: WriterLease = {
      ...nextLease,
      leaseId: `no-change-writer-${randomUUID()}`,
      executionRunId: expiryRunId,
      issuedAt: new Date(expiryIssueMs).toISOString(),
      expiresAt: new Date(expiryIssueMs + 30_000).toISOString(),
      renewBy: new Date(expiryIssueMs + 20_000).toISOString(),
      epoch: nextLease.epoch + 2,
      fencingToken: nextLease.fencingToken + 2,
    };
    await appendAdmittedFixtureLease(storeA, {
      organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, sessionId: ids.sessionId, lease: expiryLease,
    });
    const expiryEnvelope = signObservation(factsFor({
      requestId: "no-change-expired-lease",
      nonce: "nonce_expired_lease_123456",
      issuedAt: new Date(expiryIssueMs + 5000).toISOString(),
      activeLease: expiryLease,
      jobId: randomUUID(),
      executionRunId: expiryRunId,
      intentId: randomUUID(),
      terminalProof: sha256("expired-terminal-proof"),
    }));
    const expiryAt = expiryIssueMs + 30_001;
    await expect(close(storeB, expiryEnvelope, expiryAt)).rejects.toMatchObject({ code: "WRITER_LEASE_EXPIRED" });

    const finalReadback = await readWriterLeaseCustody(storeA, scope, expiryAt);
    expect(finalReadback.resolutionStatus).toBe("EXPIRED");
    expect(await dbA.auditEvent.count({ where: {
      organizationId: fixture.organizationId,
      resourceType: "WRITER_LEASE",
      resourceId: ids.repositoryBindingId,
      action: "WRITER_LEASE_NO_CHANGE_CLOSED",
    } })).toBe(2);
    expect(await dbA.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: winnerEnvelope.facts.nonce } })).toBe(1);
    expect(await dbA.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: nextEnvelope.facts.nonce } })).toBe(1);
  });
});
