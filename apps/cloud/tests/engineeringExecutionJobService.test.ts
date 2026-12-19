import { describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION, engineeringIntentDigest, parseEngineeringIntent } from "@planloop/shared-contracts";
import { PrismaWriterLeaseCustodyStore, type WriterLeaseLedgerEvent, type WriterLeaseLedgerStore } from "../src/writerLeaseRecoveryService.js";
import {
  bindEngineeringExecutionJobToAdmission,
  assertEngineeringExecutionJobAdmissionEligible,
  claimPendingEngineeringExecutionJob,
  createEngineeringExecutionJobForLinkedIntent,
  persistEngineeringExecutionTerminalResult,
} from "../src/engineeringExecutionJobService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorMembershipId = "abababab-abab-4bab-8bab-abababababab";
const intentId = "intent-1";
const intentRevisionId = "intent-revision-1";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const repositoryId = "66666666-6666-4666-8666-666666666666";
const deviceId = "77777777-7777-4777-8777-777777777777";
const executionRunId = "88888888-8888-4888-8888-888888888888";
const writerLeaseId = "writer-lease-1";
const requestedPaths = ["src/Feature.swift", "tests/Feature.test.ts"];
const head = "a".repeat(40);
const observationDigest = "b".repeat(64);
const changedPathsDigest = "c".repeat(64);
const terminalProofDigest = "d".repeat(64);

describe("EngineeringExecutionJob persistence", () => {
  it("admits only a claimed Job pinned to the current READY Intent revision", async () => {
    const payload = parseEngineeringIntent({
      kind: "planloop.engineering-intent", version: 1, intentId, state: "INTENT_READY",
      originalHumanIntentReference: "request-1", problem: "A bounded job is ready.",
      desiredOutcome: "The exact revision is admitted.", currentReality: "A job is claimed.",
      targetCapability: "Bounded execution.", engineeringDelta: "Execute the approved change.",
      requestedPaths: ["src/Feature.swift"], nonGoals: [], acceptance: [{ criterionId: "criterion-1",
        description: "The requested change is verified.", required: true, verification: { verifierId: "verifier",
          verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
      assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
      revisionIdentity: { revisionId: "intent-revision-2", revisionNumber: 2, reason: "HUMAN_REQUIREMENT_CHANGED" },
    });
    const currentIntent = {
      id: intentId,
      organizationId,
      workspaceId,
      goalId,
      currentRevision: 2,
      currentState: "INTENT_READY",
    };
    const currentRevision = {
      id: "intent-revision-2",
      intentId,
      organizationId,
      workspaceId,
      revisionNumber: 2,
      payload,
      payloadDigest: engineeringIntentDigest(payload),
    };
    const job = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      organizationId,
      workspaceId,
      intentId,
      intentRevisionId: currentRevision.id,
      goalId,
      repositoryBindingId,
      targetDeviceId: deviceId,
      executionRunId: null,
      status: "CLAIMED",
    };
    const input = {
      organizationId,
      workspaceId,
      intentId,
      goalId,
      repositoryBindingId,
      deviceId,
      sessionId: "99999999-9999-4999-8999-999999999999",
      writerLeaseCustody: { listEvents: async () => [] },
      now: new Date("2026-09-30T00:00:00.000Z"),
      requestId: "observation-1",
      requestDigest: observationDigest,
    };
    const tx = {
      $queryRaw: async () => [],
      engineeringExecutionJob: { findUnique: async () => job },
      engineeringIntent: { findUnique: async () => currentIntent },
      engineeringIntentRevision: { findUnique: async () => currentRevision },
      controlSession: { findUnique: async () => ({ id: "99999999-9999-4999-8999-999999999999", status: "ACTIVE", organizationId, workspaceId, deviceId, currentGoalRepoBindingId: repositoryBindingId, projectRef: intentId }) },
    };

    await expect(assertEngineeringExecutionJobAdmissionEligible(tx, input)).resolves.toEqual({ requestedPaths: new Set(["src/Feature.swift"]) });
    await expect(assertEngineeringExecutionJobAdmissionEligible({
      ...tx,
      engineeringExecutionJob: { findUnique: async () => ({ ...job, intentRevisionId: intentRevisionId }) },
      engineeringIntentRevision: { findUnique: async () => ({ ...currentRevision, id: intentRevisionId, revisionNumber: 1 }) },
    }, input)).rejects.toMatchObject({ code: "EXECUTION_JOB_INTENT_REVISION_MISMATCH" });
    await expect(assertEngineeringExecutionJobAdmissionEligible({
      ...tx,
      engineeringExecutionJob: { findUnique: async () => null },
    }, input)).resolves.toBeUndefined();
    await expect(assertEngineeringExecutionJobAdmissionEligible({
      ...tx,
      engineeringExecutionJob: { findUnique: async () => null },
      controlSession: { findUnique: async () => ({ id: input.sessionId, status: "ACTIVE", organizationId, workspaceId, deviceId, currentGoalRepoBindingId: repositoryBindingId, projectRef: "different-root-intent" }) },
    }, input)).rejects.toMatchObject({ code: "EXECUTION_JOB_SUCCESSOR_LINEAGE_REJECTED" });
    await expect(assertEngineeringExecutionJobAdmissionEligible({
      ...tx,
      engineeringExecutionJob: { findUnique: async () => ({
        ...job,
        executionRunId,
        status: "RUNNING",
        repositoryObservationId: input.requestId,
        repositoryObservationDigest: input.requestDigest,
      }) },
      engineeringIntent: { findUnique: async () => { throw new Error("an exact admission retry must not rebind to a newer Intent revision"); } },
    }, input)).resolves.toBeUndefined();
    await expect(assertEngineeringExecutionJobAdmissionEligible({
      ...tx,
      engineeringExecutionJob: { findUnique: async () => ({
        ...job,
        executionRunId,
        status: "RUNNING",
        repositoryObservationId: "different-request",
        repositoryObservationDigest: "e".repeat(64),
      }) },
    }, input)).rejects.toMatchObject({ code: "EXECUTION_JOB_RUN_REBIND_REJECTED" });
  });

  it("requires explicit bounded requested paths before Workify creates an execution Job", async () => {
    await expect(createEngineeringExecutionJobForLinkedIntent({}, {
      organizationId,
      workspaceId,
      actorMembershipId,
      intentId,
      intentRevisionId,
      requestedPaths: [],
      goalId,
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_REQUESTED_PATHS_REQUIRED" });
  });

  it("creates one PENDING job only for an unambiguous active device binding", async () => {
    let created: Record<string, unknown> | undefined;
    const session = {
      id: "99999999-9999-4999-8999-999999999999",
      organizationId,
      workspaceId,
      membershipId: actorMembershipId,
      projectRef: intentId,
      status: "ACTIVE",
      deviceId,
      repositoryId,
      authorityRevision: 3,
      currentGoalRepoBindingId: repositoryBindingId,
    };
    const binding = {
      id: repositoryBindingId,
      organizationId,
      workspaceId,
      sessionId: session.id,
      goalId,
      goalVersionId,
      repositoryId,
      authorityRevision: 3,
    };
    const tx = {
      controlSession: { findMany: async () => [session] },
      device: {
        findUnique: async ({ where }: { where: { id: string } }) => where.id === deviceId
          ? { id: deviceId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE" }
          : null,
      },
      goalVersion: { findFirst: async () => ({ id: goalVersionId }) },
      goalRepoBinding: { findUnique: async () => binding },
      engineeringExecutionJob: {
        findUnique: async () => null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          created = data;
          return data;
        },
      },
    };

    const result = await createEngineeringExecutionJobForLinkedIntent(tx, {
      organizationId,
      workspaceId,
      actorMembershipId,
      intentId,
      intentRevisionId,
      requestedPaths,
      goalId,
    });

    expect(result).toMatchObject({
      organizationId,
      workspaceId,
      intentId,
      intentRevisionId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      repositoryId,
      targetDeviceId: deviceId,
      status: "PENDING",
    });
    expect(result).toHaveProperty("executionRunId", null);
    expect(created).toBe(result);
  });

  it("selects the authenticated membership Desktop when another membership also has an eligible session", async () => {
    const otherMembershipId = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
    const otherDeviceId = "dededede-dede-4ede-8ede-dededededede";
    const otherBindingId = "efefefef-efef-4fef-8fef-efefefefefef";
    const actorSession = {
      id: "99999999-9999-4999-8999-999999999999",
      organizationId,
      workspaceId,
      membershipId: actorMembershipId,
      projectRef: intentId,
      status: "ACTIVE",
      deviceId,
      repositoryId,
      authorityRevision: 3,
      currentGoalRepoBindingId: repositoryBindingId,
    };
    const otherSession = {
      ...actorSession,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      membershipId: otherMembershipId,
      deviceId: otherDeviceId,
      currentGoalRepoBindingId: otherBindingId,
    };
    const bindings = new Map([
      [repositoryBindingId, { id: repositoryBindingId, organizationId, workspaceId, sessionId: actorSession.id, goalId, goalVersionId, repositoryId, authorityRevision: 3 }],
      [otherBindingId, { id: otherBindingId, organizationId, workspaceId, sessionId: otherSession.id, goalId, goalVersionId, repositoryId, authorityRevision: 3 }],
    ]);
    const devices = new Map([
      [deviceId, { id: deviceId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE" }],
      [otherDeviceId, { id: otherDeviceId, organizationId, workspaceId, membershipId: otherMembershipId, status: "ACTIVE" }],
    ]);
    let queriedMembershipId: string | undefined;
    let created: Record<string, unknown> | undefined;
    const tx = {
      controlSession: {
        findMany: async ({ where }: { where: { membershipId: string } }) => {
          queriedMembershipId = where.membershipId;
          return [actorSession, otherSession].filter((session) => session.membershipId === where.membershipId);
        },
      },
      device: { findUnique: async ({ where }: { where: { id: string } }) => devices.get(where.id) ?? null },
      goalVersion: { findFirst: async () => ({ id: goalVersionId }) },
      goalRepoBinding: { findUnique: async ({ where }: { where: { id: string } }) => bindings.get(where.id) ?? null },
      engineeringExecutionJob: {
        findUnique: async () => null,
        create: async ({ data }: { data: Record<string, unknown> }) => { created = data; return data; },
      },
    };

    const result = await createEngineeringExecutionJobForLinkedIntent(tx, {
      organizationId,
      workspaceId,
      actorMembershipId,
      intentId,
      intentRevisionId,
      requestedPaths,
      goalId,
    });

    expect(queriedMembershipId).toBe(actorMembershipId);
    expect(result).toMatchObject({ targetDeviceId: deviceId });
    expect(created).toBe(result);
  });

  it("does not route to another membership's Desktop when the actor has no target", async () => {
    const otherMembershipId = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
    const otherSession = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      organizationId,
      workspaceId,
      membershipId: otherMembershipId,
      projectRef: intentId,
      status: "ACTIVE",
      deviceId,
      repositoryId,
      authorityRevision: 3,
      currentGoalRepoBindingId: repositoryBindingId,
    };
    let created = false;
    const tx = {
      controlSession: {
        findMany: async ({ where }: { where: { membershipId: string } }) => [otherSession].filter((session) => session.membershipId === where.membershipId),
      },
      device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId: otherMembershipId, status: "ACTIVE" }) },
      goalVersion: { findFirst: async () => ({ id: goalVersionId }) },
      goalRepoBinding: { findUnique: async () => ({ id: repositoryBindingId, organizationId, workspaceId, sessionId: otherSession.id, goalId, goalVersionId, repositoryId, authorityRevision: 3 }) },
      engineeringExecutionJob: {
        findUnique: async () => null,
        create: async () => { created = true; throw new Error("unexpected job creation"); },
      },
    };

    await expect(createEngineeringExecutionJobForLinkedIntent(tx, {
      organizationId,
      workspaceId,
      actorMembershipId,
      intentId,
      intentRevisionId,
      requestedPaths,
      goalId,
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TARGET_UNAVAILABLE" });
    expect(created).toBe(false);
  });

  it("requires exactly one eligible Desktop for the actor membership", async () => {
    const secondDeviceId = "dededede-dede-4ede-8ede-dededededede";
    const secondSessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const secondBindingId = "efefefef-efef-4fef-8fef-efefefefefef";
    const sessions = [
      {
        id: "99999999-9999-4999-8999-999999999999",
        organizationId,
        workspaceId,
        membershipId: actorMembershipId,
        projectRef: intentId,
        status: "ACTIVE",
        deviceId,
        repositoryId,
        authorityRevision: 3,
        currentGoalRepoBindingId: repositoryBindingId,
      },
      {
        id: secondSessionId,
        organizationId,
        workspaceId,
        membershipId: actorMembershipId,
        projectRef: intentId,
        status: "ACTIVE",
        deviceId: secondDeviceId,
        repositoryId,
        authorityRevision: 3,
        currentGoalRepoBindingId: secondBindingId,
      },
    ];
    const bindings = new Map([
      [repositoryBindingId, { id: repositoryBindingId, organizationId, workspaceId, sessionId: sessions[0]!.id, goalId, goalVersionId, repositoryId, authorityRevision: 3 }],
      [secondBindingId, { id: secondBindingId, organizationId, workspaceId, sessionId: secondSessionId, goalId, goalVersionId, repositoryId, authorityRevision: 3 }],
    ]);
    const devices = new Map([
      [deviceId, { id: deviceId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE" }],
      [secondDeviceId, { id: secondDeviceId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE" }],
    ]);
    let created = false;
    const tx = {
      controlSession: { findMany: async () => sessions },
      device: { findUnique: async ({ where }: { where: { id: string } }) => devices.get(where.id) ?? null },
      goalVersion: { findFirst: async () => ({ id: goalVersionId }) },
      goalRepoBinding: { findUnique: async ({ where }: { where: { id: string } }) => bindings.get(where.id) ?? null },
      engineeringExecutionJob: {
        findUnique: async () => null,
        create: async () => { created = true; throw new Error("unexpected job creation"); },
      },
    };

    await expect(createEngineeringExecutionJobForLinkedIntent(tx, {
      organizationId,
      workspaceId,
      actorMembershipId,
      intentId,
      intentRevisionId,
      requestedPaths,
      goalId,
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TARGET_AMBIGUOUS" });
    expect(created).toBe(false);
  });

  it("rejects an active session whose Device belongs to a different membership", async () => {
    const otherMembershipId = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
    const session = {
      id: "99999999-9999-4999-8999-999999999999",
      organizationId,
      workspaceId,
      membershipId: actorMembershipId,
      projectRef: intentId,
      status: "ACTIVE",
      deviceId,
      repositoryId,
      authorityRevision: 3,
      currentGoalRepoBindingId: repositoryBindingId,
    };
    let created = false;
    const tx = {
      controlSession: { findMany: async () => [session] },
      device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId: otherMembershipId, status: "ACTIVE" }) },
      goalVersion: { findFirst: async () => ({ id: goalVersionId }) },
      goalRepoBinding: { findUnique: async () => ({ id: repositoryBindingId, organizationId, workspaceId, sessionId: session.id, goalId, goalVersionId, repositoryId, authorityRevision: 3 }) },
      engineeringExecutionJob: {
        findUnique: async () => null,
        create: async () => { created = true; throw new Error("unexpected job creation"); },
      },
    };

    await expect(createEngineeringExecutionJobForLinkedIntent(tx, {
      organizationId,
      workspaceId,
      actorMembershipId,
      intentId,
      intentRevisionId,
      requestedPaths,
      goalId,
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TARGET_UNAVAILABLE" });
    expect(created).toBe(false);
  });

  it("returns the immutable intent revision requested paths on the exact Desktop claim", async () => {
    const payload = parseEngineeringIntent({
      kind: "planloop.engineering-intent",
      version: 1,
      intentId,
      state: "INTENT_READY",
      originalHumanIntentReference: "human-request-1",
      problem: "A bounded execution request is ready.",
      desiredOutcome: "Run this job on its bound repository.",
      currentReality: "The work is pending Cloud dispatch.",
      targetCapability: "A device-addressable local run.",
      engineeringDelta: "Modify the named files only.",
      requestedPaths: ["tests/Feature.test.ts", "src/Feature.ts"],
      nonGoals: [],
      acceptance: [{
        criterionId: "criterion-1",
        description: "The requested path set remains exact.",
        required: true,
        verification: {
          verifierId: "planloop.verifier",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: { mode: "bounded" },
          expectedResult: { outcome: "PASS" },
          freeFormCommand: false,
        },
      }],
      assumptions: [],
      unresolvedMaterialDecisions: [],
      engineeringQuestions: [],
      revisionIdentity: { revisionId: intentRevisionId, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    });
    const job: Record<string, unknown> = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      organizationId,
      workspaceId,
      intentId,
      intentRevisionId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      repositoryId,
      targetDeviceId: deviceId,
      executionRunId: null,
      status: "PENDING",
      createdAt: new Date("2026-09-30T00:00:00.000Z"),
      claimedAt: null,
      intentRevision: {
        id: intentRevisionId,
        intentId,
        payload,
        payloadDigest: engineeringIntentDigest(payload),
      },
    };
    let updated = false;
    const result = await claimPendingEngineeringExecutionJob({
      prisma: {
        $transaction: async (callback: (tx: any) => unknown) => callback({
          controlSession: { findUnique: async () => ({
            id: "99999999-9999-4999-8999-999999999999",
            organizationId,
            workspaceId,
            deviceId,
            repositoryId,
            authorityRevision: 3,
            projectRef: intentId,
            currentGoalRepoBindingId: repositoryBindingId,
            status: "ACTIVE",
          }) },
          goalRepoBinding: { findUnique: async () => ({
            id: repositoryBindingId,
            organizationId,
            workspaceId,
            sessionId: "99999999-9999-4999-8999-999999999999",
            goalId,
            goalVersionId,
            repositoryId,
            authorityRevision: 3,
          }) },
          $queryRaw: async () => [{ id: job.id }],
          engineeringExecutionJob: {
            findFirst: async () => job,
            updateMany: async () => { updated = true; job.status = "CLAIMED"; job.claimedAt = new Date("2026-09-30T00:00:01.000Z"); return { count: 1 }; },
          },
        }),
      } as unknown as PrismaClient,
      organizationId,
      workspaceId,
      sessionId: "99999999-9999-4999-8999-999999999999",
      deviceId,
    });

    expect(updated).toBe(true);
    expect(result).toMatchObject({
      id: job.id,
      intentRevisionId,
      status: "CLAIMED",
      requestedPaths: ["src/Feature.ts", "tests/Feature.test.ts"],
    });
  });

  it("does not claim a Job when the selected row was skipped by the row lock", async () => {
    const sessionId = "99999999-9999-4999-8999-999999999999";
    const selectedJobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let updateCalls = 0;
    const result = await claimPendingEngineeringExecutionJob({
      prisma: {
        $transaction: async (callback: (tx: any) => unknown) => callback({
          controlSession: { findUnique: async () => ({ id: sessionId, organizationId, workspaceId, deviceId,
            repositoryId, authorityRevision: 3, projectRef: intentId, currentGoalRepoBindingId: repositoryBindingId, status: "ACTIVE" }) },
          goalRepoBinding: { findUnique: async () => ({ id: repositoryBindingId, organizationId, workspaceId,
            sessionId, goalId, goalVersionId, repositoryId, authorityRevision: 3 }) },
          // Simulate a different row having been locked: the selected Job may
          // be owned by another transaction and must not be updated.
          $queryRaw: async () => [{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }],
          engineeringExecutionJob: {
            findFirst: async () => ({ id: selectedJobId, intentId, targetDeviceId: deviceId, status: "PENDING" }),
            updateMany: async () => { updateCalls += 1; return { count: 1 }; },
          },
        }),
      } as unknown as PrismaClient,
      organizationId, workspaceId, sessionId, deviceId,
    });
    expect(result).toBeNull();
    expect(updateCalls).toBe(0);
  });

  it("does not claim a job through a repository binding owned by another session", async () => {
    let jobLookupCount = 0;
    const sessionId = "99999999-9999-4999-8999-999999999999";
    const result = await claimPendingEngineeringExecutionJob({
      prisma: {
        $transaction: async (callback: (tx: any) => unknown) => callback({
          controlSession: { findUnique: async () => ({
            id: sessionId,
            organizationId,
            workspaceId,
            deviceId,
            projectRef: intentId,
            currentGoalRepoBindingId: repositoryBindingId,
            repositoryId,
            authorityRevision: 3,
            status: "ACTIVE",
          }) },
          goalRepoBinding: { findUnique: async () => ({
            id: repositoryBindingId,
            organizationId,
            workspaceId,
            sessionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            goalId,
            goalVersionId,
            repositoryId,
            authorityRevision: 3,
          }) },
          $queryRaw: async () => [],
          engineeringExecutionJob: {
            findFirst: async () => { jobLookupCount += 1; return null; },
          },
        }),
      } as unknown as PrismaClient,
      organizationId,
      workspaceId,
      sessionId,
      deviceId,
    });

    expect(result).toBeNull();
    expect(jobLookupCount).toBe(0);
  });

  it("does not report Workify success when there is no unique active device target", async () => {
    const tx = {
      controlSession: { findMany: async () => [] },
      device: { findUnique: async () => null },
      goalVersion: { findFirst: async () => ({ id: goalVersionId }) },
      goalRepoBinding: { findUnique: async () => null },
      engineeringExecutionJob: {
        findUnique: async () => null,
        create: async () => { throw new Error("unexpected job creation"); },
      },
    };
    await expect(createEngineeringExecutionJobForLinkedIntent(tx, {
      organizationId,
      workspaceId,
      actorMembershipId,
      intentId,
      intentRevisionId,
      requestedPaths,
      goalId,
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TARGET_UNAVAILABLE" });
  });

  it("binds the first Run and observation to a claimed job exactly once", async () => {
    let currentJob: Record<string, unknown> = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      organizationId,
      workspaceId,
      intentId,
      intentRevisionId,
      goalId,
      repositoryBindingId,
      targetDeviceId: deviceId,
      status: "CLAIMED",
      executionRunId: null,
    };
    let updated: Record<string, unknown> | undefined;
    const tx = {
      $queryRaw: async () => [],
      engineeringExecutionJob: {
        findUnique: async () => currentJob,
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          updated = data;
          currentJob = { ...currentJob, ...data };
          return { count: 1 };
        },
      },
    };
    const now = new Date("2026-09-30T00:00:00.000Z");
    const binding = {
      organizationId,
      workspaceId,
      intentId,
      goalId,
      repositoryBindingId,
      deviceId,
      requestId: "observation-1",
      requestDigest: observationDigest,
      head,
      branch: "main",
      executionRunId,
      writerLeaseId,
      now,
    };

    await expect(bindEngineeringExecutionJobToAdmission(tx, binding)).resolves.toBe(currentJob.id);
    expect(updated).toMatchObject({
      executionRunId,
      status: "RUNNING",
      repositoryObservationId: "observation-1",
      repositoryObservationDigest: observationDigest,
      repositoryObservationHead: head,
      repositoryObservationBranch: "main",
      writerLeaseId,
      startedAt: now,
    });

    await expect(bindEngineeringExecutionJobToAdmission(tx, { ...binding, executionRunId: "99999999-9999-4999-8999-999999999999" }))
      .rejects.toMatchObject({ code: "EXECUTION_JOB_RUN_REBIND_REJECTED" });
  });

  it("persists terminal status only when the exact active WriterLease terminal record carries that status", async () => {
    const startedAt = new Date("2026-09-30T00:00:00.000Z");
    const terminalAt = "2026-09-30T00:01:00.000Z";
    const testSummary = "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.";
    const buildSummary = "Observed 1 build command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.";
    const job: Record<string, any> = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      organizationId,
      workspaceId,
      targetDeviceId: deviceId,
      repositoryId,
      repositoryBindingId,
      executionRunId,
      writerLeaseId,
      status: "RUNNING",
      startedAt,
      terminalResult: null,
    };
    const lease = {
      contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
      messageType: "writer.lease" as const,
      leaseId: writerLeaseId,
      ownerId: deviceId,
      repositoryBindingId,
      executionRunId,
      scopeDigest: "e".repeat(64),
      expectedHead: head,
      allowedRelativePaths: requestedPaths,
      issuedAt: "2026-09-30T00:00:00.000Z",
      expiresAt: "2026-09-30T00:10:00.000Z",
      renewBy: "2026-09-30T00:05:00.000Z",
      epoch: 1,
      fencingToken: 1,
    };
    const issuedEvent: WriterLeaseLedgerEvent = {
      action: "WRITER_LEASE_ISSUED",
      organizationId,
      workspaceId,
      repositoryBindingId,
      lease,
      occurredAt: lease.issuedAt,
      actorUserId: null,
      currentEpoch: lease.epoch,
      currentFencingToken: lease.fencingToken,
      recovery: null,
      terminal: null,
    };
    const event: WriterLeaseLedgerEvent = {
      action: "WRITER_LEASE_TERMINAL_RECORDED",
      organizationId,
      workspaceId,
      repositoryBindingId,
      lease,
      occurredAt: terminalAt,
      actorUserId: null,
      currentEpoch: lease.epoch,
      currentFencingToken: lease.fencingToken,
      recovery: null,
      terminal: {
        terminalProofDigest,
        canonicalHead: head,
        changedPathsDigest,
        executionStatus: "completed",
        testSummary,
        buildSummary,
        terminalAt,
      },
    };
    let persisted: Record<string, unknown> | undefined;
    let persistedWhere: Record<string, unknown> | undefined;
    let updateCount = 0;
    let scopeLocked = false;
    const tx = {
      $queryRaw: async () => [],
      engineeringExecutionJob: {
        findUnique: async () => job,
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          persistedWhere = where;
          expect(scopeLocked).toBe(true);
          persisted = data;
          updateCount += 1;
          const terminalResult = data.terminalResult as Record<string, unknown>;
          const workspaceObservation = terminalResult.workspaceObservation as Record<string, unknown>;
          const workspaceIdentity = workspaceObservation.workspaceIdentity as Record<string, unknown>;
          const reorderedWorkspaceIdentity = Object.fromEntries(Object.entries(workspaceIdentity).reverse());
          const reorderedWorkspaceObservation = Object.fromEntries(Object.entries({
            ...workspaceObservation,
            workspaceIdentity: reorderedWorkspaceIdentity,
          }).reverse());
          job.status = "COMPLETED";
          job.terminalAt = data.terminalAt as Date;
          job.terminalResult = { ...terminalResult, workspaceObservation: reorderedWorkspaceObservation };
          return { count: 1 };
        },
      },
    };
    const prisma = { $transaction: async (work: (value: unknown) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
    const events: WriterLeaseLedgerEvent[] = [issuedEvent, event];
    function lockedCustody(rows: readonly WriterLeaseLedgerEvent[]): WriterLeaseLedgerStore {
      const store: WriterLeaseLedgerStore = {
        listEvents: async () => { expect(scopeLocked).toBe(true); return rows; },
        appendEvent: async () => undefined,
        async withScopeLock(scope, work) {
          expect(scope).toEqual({ organizationId, workspaceId, repositoryBindingId });
          scopeLocked = true;
          try { return await work(store); } finally { scopeLocked = false; }
        },
      };
      return store;
    }
    const writerLeaseCustody = lockedCustody(events);
    const input = {
      prisma,
      writerLeaseCustody,
      now: new Date("2026-09-30T00:02:00.000Z"),
      result: {
        jobId: job.id,
        organizationId,
        workspaceId,
        deviceId,
        repositoryBindingId,
        executionRunId,
        writerLeaseId,
        status: "COMPLETED" as const,
        finalHead: head,
        changedPathsDigest,
        terminalProofDigest,
        evidenceReference: `writer-lease-release:${writerLeaseId}:${terminalProofDigest}`,
        workspaceObservation: {
          branchRef: "main",
          worktreeStatusDigest: "a".repeat(64),
          worktreeState: "CLEAN" as const,
          indexState: "EMPTY" as const,
          currentHead: head,
          workspaceIdentity: { pathDigest: "b".repeat(64), device: "1", inode: "2" },
        },
        testSummary,
        buildSummary,
        failureReason: null,
      },
    };

    await expect(persistEngineeringExecutionTerminalResult({
      ...input,
      result: { ...input.result, changedPaths: ["apps/cloud/src/changed-after-signing.ts"] },
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_PROOF_INVALID" });

    await expect(persistEngineeringExecutionTerminalResult({
      ...input,
      writerLeaseCustody: lockedCustody([issuedEvent, { ...event, terminal: { ...event.terminal!, executionStatus: "failed" } }]),
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_PROOF_UNPROVEN" });

    const { withScopeLock: _withScopeLock, ...unlockedCustody } = writerLeaseCustody;
    await expect(persistEngineeringExecutionTerminalResult({ ...input, writerLeaseCustody: unlockedCustody }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_SERIALIZATION_REQUIRED" });
    await expect(persistEngineeringExecutionTerminalResult({
      ...input,
      result: { ...input.result, testSummary: "Observed a different test result." },
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_PROOF_UNPROVEN" });

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(input.now);
      const waitedForJob = {
        $transaction: async (work: (value: unknown) => Promise<unknown>) => work({
          ...tx,
          $queryRaw: async () => { vi.setSystemTime(new Date(lease.expiresAt)); return []; },
        }),
      } as unknown as PrismaClient;
      await expect(persistEngineeringExecutionTerminalResult({ ...input, prisma: waitedForJob, now: undefined }))
        .rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_WRITER_NOT_ACTIVE" });
      expect(updateCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    await expect(persistEngineeringExecutionTerminalResult(input)).resolves.toMatchObject({
      id: job.id,
      executionRunId,
      status: "COMPLETED",
      terminalResult: {
        jobId: job.id,
        executionRunId,
        deviceId,
        repositoryId,
        repositoryBindingId,
        status: "COMPLETED",
        finalHead: head,
        changedPathsDigest,
        terminalProofDigest,
        workspaceObservation: input.result.workspaceObservation,
        testSummary,
        buildSummary,
        terminalAt,
      },
    });
    expect(persisted).toMatchObject({ status: "COMPLETED", terminalAt: new Date(terminalAt) });
    expect(persistedWhere?.terminalResult).toEqual({ equals: Prisma.DbNull });
    await expect(persistEngineeringExecutionTerminalResult(input)).resolves.toMatchObject({
      id: job.id,
      executionRunId,
      status: "COMPLETED",
      terminalResult: persisted?.terminalResult,
    });
    expect(updateCount).toBe(1);

    const released: WriterLeaseLedgerEvent = {
      ...event,
      action: "WRITER_LEASE_RELEASED",
      occurredAt: "2026-09-30T00:03:00.000Z",
      currentEpoch: lease.epoch + 1,
      currentFencingToken: lease.fencingToken + 1,
    };
    const afterRelease = {
      ...input,
      now: new Date("2026-09-30T00:11:00.000Z"),
      writerLeaseCustody: lockedCustody([issuedEvent, event, released]),
    };
    await expect(persistEngineeringExecutionTerminalResult(afterRelease)).resolves.toMatchObject({
      status: "COMPLETED", terminalResult: persisted?.terminalResult,
    });
    expect(updateCount).toBe(1);

    // The same release evidence cannot authorize a new write.
    const unsettledJob = { ...job, status: "RUNNING", terminalResult: null };
    const unsettledTx = { ...tx, engineeringExecutionJob: { ...tx.engineeringExecutionJob, findUnique: async () => unsettledJob } };
    const unsettledPrisma = { $transaction: async (work: (value: unknown) => Promise<unknown>) => work(unsettledTx) } as unknown as PrismaClient;
    await expect(persistEngineeringExecutionTerminalResult({ ...afterRelease, prisma: unsettledPrisma }))
      .rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_WRITER_NOT_ACTIVE" });
    expect(updateCount).toBe(1);

    // An existing terminal row never substitutes for validating its ledger.
    const conflictingRelease = { ...released, terminal: { ...released.terminal!, terminalAt: released.occurredAt } };
    await expect(persistEngineeringExecutionTerminalResult({
      ...afterRelease,
      writerLeaseCustody: lockedCustody([issuedEvent, event, conflictingRelease]),
    })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });

    // A production adapter must read the ledger through the transaction that
    // holds the scope and Job locks. No read on the outer client is valid.
    const lockedTables: string[] = [];
    const productionTx = {
      $queryRaw: async (sql: TemplateStringsArray) => { lockedTables.push(sql[0].match(/FROM "(\w+)"/)![1]!); return []; },
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
      engineeringExecutionJob: unsettledTx.engineeringExecutionJob,
      auditEvent: { findMany: async () => {
        expect(lockedTables).toEqual(["Organization", "Workspace", "EngineeringExecutionJob"]);
        return [issuedEvent, event, released].map((entry, index) => ({
          id: `audit-${index}`, organizationId, resourceId: repositoryBindingId,
          action: entry.action, actorUserId: null, createdAt: new Date(entry.occurredAt),
          metadata: { ...entry, schemaVersion: 5 },
        }));
      } },
    };
    const productionPrisma = {
      auditEvent: { findMany: async () => { throw new Error("ledger read escaped the Job transaction"); } },
      $transaction: async (work: (value: unknown) => Promise<unknown>, options: { isolationLevel: string }) => {
        expect(options.isolationLevel).toBe("ReadCommitted");
        return work(productionTx);
      },
    } as unknown as PrismaClient;
    await expect(persistEngineeringExecutionTerminalResult({
      ...afterRelease, prisma: productionPrisma, writerLeaseCustody: new PrismaWriterLeaseCustodyStore(productionPrisma),
    })).rejects.toMatchObject({ code: "EXECUTION_JOB_TERMINAL_WRITER_NOT_ACTIVE" });
    expect(updateCount).toBe(1);
  });
});
