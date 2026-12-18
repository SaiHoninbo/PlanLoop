import { afterEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { canonicalAcc2ShadowAttemptReportV1Bytes } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { InMemoryControlPlaneStore, bindRepository, createControlSession, issueReadonlyCapability, setActiveGoal } from "../src/controlPlaneService.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";

const organizationId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000001";
const userId = "30000000-0000-4000-8000-000000000001";
const membershipId = "40000000-0000-4000-8000-000000000001";
const goalId = "70000000-0000-4000-8000-000000000001";
const keyPair = generateKeyPairSync("ed25519");

const { recordReport, readReports } = vi.hoisted(() => ({
  recordReport: vi.fn(async (..._args: any[]) => ({ state: "RECORDED", reportId: "report", sequence: 1 })),
  readReports: vi.fn(async (..._args: any[]) => ({ schemaVersion: 1, state: "PROJECTED", reports: [], executionControl: "NONE", enforcement: "DISABLED" })),
}));
vi.mock("../src/acc2ShadowAttemptReportServiceV1.js", () => ({
  recordAcc2ShadowAttemptReportV1: (...args: unknown[]) => recordReport(...args),
  readAcc2ShadowAttemptReportsV1: (...args: unknown[]) => readReports(...args),
}));

const apps: ReturnType<typeof buildCloudApp>[] = [];
function makeApp(options: { role?: string; membershipActive?: boolean } = {}) {
  const server = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    goalBindingPrisma: {} as any,
    nativeHumanAuth: createNativeApiTestRuntime(organizationId, { userId, membershipId }),
    resolveMembership: async () => ({ membershipActive: options.membershipActive ?? true, role: options.role ?? "workspace_owner", userId, membershipId }),
  });
  apps.push(server);
  return server;
}

function signedEnvelope(reportGoalId = goalId) {
  const now = Date.now();
  const facts = {
    requestId: randomUUID(), nonce: randomUUID().replaceAll("-", "") + "nonce",
    issuedAt: new Date(now - 1_000).toISOString(), organizationId, workspaceId,
    sessionId: "50000000-0000-4000-8000-000000000001", deviceId: "60000000-0000-4000-8000-000000000001",
    goalId: reportGoalId, goalVersionId: "80000000-0000-4000-8000-000000000001", goalVersionDigest: "d".repeat(64),
    repositoryId: "90000000-0000-4000-8000-000000000001", repositoryBindingId: "a0000000-0000-4000-8000-000000000001",
    authorityRevision: 7, jobId: "b0000000-0000-4000-8000-000000000001", executionRunId: "c0000000-0000-4000-8000-000000000001",
    baselineSemanticRevision: 10,
    attempt: {
      goalId: reportGoalId, repositoryId: "90000000-0000-4000-8000-000000000001",
      executionRunId: "c0000000-0000-4000-8000-000000000001", authorityRevision: 7,
      laneId: "writer:goal", strategyId: `acc2-v1-${"a".repeat(64)}`,
      turn: 1, attemptOrdinal: 1, completionOrdinal: 2,
      startedAt: new Date(now - 2_000).toISOString(), completedAt: new Date(now - 1_000).toISOString(),
    },
  };
  return { contractVersion: 1, messageType: "semantic.progress.attempt.report", facts,
    deviceKeySignature: sign(null, Buffer.from(canonicalAcc2ShadowAttemptReportV1Bytes(facts)), keyPair.privateKey).toString("base64url") };
}

const headers = async () => ({ authorization: `Bearer ${await issueNativeApiTestBearer(organizationId, userId, { membershipId })}` });
afterEach(async () => {
  recordReport.mockClear();
  readReports.mockClear();
  await Promise.all(apps.splice(0).map(server => server.close()));
});

describe("ACC-2 Shadow attempt report routes", () => {
  it("requires a human bearer and owner/admin membership for append", async () => {
    const server = makeApp();
    const url = `/v1/goals/${goalId}/acc2-shadow-attempt-reports`;
    expect((await server.inject({ method: "POST", url, payload: signedEnvelope() })).statusCode).toBe(401);
    const memberServer = makeApp({ role: "workspace_member" });
    const denied = await memberServer.inject({ method: "POST", url, headers: await headers(), payload: signedEnvelope() });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe("MEMBERSHIP_NOT_AUTHORIZED");
    expect(recordReport).not.toHaveBeenCalled();
  });

  it("rejects a Goal path mismatch before the writer and returns the bounded report receipt", async () => {
    const server = makeApp();
    const url = `/v1/goals/${goalId}/acc2-shadow-attempt-reports`;
    const mismatch = await server.inject({ method: "POST", url, headers: await headers(), payload: signedEnvelope("70000000-0000-4000-8000-000000000002") });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().error).toBe("GOAL_PATH_BINDING_MISMATCH");
    expect(recordReport).not.toHaveBeenCalled();

    const response = await server.inject({ method: "POST", url, headers: await headers(), payload: signedEnvelope() });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ state: "RECORDED", reportId: "report", sequence: 1 });
    expect(recordReport).toHaveBeenCalledTimes(1);
    expect(recordReport.mock.calls[0][1]).toMatchObject({ organizationId, actorUserId: userId, actorMembershipId: membershipId });
  });

  it("scopes GET readback to the active owner/admin session query", async () => {
    const server = makeApp();
    const response = await server.inject({
      method: "GET",
      url: `/v1/goals/${goalId}/acc2-shadow-attempt-reports?workspaceId=${workspaceId}&sessionId=50000000-0000-4000-8000-000000000001`,
      headers: await headers(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ schemaVersion: 1, state: "PROJECTED", executionControl: "NONE", enforcement: "DISABLED" });
    expect(readReports).toHaveBeenCalledWith({}, expect.objectContaining({ organizationId, workspaceId, goalId, actorUserId: userId, actorMembershipId: membershipId, limit: 64 }));
  });

  it("passes the bounded page cursor and limit to the exact-scope reader", async () => {
    const server = makeApp();
    const response = await server.inject({
      method: "GET",
      url: `/v1/goals/${goalId}/acc2-shadow-attempt-reports?workspaceId=${workspaceId}&sessionId=50000000-0000-4000-8000-000000000001&limit=2&beforeSequence=5`,
      headers: await headers(),
    });
    expect(response.statusCode).toBe(200);
    expect(readReports).toHaveBeenCalledWith({}, expect.objectContaining({ limit: 2, beforeSequence: 5 }));

    const invalid = await server.inject({
      method: "GET",
      url: `/v1/goals/${goalId}/acc2-shadow-attempt-reports?workspaceId=${workspaceId}&sessionId=50000000-0000-4000-8000-000000000001&limit=129`,
      headers: await headers(),
    });
    expect(invalid.statusCode).toBe(400);
    expect(readReports).toHaveBeenCalledTimes(1);
  });

  it("projects signed attempt history through the exact readonly session capability", async () => {
    const repositoryId = "90000000-0000-4000-8000-000000000001";
    const repositoryBindingId = "a0000000-0000-4000-8000-000000000001";
    const goalVersionId = "80000000-0000-4000-8000-000000000001";
    const deviceId = "60000000-0000-4000-8000-000000000001";
    const executionRunId = "c0000000-0000-4000-8000-000000000001";
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: deviceId, organizationId, workspaceId, membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const controlPlane = new InMemoryControlPlaneStore();
    controlPlane.addMembership(membershipId);
    controlPlane.addRepository({ id: repositoryId, organizationId, workspaceId, logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: "https://github.com/example/PlanLoop", status: "ACTIVE" });
    controlPlane.addMembershipRepositoryAssignment(membershipId, repositoryId);
    controlPlane.addDeviceRepositoryDeclaration(membershipId, repositoryId, workspaceId, deviceId);
    const human = { subject: userId, normalizedIssuer: "https://issuer.example", organizationId, membershipId, membershipActive: true, providerBindingId: "provider", tenantClaimValue: null, claims: {} };
    const session = await createControlSession(human, { workspaceId, deviceId, membershipId, projectRef: "m2c-internal-acceptance-20261119" }, controlPlane, devices);
    await bindRepository(session.id, repositoryId, controlPlane);
    await setActiveGoal(session.id, "m2c-internal-acceptance-20261119", controlPlane);
    const activeSession = await controlPlane.getSession(session.id);
    if (!activeSession) throw new Error("control session was not retained");
    const capability = await issueReadonlyCapability(session.id, {}, controlPlane);
    const goalBindingPrisma = {
      membership: { findUnique: vi.fn(async () => ({ id: membershipId, workspaceId, userId, role: "workspace_owner", status: "ACTIVE" })) },
    } as any;
    const observedThrough = "2026-12-12T12:01:00.000Z";
    const authorityRevision = activeSession.authorityRevision;
    readReports.mockImplementationOnce(async () => ({
      schemaVersion: 1,
      state: "PROJECTED",
      scope: { organizationId, workspaceId, sessionId: session.id, membershipId, deviceId, goalId, goalVersionId, goalVersionDigest: "d".repeat(64), repositoryId, repositoryBindingId, authorityRevision },
      observedThrough,
      reports: [{
        reportId: "f0000000-0000-4000-8000-000000000001", sequence: 9,
        requestId: "f0000000-0000-4000-8000-000000000002", reportDigest: "a".repeat(64), acceptedAt: observedThrough,
        source: "DEVICE_SIGNED_REPORT", attemptAttribution: "NOT_PROVEN",
        scope: { organizationId, workspaceId, sessionId: session.id, membershipId, deviceId, goalId, goalVersionId, goalVersionDigest: "d".repeat(64), repositoryId, repositoryBindingId, authorityRevision, jobId: "b0000000-0000-4000-8000-000000000001", executionRunId },
        attempt: { goalId, repositoryId, executionRunId, authorityRevision, laneId: "writer:goal", strategyId: `acc2-v1-${"b".repeat(64)}`, turn: 2, attemptOrdinal: 3, completionOrdinal: 4, startedAt: "2026-12-12T12:00:50.000Z", completedAt: "2026-12-12T12:00:55.000Z" },
        gains: Object.fromEntries(["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map(key => [key, { value: "NOT_PROVEN", sourceRefs: [], observedAt: observedThrough }])),
        executionControl: "NONE", enforcement: "DISABLED",
      }],
      nextBeforeSequence: null,
      hasMore: false,
      truncated: false,
      executionControl: "NONE",
      enforcement: "DISABLED",
    } as any));
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: devices,
      controlPlaneStore: controlPlane,
      goalBindingPrisma,
      nativeHumanAuth: createNativeApiTestRuntime(organizationId),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId }),
    });
    apps.push(server);

    const response = await server.inject({
      method: "GET",
      url: `/v1/control-capabilities/acc2-shadow-attempt-history?workspaceId=${workspaceId}&sessionId=${session.id}&deviceId=${deviceId}&goalId=${goalId}&limit=64&beforeSequence=10`,
      headers: { authorization: `Bearer ${capability.token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      contractVersion: 1,
      authority: "CLOUD_AUTHORITATIVE",
      scope: { workspaceId, sessionId: session.id, deviceId, goalId, repositoryId, authorityRevision },
      reportedAttemptHistoryV1: { source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS", attemptAttribution: "NOT_PROVEN", reports: [{ sequence: 9, jobId: "b0000000-0000-4000-8000-000000000001" }] },
      executionControl: "NONE",
      enforcement: "DISABLED",
    });
    expect(readReports).toHaveBeenCalledWith(goalBindingPrisma, expect.objectContaining({ organizationId, workspaceId, sessionId: session.id, actorUserId: userId, actorMembershipId: membershipId, goalId, scopeMode: "GOAL_SHARED", limit: 64, beforeSequence: 10 }));

    const readsBeforeForeignDevice = readReports.mock.calls.length;
    const foreignDevice = "60000000-0000-4000-8000-000000000099";
    const foreignDeviceResponse = await server.inject({
      method: "GET",
      url: `/v1/control-capabilities/acc2-shadow-attempt-history?workspaceId=${workspaceId}&sessionId=${session.id}&deviceId=${foreignDevice}&goalId=${goalId}&limit=8`,
      headers: { authorization: `Bearer ${capability.token}` },
    });
    expect(foreignDeviceResponse.statusCode).toBe(401);
    expect(readReports).toHaveBeenCalledTimes(readsBeforeForeignDevice);

    const foreignWorkspace = "20000000-0000-4000-8000-000000000099";
    const foreignWorkspaceResponse = await server.inject({
      method: "GET",
      url: `/v1/control-capabilities/acc2-shadow-attempt-history?workspaceId=${foreignWorkspace}&sessionId=${session.id}&deviceId=${deviceId}&goalId=${goalId}&limit=8`,
      headers: { authorization: `Bearer ${capability.token}` },
    });
    expect(foreignWorkspaceResponse.statusCode).toBe(401);
    expect(readReports).toHaveBeenCalledTimes(readsBeforeForeignDevice);

    goalBindingPrisma.membership.findUnique.mockResolvedValue({ id: membershipId, workspaceId, userId, role: "workspace_member", status: "ACTIVE" });
    const memberResponse = await server.inject({
      method: "GET",
      url: `/v1/control-capabilities/acc2-shadow-attempt-history?workspaceId=${workspaceId}&sessionId=${session.id}&deviceId=${deviceId}&goalId=${goalId}&limit=8`,
      headers: { authorization: `Bearer ${capability.token}` },
    });
    expect(memberResponse.statusCode).toBe(403);
    expect(readReports).toHaveBeenCalledTimes(readsBeforeForeignDevice);

    goalBindingPrisma.membership.findUnique.mockResolvedValue({ id: membershipId, workspaceId, userId, role: "workspace_owner", status: "ACTIVE" });
    readReports.mockImplementationOnce(async () => ({ scope: {
      organizationId,
      workspaceId,
      sessionId: session.id,
      membershipId,
      deviceId,
      goalId,
      repositoryId,
      authorityRevision,
    } } as any));
    const wrongGoal = "70000000-0000-4000-8000-000000000099";
    const wrongGoalResponse = await server.inject({
      method: "GET",
      url: `/v1/control-capabilities/acc2-shadow-attempt-history?workspaceId=${workspaceId}&sessionId=${session.id}&deviceId=${deviceId}&goalId=${wrongGoal}&limit=64`,
      headers: { authorization: `Bearer ${capability.token}` },
    });
    expect(wrongGoalResponse.statusCode).toBe(401);
    expect(readReports).toHaveBeenCalledTimes(readsBeforeForeignDevice + 1);

    const readsBeforeInvalidCursor = readReports.mock.calls.length;
    const invalidCursorResponse = await server.inject({
      method: "GET",
      url: `/v1/control-capabilities/acc2-shadow-attempt-history?workspaceId=${workspaceId}&sessionId=${session.id}&deviceId=${deviceId}&goalId=${goalId}&limit=64&beforeSequence=4097`,
      headers: { authorization: `Bearer ${capability.token}` },
    });
    expect(invalidCursorResponse.statusCode).toBe(400);
    expect(readReports).toHaveBeenCalledTimes(readsBeforeInvalidCursor);
  });
});
