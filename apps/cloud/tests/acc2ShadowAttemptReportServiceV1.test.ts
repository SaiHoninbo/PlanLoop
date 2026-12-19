import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  canonicalAcc2ShadowAttemptReportV1Bytes,
  type Acc2ShadowAttemptReportEnvelopeV1,
  type Acc2ShadowAttemptReportFactsV1,
} from "@planloop/shared-contracts";

const ids = {
  organizationId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000001",
  actorUserId: "30000000-0000-4000-8000-000000000001",
  membershipId: "40000000-0000-4000-8000-000000000001",
  sessionId: "50000000-0000-4000-8000-000000000001",
  deviceId: "60000000-0000-4000-8000-000000000001",
  goalId: "70000000-0000-4000-8000-000000000001",
  goalVersionId: "80000000-0000-4000-8000-000000000001",
  repositoryId: "90000000-0000-4000-8000-000000000001",
  repositoryBindingId: "a0000000-0000-4000-8000-000000000001",
  jobId: "b0000000-0000-4000-8000-000000000001",
  executionRunId: "c0000000-0000-4000-8000-000000000001",
};

const now = Date.parse("2026-12-12T04:00:00.000Z");
const keyPair = generateKeyPairSync("ed25519");
const publicKeyPem = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();

vi.mock("../src/goalBindingService.js", () => ({
  readAuthoritativeGoalRepoBindingInTransaction: vi.fn(async (_tx: unknown, sessionId: string) => ({
    authority: "CLOUD_AUTHORITATIVE",
    source: "cloud_control_plane",
    goal: { goalId: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", legacy: "codex-goal-1" },
    goalVersion: { goalVersionId: ids.goalVersionId, goalVersion: 2, contractDigest: "d".repeat(64), contractSchemaVersion: 2 },
    binding: {
      bindingId: sessionId === ids.sessionId ? ids.repositoryBindingId : "a0000000-0000-4000-8000-000000000099",
      sessionId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      repositoryId: ids.repositoryId,
      authorityRevision: sessionId === ids.sessionId ? 7 : 5,
      legacyActiveGoalRef: "codex-goal-1",
    },
  })),
}));

import { readAuthoritativeGoalRepoBindingInTransaction } from "../src/goalBindingService.js";
import { readAcc2ShadowAttemptReportsV1, recordAcc2ShadowAttemptReportV1 } from "../src/acc2ShadowAttemptReportServiceV1.js";

function makeEnvelope(overrides: Partial<Acc2ShadowAttemptReportFactsV1> = {}): Acc2ShadowAttemptReportEnvelopeV1 {
  const facts: Acc2ShadowAttemptReportFactsV1 = {
    requestId: randomUUID(),
    nonce: randomUUID().replaceAll("-", "") + "nonce",
    issuedAt: new Date(now - 10_000).toISOString(),
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    sessionId: ids.sessionId,
    deviceId: ids.deviceId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    goalVersionDigest: "d".repeat(64),
    repositoryId: ids.repositoryId,
    repositoryBindingId: ids.repositoryBindingId,
    authorityRevision: 7,
    jobId: ids.jobId,
    executionRunId: ids.executionRunId,
    baselineSemanticRevision: 10,
    attempt: {
      goalId: ids.goalId,
      repositoryId: ids.repositoryId,
      executionRunId: ids.executionRunId,
      authorityRevision: 7,
      laneId: "writer:goal",
      strategyId: `acc2-v1-${"a".repeat(64)}`,
      turn: 1,
      attemptOrdinal: 1,
      completionOrdinal: 2,
      startedAt: new Date(now - 20_000).toISOString(),
      completedAt: new Date(now - 10_000).toISOString(),
    },
    ...overrides,
  };
  const signature = sign(null, Buffer.from(canonicalAcc2ShadowAttemptReportV1Bytes(facts)), keyPair.privateKey).toString("base64url");
  return { contractVersion: 1, messageType: "semantic.progress.attempt.report", facts, deviceKeySignature: signature };
}

function fixture() {
  const state = {
    events: [] as any[],
    nonces: [] as any[],
    goal: { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", semanticRevision: 10, updateMany: vi.fn() },
  };
  const session = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", membershipId: ids.membershipId, deviceId: ids.deviceId, currentGoalRepoBindingId: ids.repositoryBindingId, authorityRevision: 7, repositoryId: ids.repositoryId, activeGoalRef: "codex-goal-1" };
  const sessions = new Map([[ids.sessionId, session]]);
  const jobs = new Map([[ids.jobId, { id: ids.jobId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, repositoryBindingId: ids.repositoryBindingId, repositoryId: ids.repositoryId, targetDeviceId: ids.deviceId, executionRunId: ids.executionRunId, status: "RUNNING" }]]);
  const tx: any = {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 1),
    controlSession: { findUnique: vi.fn(async ({ where }: any) => sessions.get(where.id) ?? null) },
    device: { findUnique: vi.fn(async () => ({ id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(now + 60_000), publicKeyPem })) },
    membership: { findUnique: vi.fn(async () => ({ id: ids.membershipId, userId: ids.actorUserId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_owner" })) },
    goal: { findUnique: vi.fn(async () => state.goal) },
    goalVersion: { findUnique: vi.fn(async () => ({ id: ids.goalVersionId, goalId: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", contractDigest: "d".repeat(64) })) },
    engineeringExecutionJob: { findUnique: vi.fn(async ({ where }: any) => jobs.get(where.id) ?? null) },
    authoritySnapshotNonce: {
      findUnique: vi.fn(async ({ where }: any) => state.nonces.find(row => row.deviceId === where.deviceId_nonce.deviceId && row.nonce === where.deviceId_nonce.nonce) ?? null),
      create: vi.fn(async ({ data }: any) => { state.nonces.push(data); return data; }),
    },
    auditEvent: {
      findMany: vi.fn(async ({ where, take }: any) => state.events.filter(row => row.organizationId === where.organizationId && row.action === where.action && row.resourceType === where.resourceType && row.resourceId === where.resourceId).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)).slice(0, take)),
      create: vi.fn(async ({ data }: any) => { state.events.push(data); return data; }),
    },
  };
  let lockTail = Promise.resolve();
  const lockCalls = vi.fn();
  const prisma: any = {
    $transaction: vi.fn(async (work: (tx: any) => Promise<unknown>) => {
      const releases: Array<() => void> = [];
      const transaction = { ...tx, $executeRaw: async (...args: unknown[]) => {
        lockCalls(...args);
        const previous = lockTail;
        let release!: () => void;
        lockTail = new Promise<void>(resolve => { release = resolve; });
        releases.push(release);
        await previous;
      } };
      try { return await work(transaction); }
      finally { for (const release of releases) release(); }
    }),
  };
  return { prisma, tx, lockCalls, state, sessions, jobs };
}

function input(envelope: Acc2ShadowAttemptReportEnvelopeV1, database: ReturnType<typeof fixture>) {
  return recordAcc2ShadowAttemptReportV1(database.prisma, {
    organizationId: ids.organizationId,
    actorUserId: ids.actorUserId,
    actorMembershipId: ids.membershipId,
    envelope,
    now,
  });
}

afterEach(() => { vi.mocked(readAuthoritativeGoalRepoBindingInTransaction).mockClear(); });

describe("ACC-2 Shadow AuditEvent attempt reports", () => {
  it("accepts a device-signed report as metadata only and leaves Goal.semanticRevision untouched", async () => {
    const database = fixture();
    const response = await input(makeEnvelope(), database);
    expect(response).toMatchObject({ state: "RECORDED", sequence: 1, source: "DEVICE_SIGNED_REPORT", attemptAttribution: "NOT_PROVEN", executionControl: "NONE", enforcement: "DISABLED" });
    expect(Object.values(response.gains).every(gain => gain.value === "NOT_PROVEN")).toBe(true);
    expect(database.state.events).toHaveLength(1);
    expect(database.state.nonces).toHaveLength(1);
    expect(database.state.goal.semanticRevision).toBe(10);
    expect(database.state.goal.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a bad device signature and a tenant mismatch", async () => {
    const database = fixture();
    const invalidSignature = makeEnvelope();
    const badSignature = `${invalidSignature.deviceKeySignature.slice(0, -1)}${invalidSignature.deviceKeySignature.endsWith("A") ? "B" : "A"}`;
    await expect(input({ ...invalidSignature, deviceKeySignature: badSignature }, database)).rejects.toMatchObject({ code: "ACC2_SHADOW_DEVICE_PROOF_INVALID" });
    const foreignFacts = { ...makeEnvelope().facts, organizationId: "ffffffff-ffff-4fff-8fff-ffffffffffff" };
    const foreignSignature = sign(null, Buffer.from(canonicalAcc2ShadowAttemptReportV1Bytes(foreignFacts)), keyPair.privateKey).toString("base64url");
    await expect(input({ contractVersion: 1, messageType: "semantic.progress.attempt.report", facts: foreignFacts, deviceKeySignature: foreignSignature }, database))
      .rejects.toMatchObject({ code: "ACC2_SHADOW_AUTHORITY_MISMATCH" });
    expect(database.state.events).toHaveLength(0);
  });

  it("makes request retries idempotent and rejects a consumed nonce on a different request", async () => {
    const database = fixture();
    const envelope = makeEnvelope();
    expect((await input(envelope, database)).state).toBe("RECORDED");
    expect((await input(envelope, database)).state).toBe("REPLAY");
    const reusedNonce = makeEnvelope({ nonce: envelope.facts.nonce });
    await expect(input(reusedNonce, database)).rejects.toMatchObject({ code: "ACC2_SHADOW_NONCE_REPLAY" });
    expect(database.state.events).toHaveLength(1);
  });

  it("serializes concurrent appends and allocates one Goal sequence", async () => {
    const database = fixture();
    const [first, second] = await Promise.all([input(makeEnvelope(), database), input(makeEnvelope(), database)]);
    expect([first.sequence, second.sequence].sort()).toEqual([1, 2]);
    expect(database.state.events.map(row => row.metadata.sequence).sort()).toEqual([1, 2]);
    expect(database.lockCalls).toHaveBeenCalledTimes(2);
    expect(database.state.goal.semanticRevision).toBe(10);
  });

  it("reads back only the current exact authority scope and keeps every gain NOT_PROVEN", async () => {
    const database = fixture();
    await input(makeEnvelope(), database);
    const result = await readAcc2ShadowAttemptReportsV1(database.prisma, {
      organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId,
      actorUserId: ids.actorUserId, actorMembershipId: ids.membershipId, goalId: ids.goalId, now,
    });
    expect(result).toMatchObject({ state: "PROJECTED", executionControl: "NONE", enforcement: "DISABLED", reports: [{ sequence: 1, attemptAttribution: "NOT_PROVEN" }] });
    expect(Object.values(result.reports[0].gains).every(gain => gain.value === "NOT_PROVEN")).toBe(true);
  });

  it("projects same-GoalVersion Repository history from prior Sessions only in Goal-shared context", async () => {
    const database = fixture();
    const currentReport = makeEnvelope();
    await input(currentReport, database);

    const previousSessionId = "50000000-0000-4000-8000-000000000099";
    const previousJobId = "b0000000-0000-4000-8000-000000000099";
    const previousRunId = "c0000000-0000-4000-8000-000000000099";
    const previousBindingId = "a0000000-0000-4000-8000-000000000099";
    database.sessions.set(previousSessionId, { ...database.sessions.get(ids.sessionId)!, id: previousSessionId, currentGoalRepoBindingId: previousBindingId, authorityRevision: 5 });
    database.jobs.set(previousJobId, {
      ...database.jobs.get(ids.jobId)!,
      id: previousJobId,
      repositoryBindingId: previousBindingId,
      executionRunId: previousRunId,
    });
    const previousAttempt = {
      ...currentReport.facts.attempt,
      executionRunId: previousRunId,
      authorityRevision: 5,
      laneId: "writer:goal",
      strategyId: `acc2-v1-${"b".repeat(64)}`,
    };
    const previousReport = makeEnvelope({
      sessionId: previousSessionId,
      repositoryBindingId: previousBindingId,
      authorityRevision: 5,
      jobId: previousJobId,
      executionRunId: previousRunId,
      attempt: previousAttempt,
    });
    await input(previousReport, database);

    const currentScope = {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      sessionId: ids.sessionId,
      actorUserId: ids.actorUserId,
      actorMembershipId: ids.membershipId,
      goalId: ids.goalId,
      now,
    };
    const exactSession = await readAcc2ShadowAttemptReportsV1(database.prisma, currentScope);
    expect(exactSession.reports.map(report => report.scope.jobId)).toEqual([ids.jobId]);

    const goalShared = await readAcc2ShadowAttemptReportsV1(database.prisma, { ...currentScope, scopeMode: "GOAL_SHARED" });
    expect(goalShared.scope.sessionId).toBe(ids.sessionId);
    expect(goalShared.reports.map(report => report.scope.jobId)).toEqual([ids.jobId, previousJobId]);
    expect(goalShared.reports[1]?.scope.sessionId).toBe(previousSessionId);
    expect(goalShared.reports[1]?.scope.membershipId).toBeNull();
    expect(goalShared.reports.every(report => report.attemptAttribution === "NOT_PROVEN"
      && Object.values(report.gains).every(gain => gain.value === "NOT_PROVEN"))).toBe(true);
  });

  it("returns bounded newest-first pages with exclusive beforeSequence cursors in ascending sequence order", async () => {
    const database = fixture();
    for (let index = 0; index < 5; index += 1) await input(makeEnvelope(), database);
    const readInput = {
      organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId,
      actorUserId: ids.actorUserId, actorMembershipId: ids.membershipId, goalId: ids.goalId, now,
    };

    const newest = await readAcc2ShadowAttemptReportsV1(database.prisma, { ...readInput, limit: 2 });
    expect(newest.reports.map(report => report.sequence)).toEqual([4, 5]);
    expect(newest).toMatchObject({ nextBeforeSequence: 4, hasMore: true, truncated: true });

    const previous = await readAcc2ShadowAttemptReportsV1(database.prisma, { ...readInput, limit: 2, beforeSequence: newest.nextBeforeSequence! });
    expect(previous.reports.map(report => report.sequence)).toEqual([2, 3]);
    expect(previous).toMatchObject({ nextBeforeSequence: 2, hasMore: true, truncated: true });

    const oldest = await readAcc2ShadowAttemptReportsV1(database.prisma, { ...readInput, limit: 2, beforeSequence: previous.nextBeforeSequence! });
    expect(oldest.reports.map(report => report.sequence)).toEqual([1]);
    expect(oldest).toMatchObject({ nextBeforeSequence: null, hasMore: false, truncated: false });
  });

  it("rejects out-of-range limits and invalid cursors", async () => {
    const database = fixture();
    const readInput = {
      organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId,
      actorUserId: ids.actorUserId, actorMembershipId: ids.membershipId, goalId: ids.goalId, now,
    };
    await expect(readAcc2ShadowAttemptReportsV1(database.prisma, { ...readInput, limit: 129 })).rejects.toMatchObject({ code: "ACC2_SHADOW_READBACK_LIMIT_INVALID" });
    await expect(readAcc2ShadowAttemptReportsV1(database.prisma, { ...readInput, beforeSequence: 0 })).rejects.toMatchObject({ code: "ACC2_SHADOW_READBACK_CURSOR_INVALID" });
    expect(database.prisma.$transaction).not.toHaveBeenCalled();
  });
});
