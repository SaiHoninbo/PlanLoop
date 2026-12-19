import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { claimPendingEngineeringExecutionJob, persistEngineeringExecutionTerminalResult } from "../src/engineeringExecutionJobService.js";
import { createGoalContinuationSuccessorForCurrentSession } from "../src/goalContinuationSuccessorDispatchService.js";
import { createGoalContinuationOrphanSuccessorForCurrentSession } from "../src/goalContinuationOrphanSuccessorDispatchService.js";
import { CloudDomainError } from "../src/errors.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer, NATIVE_API_TEST_MEMBERSHIP_ID, NATIVE_API_TEST_USER_ID } from "./helpers/nativeApiAuthFixture.js";

vi.mock("../src/engineeringExecutionJobService.js", () => ({
  claimPendingEngineeringExecutionJob: vi.fn(),
  persistEngineeringExecutionTerminalResult: vi.fn(),
}));
vi.mock("../src/goalContinuationSuccessorDispatchService.js", () => ({
  createGoalContinuationSuccessorForCurrentSession: vi.fn(),
}));
vi.mock("../src/goalContinuationOrphanSuccessorDispatchService.js", () => ({
  createGoalContinuationOrphanSuccessorForCurrentSession: vi.fn(),
}));

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  sessionId: "33333333-3333-4333-8333-333333333333",
  deviceId: "44444444-4444-4444-8444-444444444444",
  goalId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
  repositoryBindingId: "77777777-7777-4777-8777-777777777777",
};

const successorJob = {
  id: "88888888-8888-4888-8888-888888888888",
  intentId: "successor-intent-1",
  successorRootIntentId: "root-intent-1",
  intentRevisionId: "successor-revision-1",
  goalId: ids.goalId,
  goalVersionId: "99999999-9999-4999-8999-999999999999",
  repositoryId: ids.repositoryId,
  repositoryBindingId: ids.repositoryBindingId,
  targetDeviceId: ids.deviceId,
  executionRunId: null,
  requestedPaths: ["src"],
  status: "CLAIMED",
  createdAt: new Date("2026-11-14T00:00:00.000Z"),
  claimedAt: new Date("2026-11-14T00:00:01.000Z"),
};

function app() {
  return buildCloudApp({
    providerStore: {} as any,
    deviceStore: {
      getDevice: async (deviceId: string) => ({
        deviceId,
        organizationId: ids.organizationId,
        workspaceId: ids.workspaceId,
        membershipId: NATIVE_API_TEST_MEMBERSHIP_ID,
        status: "ACTIVE",
      }),
    } as any,
    desktopConcurrencyStore: {
      listDevices: async () => [{ deviceId: ids.deviceId, status: "ACTIVE", leaseActive: true, desktopLeaseExpiresAt: Date.now() + 60_000 }],
    } as any,
    engineeringIntentPrisma: {} as any,
    goalBindingPrisma: {} as any,
    writerLeaseCustody: {} as any,
    nativeHumanAuth: createNativeApiTestRuntime(ids.organizationId, {
      userId: NATIVE_API_TEST_USER_ID,
      membershipId: NATIVE_API_TEST_MEMBERSHIP_ID,
    }),
    resolveMembership: async () => ({
      membershipActive: true,
      role: "workspace_owner",
      membershipId: NATIVE_API_TEST_MEMBERSHIP_ID,
      userId: NATIVE_API_TEST_USER_ID,
    }),
  });
}

async function claimRequest(server: ReturnType<typeof app>) {
  const bearer = await issueNativeApiTestBearer(ids.organizationId, NATIVE_API_TEST_USER_ID, {
    membershipId: NATIVE_API_TEST_MEMBERSHIP_ID,
  });
  return server.inject({
    method: "POST",
    url: "/v1/engineering-execution-jobs/claim",
    headers: { authorization: `Bearer ${bearer}` },
    payload: { workspaceId: ids.workspaceId, sessionId: ids.sessionId, deviceId: ids.deviceId },
  });
}

describe("successor dispatch through the Cloud Desktop claim API (fixture)", () => {
  afterEach(() => vi.clearAllMocks());

  it("returns the terminal lease-order conflict to the claimant", async () => {
    vi.mocked(claimPendingEngineeringExecutionJob).mockResolvedValueOnce(null);
    vi.mocked(createGoalContinuationSuccessorForCurrentSession).mockRejectedValueOnce(
      new CloudDomainError("WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", "private diagnostic", 409),
    );
    const server = app();
    try {
      const response = await claimRequest(server);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS" });
      expect(claimPendingEngineeringExecutionJob).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
    }
  });

  it("also propagates the conflict while checking an existing successor job", async () => {
    vi.mocked(claimPendingEngineeringExecutionJob).mockRejectedValueOnce(
      new CloudDomainError("WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", "private diagnostic", 409),
    );
    const server = app();
    try {
      const response = await claimRequest(server);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS" });
      expect(createGoalContinuationSuccessorForCurrentSession).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it("dispatches then claims the exact successor Job after the initial pull is empty", async () => {
    vi.mocked(claimPendingEngineeringExecutionJob)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(successorJob as any);
    vi.mocked(createGoalContinuationSuccessorForCurrentSession).mockResolvedValue({
      contractVersion: 1,
      state: "CREATED",
      executionAuthority: false,
      jobId: successorJob.id,
      successorIntentId: successorJob.intentId,
      reason: null,
    });

    const server = app();
    try {
      const response = await claimRequest(server);
      expect(response.statusCode).toBe(200);
      expect(response.json().job).toMatchObject({
        jobId: successorJob.id,
        intentId: successorJob.intentId,
        successorRootIntentId: successorJob.successorRootIntentId,
        goalId: ids.goalId,
        repositoryId: ids.repositoryId,
        repositoryBindingId: ids.repositoryBindingId,
        deviceId: ids.deviceId,
        requestedPaths: ["src"],
        status: "CLAIMED",
      });
      expect(response.json().successorDispatch).toBeUndefined();
      expect(claimPendingEngineeringExecutionJob).toHaveBeenCalledTimes(2);
      expect(createGoalContinuationSuccessorForCurrentSession).toHaveBeenCalledTimes(1);
      expect(createGoalContinuationSuccessorForCurrentSession).toHaveBeenCalledWith(expect.objectContaining({
        organizationId: ids.organizationId,
        workspaceId: ids.workspaceId,
        actorUserId: NATIVE_API_TEST_USER_ID,
        actorMembershipId: NATIVE_API_TEST_MEMBERSHIP_ID,
        sessionId: ids.sessionId,
        deviceId: ids.deviceId,
      }));
    } finally {
      await server.close();
    }
  });

  it("does not issue a second claim when Cloud successor dispatch is blocked", async () => {
    vi.mocked(claimPendingEngineeringExecutionJob).mockResolvedValueOnce(null);
    vi.mocked(createGoalContinuationSuccessorForCurrentSession).mockResolvedValue({
      contractVersion: 1,
      state: "BLOCKED",
      executionAuthority: false,
      jobId: null,
      successorIntentId: null,
      reason: "SUCCESSOR_NON_WRITER_JOB_LIFECYCLE_NOT_CONNECTED",
    });

    const server = app();
    try {
      const response = await claimRequest(server);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        job: null,
        successorDispatch: {
          state: "BLOCKED",
          reason: "SUCCESSOR_NON_WRITER_JOB_LIFECYCLE_NOT_CONNECTED",
        },
      });
      expect(claimPendingEngineeringExecutionJob).toHaveBeenCalledTimes(1);
      expect(createGoalContinuationSuccessorForCurrentSession).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
    }
  });

  it.each(["CREATED", "REUSED"] as const)("reports %s when the successor exists but the follow-up Claim is empty", async state => {
    vi.mocked(claimPendingEngineeringExecutionJob).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    vi.mocked(createGoalContinuationSuccessorForCurrentSession).mockResolvedValue({
      contractVersion: 1,
      state,
      executionAuthority: false,
      jobId: successorJob.id,
      successorIntentId: successorJob.intentId,
      reason: null,
    });

    const server = app();
    try {
      const response = await claimRequest(server);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ job: null, successorDispatch: { state, reason: null } });
      expect(claimPendingEngineeringExecutionJob).toHaveBeenCalledTimes(2);
    } finally {
      await server.close();
    }
  });

  it.each(["NO_PREDECESSOR", "NO_READY_WORK"] as const)("reports bounded %s successor-lane state without claiming Goal completion", async state => {
    vi.mocked(claimPendingEngineeringExecutionJob).mockResolvedValueOnce(null);
    vi.mocked(createGoalContinuationSuccessorForCurrentSession).mockResolvedValue({
      contractVersion: 1,
      state,
      executionAuthority: false,
      jobId: null,
      successorIntentId: null,
      reason: null,
    });
    vi.mocked(createGoalContinuationOrphanSuccessorForCurrentSession).mockResolvedValue({
      contractVersion: 2, state: "NO_ORPHAN_PREDECESSOR", executionAuthority: false, jobId: null, successorIntentId: null, reason: null,
    });

    const server = app();
    try {
      const response = await claimRequest(server);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ job: null, successorDispatch: { state, reason: null } });
      expect(claimPendingEngineeringExecutionJob).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
    }
  });

  it("redacts a non-allowlisted successor failure reason", async () => {
    vi.mocked(claimPendingEngineeringExecutionJob).mockResolvedValueOnce(null);
    vi.mocked(createGoalContinuationSuccessorForCurrentSession).mockResolvedValue({
      contractVersion: 1,
      state: "NOT_PROVEN",
      executionAuthority: false,
      jobId: null,
      successorIntentId: null,
      reason: "INTERNAL_ACCESS_TOKEN_VALUE_MUST_NOT_ESCAPE",
    });

    const server = app();
    try {
      const response = await claimRequest(server);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ job: null, successorDispatch: { state: "NOT_PROVEN", reason: "SUCCESSOR_DISPATCH_UNAVAILABLE" } });
      expect(JSON.stringify(response.json())).not.toContain("INTERNAL_ACCESS_TOKEN_VALUE_MUST_NOT_ESCAPE");
    } finally {
      await server.close();
    }
  });
});
