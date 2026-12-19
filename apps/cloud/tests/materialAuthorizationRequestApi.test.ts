import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const deviceId = "44444444-4444-4444-8444-444444444444";
const repositoryId = "55555555-5555-4555-8555-555555555555";
const goalId = "66666666-6666-4666-8666-666666666666";
const actorUserId = "77777777-7777-4777-8777-777777777777";
const membershipId = "88888888-8888-4888-8888-888888888888";
const operation = "SCHEMA_MIGRATION";
const authorityRevision = 8;

function materialLedger(session: any, ownerRole: string) {
  const rows: any[] = [];
  let transactionTail = Promise.resolve();
  const matches = (row: any, where: any) => {
    if (!where) return true;
    if (Array.isArray(where.AND) && !where.AND.every((entry: any) => matches(row, entry))) return false;
    if (where.organizationId && row.organizationId !== where.organizationId) return false;
    if (where.resourceType && row.resourceType !== where.resourceType) return false;
    if (typeof where.resourceId === "string" && row.resourceId !== where.resourceId) return false;
    if (where.resourceId?.in && !where.resourceId.in.includes(row.resourceId)) return false;
    if (where.createdAt?.gt && row.createdAt.getTime() <= new Date(where.createdAt.gt).getTime()) return false;
    if (where.metadata?.path) {
      const nested = where.metadata.path.reduce((value: any, key: string) => value?.[key], row.metadata);
      if (nested !== where.metadata.equals) return false;
    }
    if (typeof where.action === "string" && row.action !== where.action) return false;
    if (where.action?.in && !where.action.in.includes(row.action)) return false;
    return true;
  };
  const prisma: any = {
    auditEvent: {
      findMany: async ({ where, orderBy, take }: any = {}) => {
        const result = rows.filter(row => matches(row, where));
        if (orderBy) {
          const orders = Array.isArray(orderBy) ? orderBy : [orderBy];
          result.sort((left, right) => {
            for (const order of orders) {
              const [field, direction] = Object.entries(order)[0] ?? [];
              if (typeof field !== "string") continue;
              const comparison = field === "createdAt"
                ? left.createdAt.getTime() - right.createdAt.getTime()
                : String(left[field] ?? "").localeCompare(String(right[field] ?? ""));
              if (comparison !== 0) return direction === "desc" ? -comparison : comparison;
            }
            return 0;
          });
        }
        return typeof take === "number" ? result.slice(0, take) : result;
      },
      create: async ({ data }: any) => {
        const row = { id: "audit-" + (rows.length + 1), ...data, createdAt: data.createdAt ?? new Date() };
        rows.push(row);
        return row;
      },
    },
    $transaction: async (callback: (tx: any) => unknown) => {
      const prior = transactionTail;
      let release = () => {};
      transactionTail = new Promise<void>(resolve => { release = resolve; });
      await prior;
      const tx = {
        auditEvent: prisma.auditEvent,
        $queryRawUnsafe: prisma.$queryRawUnsafe,
      };
      try { return await callback(tx); }
      finally { release(); }
    },
    $queryRawUnsafe: async (query: string) => query.includes('"Membership"')
      ? [{ id: membershipId, userId: actorUserId, workspaceId, role: ownerRole, status: "ACTIVE" }]
      : query.includes('"Device"')
        ? [{ id: deviceId, status: "ACTIVE", desktopLeaseExpiresAt: new Date("2099-01-01T00:00:00.000Z") }]
        : [{
          id: session.id,
          organizationId: session.organizationId,
          workspaceId: session.workspaceId,
          deviceId: session.deviceId,
          membershipId: session.membershipId,
          repositoryId: session.repositoryId,
          activeGoalRef: session.activeGoalRef,
          authorityRevision: session.authorityRevision,
          status: session.status,
        }],
    rows,
  };
  return prisma;
}

function makeContext(role = "workspace_owner", identityOrganizationId = organizationId) {
  const session = {
    id: sessionId,
    organizationId,
    workspaceId,
    deviceId,
    membershipId,
    projectRef: null,
    repositoryId,
    activeGoalRef: "codex-m2c-goal",
    authorityRevision,
    status: "ACTIVE",
    createdByUserId: actorUserId,
    closedAt: null,
  };
  const ledger = materialLedger(session, role);
  const controlPlaneStore: any = {
    getSession: async () => session,
    isDeviceActive: async () => true,
    isRepositoryAssignedToMembership: async () => true,
    isRepositoryDeclaredForDevice: async () => true,
    introspectCapability: async () => ({
      snapshotVersion: 1,
      sessionId,
      workspaceId,
      deviceId,
      repositoryId,
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: "codex-m2c-goal",
      authorityRevision,
      scope: ["readonly_filesystem"],
      expiresAt: "2099-09-20T00:00:00.000Z",
    }),
  };
  const app = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    controlPlaneStore,
    desktopConcurrencyStore: {
      listDevices: async () => [{
        deviceId, status: "ACTIVE", leaseActive: true, desktopLeaseExpiresAt: Date.parse("2099-01-01T00:00:00.000Z"),
      }],
    } as any,
    materialAuthorizationPrisma: ledger,
    goalBindingPrisma: {
      goal: {
        findUnique: async () => ({ id: goalId, codexGoalId: "codex-m2c-goal", status: "ACTIVE" }),
      },
    } as any,
    nativeHumanAuth: createNativeApiTestRuntime(identityOrganizationId, { userId: actorUserId, membershipId }),
    resolveMembership: async () => ({ membershipActive: true, role, membershipId, userId: actorUserId }),
  } as any);
  return { app, ledger, session };
}

function requestBody() {
  return {
    sessionId,
    deviceId,
    repositoryId,
    goalId,
    operation,
    authorityRevision,
    targetDescription: "PlanLoop production PostgreSQL",
    scopeDescription: "Apply migration 0036 only",
    planDescription: "Use the reviewed migration artifact",
  };
}

describe("Cloud owner material authorization request flow", () => {
  it("creates a Cloud event, confirms exact scope once, reads it back, then consumes it once", async () => {
    const { app, ledger } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      expect(created.statusCode).toBe(201);
      const event = created.json();
      expect(event).toMatchObject({
        source: "CLOUD_AUTHORITATIVE",
        workspaceId,
        sessionId,
        deviceId,
        repositoryId,
        goalId,
        operation,
        targetDescription: requestBody().targetDescription,
        scopeDescription: requestBody().scopeDescription,
        planDescription: requestBody().planDescription,
      });
      expect(event.scopeDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(ledger.rows.find((row: any) => row.resourceType === "PENDING_MATERIAL_OPERATION").actorUserId).toBe(actorUserId);

      const listed = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().events).toEqual([event]);

      const confirmation = {
        sessionId,
        deviceId,
        repositoryId,
        goalId,
        operation,
        scopeDigest: event.scopeDigest,
        targetDigest: event.targetDigest,
        planDigest: event.planDigest,
        authorityRevision,
        targetDescription: event.targetDescription,
        scopeDescription: event.scopeDescription,
        planDescription: event.planDescription,
        confirmed: true,
      };
      const mismatched = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/approve",
        headers,
        payload: { ...confirmation, targetDescription: "Different target" },
      });
      expect(mismatched.statusCode).toBe(409);

      const [first, parallelRetry] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/approve",
          headers,
          payload: confirmation,
        }),
        app.inject({
          method: "POST",
          url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/approve",
          headers,
          payload: confirmation,
        }),
      ]);
      expect(first.statusCode).toBe(201);
      expect(parallelRetry.statusCode).toBe(201);
      const grant = first.json();
      expect(grant).toMatchObject({
        approvalRef: event.eventId,
        status: "ACTIVE",
        replayPolicy: "SINGLE_USE",
        goalId,
        operation,
        scopeDigest: event.scopeDigest,
        targetDigest: event.targetDigest,
        planDigest: event.planDigest,
        authorityRevision,
      });
      expect(parallelRetry.json().approvalRef).toBe(event.eventId);

      const readback = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/authorization?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(readback.statusCode).toBe(200);
      expect(readback.json()).toMatchObject({ approvalRef: event.eventId, status: "ACTIVE", replayPolicy: "SINGLE_USE" });
      const approvedEvents = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(approvedEvents.json().events).toEqual([event]);

      const consumeBody = {
        workspaceId,
        sessionId,
        deviceId,
        goalId,
        operation,
        scopeDigest: event.scopeDigest,
        targetDigest: event.targetDigest,
        planDigest: event.planDigest,
        authorityRevision,
        consumedBy: "companion-consumer",
        consumptionRef: "m2c-consume-1",
      };
      const consumeURL = "/v1/control-capabilities/material-authorizations/" + event.eventId + "/consume";
      const capabilityHeaders = { authorization: "Bearer capability-token-123456", "content-type": "application/json" };
      const [consumeA, consumeB] = await Promise.all([
        app.inject({ method: "POST", url: consumeURL, headers: capabilityHeaders, payload: { ...consumeBody, consumptionRef: "m2c-consume-a" } }),
        app.inject({ method: "POST", url: consumeURL, headers: capabilityHeaders, payload: { ...consumeBody, consumptionRef: "m2c-consume-b" } }),
      ]);
      const successfulConsume = consumeA.statusCode === 200 ? consumeA : consumeB;
      const rejectedConsume = consumeA.statusCode === 409 ? consumeA : consumeB;
      expect(successfulConsume.statusCode).toBe(200);
      expect(rejectedConsume.statusCode).toBe(409);
      expect(successfulConsume.json()).toMatchObject({ approvalRef: event.eventId, status: "CONSUMED" });
      const consumedRef = successfulConsume.json().consumptionRef as string;
      const retry = await app.inject({
        method: "POST",
        url: consumeURL,
        headers: capabilityHeaders,
        payload: { ...consumeBody, consumptionRef: consumedRef },
      });
      expect(retry.statusCode).toBe(200);
      const consumedEvents = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(consumedEvents.json().events).toEqual([]);

      const audit = ledger.rows.filter((row: any) => row.organizationId === organizationId);
      expect(audit.filter((row: any) => row.action === "MATERIAL_AUTHORIZATION_ISSUED")).toHaveLength(1);
      expect(audit.filter((row: any) => row.action === "MATERIAL_AUTHORIZATION_CONSUMED")).toHaveLength(1);
      expect(audit.find((row: any) => row.action === "MATERIAL_AUTHORIZATION_ISSUED").actorUserId).toBe(actorUserId);
    } finally {
      await app.close();
    }
  });

  it("filters other sessions before the bounded inbox page and still blocks a duplicate request", async () => {
    const { app, ledger } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      expect(created.statusCode).toBe(201);
      const event = created.json();
      const template = ledger.rows.find((row: any) => row.resourceId === event.eventId);
      expect(template).toBeDefined();

      // These newer workspace-wide requests must not crowd the owner session's
      // one pending event out of the bounded query before session filtering.
      for (let index = 0; index < 500; index += 1) {
        const otherEventId = randomUUID();
        const createdAt = new Date(template.createdAt.getTime() + index + 1);
        ledger.rows.push({
          ...template,
          id: "other-session-request-" + index,
          resourceId: otherEventId,
          createdAt,
          metadata: {
            ...template.metadata,
            eventId: otherEventId,
            sessionId: randomUUID(),
            deviceId: randomUUID(),
            repositoryId: randomUUID(),
            authorityRevision: authorityRevision + 1,
            createdAt: createdAt.toISOString(),
            expiresAt: new Date(createdAt.getTime() + 5 * 60_000).toISOString(),
          },
        });
      }

      const listed = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().events).toEqual([event]);

      const duplicate = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json()).toEqual({ error: "MATERIAL_OPERATION_ALREADY_PENDING" });
    } finally {
      await app.close();
    }
  });

  it("scopes terminal status lookup to the selected request instead of workspace history", async () => {
    const { app, ledger } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      expect(created.statusCode).toBe(201);
      const event = created.json();
      const cancelled = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/cancel",
        headers,
        payload: { sessionId, deviceId },
      });
      expect(cancelled.statusCode).toBe(200);
      const terminalTemplate = ledger.rows.find((row: any) => row.resourceId === event.eventId && row.action === "MATERIAL_OPERATION_CANCELLED");
      expect(terminalTemplate).toBeDefined();

      // Unrelated terminal events must not truncate the cancellation record
      // for the selected session's request.
      for (let index = 0; index < 1_000; index += 1) {
        const otherEventId = randomUUID();
        const createdAt = new Date(terminalTemplate.createdAt.getTime() + index + 1);
        ledger.rows.push({
          id: "other-session-cancel-" + index,
          organizationId,
          actorUserId,
          action: "MATERIAL_OPERATION_CANCELLED",
          resourceType: "PENDING_MATERIAL_OPERATION",
          resourceId: otherEventId,
          metadata: { eventId: otherEventId, workspaceId, sessionId: randomUUID(), deviceId: randomUUID(), status: "CANCELLED" },
          createdAt,
        });
      }

      const listed = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().events).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("does not let a superseded authority revision block a current request", async () => {
    const { app, ledger, session } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      const stale = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      expect(stale.statusCode).toBe(201);
      session.authorityRevision += 1;

      const listed = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().events).toEqual([]);

      const current = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: { ...requestBody(), authorityRevision: session.authorityRevision },
      });
      expect(current.statusCode).toBe(201);
      expect(current.json().authorityRevision).toBe(session.authorityRevision);
      expect(ledger.rows.filter((row: any) => row.action === "MATERIAL_OPERATION_REQUESTED")).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it("rejects non-owner issuance and does not create a Cloud event", async () => {
    const { app, ledger } = makeContext("workspace_admin");
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers: { authorization: "Bearer " + accessToken },
        payload: requestBody(),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "MATERIAL_OPERATION_OWNER_REQUIRED" });
      expect(ledger.rows).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("rejects a valid owner token from another tenant before creating an event", async () => {
    const otherOrganizationId = "99999999-9999-4999-8999-999999999999";
    const { app, ledger } = makeContext("workspace_owner", otherOrganizationId);
    const accessToken = await issueNativeApiTestBearer(otherOrganizationId, actorUserId, { membershipId });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers: { authorization: "Bearer " + accessToken },
        payload: requestBody(),
      });
      expect(response.statusCode).toBe(401);
      expect(ledger.rows).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("does not let the generic owner inbox issue the special Writer recovery grant", async () => {
    const { app, ledger } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers: { authorization: "Bearer " + accessToken },
        payload: { ...requestBody(), operation: "WRITER_RECOVERY_STAGE_2" },
      });
      expect(response.statusCode).toBe(400);
      expect(ledger.rows).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("cancels a pending event without issuing an authorization", async () => {
    const { app, ledger } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      const event = created.json();
      const cancelled = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/cancel",
        headers,
        payload: { sessionId, deviceId },
      });
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json()).toEqual({ eventId: event.eventId, status: "CANCELLED" });
      const listed = await app.inject({
        method: "GET",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events?sessionId=" + sessionId + "&deviceId=" + deviceId,
        headers,
      });
      expect(listed.json().events).toEqual([]);
      expect(ledger.rows.some((row: any) => row.action === "MATERIAL_AUTHORIZATION_ISSUED")).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("revokes an issued grant through the same owner and event scope", async () => {
    const { app, ledger } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      const event = created.json();
      const approvalBody = {
        ...requestBody(),
        scopeDigest: event.scopeDigest,
        targetDigest: event.targetDigest,
        planDigest: event.planDigest,
        confirmed: true,
      };
      const approved = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/approve",
        headers,
        payload: approvalBody,
      });
      expect(approved.statusCode).toBe(201);

      const revoked = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/revoke",
        headers,
        payload: { sessionId, deviceId, reason: "owner cancelled before execution" },
      });
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json()).toMatchObject({ approvalRef: event.eventId, status: "REVOKED", revokedBy: actorUserId });

      const consume = await app.inject({
        method: "POST",
        url: "/v1/control-capabilities/material-authorizations/" + event.eventId + "/consume",
        headers: { authorization: "Bearer capability-token-123456", "content-type": "application/json" },
        payload: {
          workspaceId,
          sessionId,
          deviceId,
          goalId,
          operation,
          scopeDigest: event.scopeDigest,
          targetDigest: event.targetDigest,
          planDigest: event.planDigest,
          authorityRevision,
          consumedBy: "companion-consumer",
          consumptionRef: "revoke-test-consume",
        },
      });
      expect(consume.statusCode).toBe(409);
      expect(ledger.rows.filter((row: any) => row.action === "MATERIAL_AUTHORIZATION_REVOKED")).toHaveLength(1);
      expect(ledger.rows.find((row: any) => row.action === "MATERIAL_AUTHORIZATION_REVOKED").actorUserId).toBe(actorUserId);
    } finally {
      await app.close();
    }
  });

  it("serializes approve against cancel so the event cannot become both terminal states", async () => {
    const { app, ledger } = makeContext();
    const accessToken = await issueNativeApiTestBearer(organizationId, actorUserId, { membershipId });
    const headers = { authorization: "Bearer " + accessToken };
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events",
        headers,
        payload: requestBody(),
      });
      const event = created.json();
      const approval = {
        ...requestBody(),
        scopeDigest: event.scopeDigest,
        targetDigest: event.targetDigest,
        planDigest: event.planDigest,
        confirmed: true,
      };
      const [approveResult, cancelResult] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/approve",
          headers,
          payload: approval,
        }),
        app.inject({
          method: "POST",
          url: "/v1/admin/workspaces/" + workspaceId + "/material-operation-events/" + event.eventId + "/cancel",
          headers,
          payload: { sessionId, deviceId },
        }),
      ]);
      expect([201, 409]).toContain(approveResult.statusCode);
      expect([200, 409]).toContain(cancelResult.statusCode);
      expect(approveResult.statusCode === 201 || cancelResult.statusCode === 200).toBe(true);
      const approved = ledger.rows.filter((row: any) => row.resourceId === event.eventId && row.action === "MATERIAL_OPERATION_APPROVED");
      const cancelled = ledger.rows.filter((row: any) => row.resourceId === event.eventId && row.action === "MATERIAL_OPERATION_CANCELLED");
      expect(approved.length + cancelled.length).toBe(1);
    } finally {
      await app.close();
    }
  });
});
