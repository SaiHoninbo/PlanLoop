import { describe, expect, it, vi } from "vitest";
import {
  createApprovedDeploymentIdentityV1,
  createRuntimeDeploymentIdentityV1,
  type DeploymentIdentityV1,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import {
  APPROVED_DEPLOYMENT_IDENTITY_ACTION,
  PrismaApprovedDeploymentIdentityStore,
} from "../src/approvedDeploymentIdentityService.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer, NATIVE_API_TEST_USER_ID, NATIVE_API_TEST_MEMBERSHIP_ID } from "./helpers/nativeApiAuthFixture.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const otherWorkspaceId = "00000000-0000-4000-8000-000000000009";
const digest = (value: string) => value.repeat(64);
const identity: DeploymentIdentityV1 = {
  providerId: "RAILWAY",
  projectId: "railway-project-1",
  projectName: "PlanLoop-Cloud",
  environmentId: "railway-production-1",
  environmentName: "production",
  serviceId: "railway-cloud-1",
  serviceName: "planloop-cloud",
  deploymentId: "railway-deployment-1",
  commitSha: "e90ca3d320ba25e851a30f370f54d99f7cb803b3",
  branch: "main",
};

function approvalInput(overrides: Record<string, unknown> = {}) {
  return {
    organizationId,
    workspaceId,
    approvedByUserId: NATIVE_API_TEST_USER_ID,
    identity,
    sourceCustodyRecordDigest: digest("b"),
    approvedAt: "2026-10-09T00:00:00.000Z",
    ...overrides,
  };
}

function memoryPrisma() {
  const events: any[] = [];
  const rows: any[] = [];
  const db: any = {};
  db.$transaction = async (callback: (tx: any) => Promise<unknown>) => callback(db);
  db.auditEvent = {
    create: async ({ data }: any) => {
      events.push(data);
      return data;
    },
  };
  db.approvedDeploymentIdentity = {
    findFirst: async ({ where }: any) => {
      const row = rows.find((candidate) => candidate.organizationId === where.organizationId
        && candidate.workspaceId === where.workspaceId
        && candidate.identityDigest === where.identityDigest
        && candidate.sourceCustodyRecordDigest === where.sourceCustodyRecordDigest);
      return row ? { ...row, auditEvent: events.find((event) => event.id === row.auditEventId) } : null;
    },
    create: async ({ data }: any) => {
      const row = { ...data, createdAt: new Date(data.approvedAt), auditEvent: events.find((event) => event.id === data.auditEventId) };
      rows.push(row);
      return row;
    },
    findMany: async ({ where }: any) => rows
      .filter((row) => row.organizationId === where.organizationId
        && row.workspaceId === where.workspaceId
        && row.serviceName === where.serviceName
        && (where.environmentName === undefined || row.environmentName === where.environmentName))
      .map((row) => ({ ...row, auditEvent: events.find((event) => event.id === row.auditEventId) })),
  };
  return { db, events, rows };
}

describe("approved deployment identity persistence", () => {
  it("appends one immutable approval, reuses exact retries, and keeps workspace scope separate", async () => {
    const { db, events, rows } = memoryPrisma();
    const store = new PrismaApprovedDeploymentIdentityStore(db);
    const first = await store.approve(approvalInput());
    const retry = await store.approve(approvalInput());
    expect(retry).toEqual(first);
    expect(rows).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe(APPROVED_DEPLOYMENT_IDENTITY_ACTION);
    expect(await store.read(organizationId, workspaceId)).toEqual(first);
    expect(await store.read(organizationId, otherWorkspaceId)).toBeNull();

    const otherScope = await store.approve(approvalInput({ workspaceId: otherWorkspaceId }));
    expect(otherScope.workspaceId).toBe(otherWorkspaceId);
    expect(rows).toHaveLength(2);
  });

  it("keeps production and staging deployment approvals independently addressable", async () => {
    const { db, events, rows } = memoryPrisma();
    const store = new PrismaApprovedDeploymentIdentityStore(db);
    const production = await store.approve(approvalInput());
    const stagingIdentity = {
      ...identity,
      environmentId: "railway-staging-1",
      environmentName: "staging",
      serviceName: "PlanLoop",
      deploymentId: "railway-staging-deployment-1",
      branch: "codex/planloop-capability-staging-20261022",
    };
    const staging = await store.approve(approvalInput({ identity: stagingIdentity }));

    expect(rows).toHaveLength(2);
    expect(await store.read(organizationId, workspaceId, "production")).toEqual(production);
    expect(await store.read(organizationId, workspaceId, "staging")).toEqual(staging);
    expect(events.map(event => event.resourceId)).toEqual([
      `planloop-cloud:production:${workspaceId}`,
      `planloop-cloud:staging:${workspaceId}`,
    ]);
  });
});

describe("approved deployment identity Cloud authority boundary", () => {
  it("allows only workspace administrators with complete matching custody and reports exact identity match", async () => {
    const custody = {
      read: vi.fn(async (query: any) => query.organizationId === organizationId
        && query.deploymentId === identity.deploymentId
        && query.sourceCommit === identity.commitSha
        ? {
            organizationId,
            deploymentId: identity.deploymentId,
            environment: "production",
            service: "planloop-cloud",
            sourceCommit: identity.commitSha,
            sourceTree: "a".repeat(40),
            classification: "COMPLETE",
            recordDigest: digest("c"),
          }
        : null),
    };
    let approval: any = null;
    const approvedStore = {
      approve: vi.fn(async (input: any) => {
        approval = createApprovedDeploymentIdentityV1({
          approvalId: "00000000-0000-4000-8000-000000000010",
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          approvedByUserId: input.approvedByUserId,
          approvedAt: "2026-10-09T00:00:00.000Z",
          identity: input.identity,
          sourceCustodyRecordDigest: input.sourceCustodyRecordDigest,
        });
        return approval;
      }),
      read: vi.fn(async (org: string, workspace: string) => org === organizationId && workspace === workspaceId ? approval : null),
    };
    const freshWorkspaceResolution = {
      identityResolution: "NEW_ONLY",
      userId: NATIVE_API_TEST_USER_ID,
      truncated: false,
      workspaces: [{ organizationId, workspaceId, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, role: "workspace_admin", status: "ACTIVE", displayName: "PlanLoop" }],
    };
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(organizationId),
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      cloudAdministrationPrisma: { user: { findUnique: async ({ where }: any) => where.id === NATIVE_API_TEST_USER_ID ? { id: NATIVE_API_TEST_USER_ID, active: true } : null } } as any,
      resolveFreshSessionWorkspaces: async () => freshWorkspaceResolution as any,
      resolveMembership: async (_identity: any, requestedWorkspaceId: string) => ({ membershipActive: requestedWorkspaceId === workspaceId, role: "workspace_admin", membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, userId: NATIVE_API_TEST_USER_ID }),
      deploymentCustody: custody as any,
      approvedDeploymentIdentity: approvedStore as any,
      runtimeBuildIdentity: { schema: "planloop.runtime-build-identity", version: 1, status: "PROVEN", commitSha: identity.commitSha, branch: identity.branch },
      runtimeDeploymentIdentity: createRuntimeDeploymentIdentityV1(identity),
    });
    const authorization = `Bearer ${await issueNativeApiTestBearer(organizationId)}`;
    try {
      const accepted = await app.inject({
        method: "POST",
        url: "/v1/admin/runtime/approved-deployment-identity",
        headers: { authorization },
        payload: { workspaceId, identity },
      });
      expect(accepted.statusCode).toBe(201);
      expect(custody.read).toHaveBeenCalledOnce();
      expect(approvedStore.approve).toHaveBeenCalledOnce();

      const readback = await app.inject({ method: "GET", url: `/v1/admin/runtime/readback?workspaceId=${workspaceId}`, headers: { authorization } });
      expect(readback.statusCode).toBe(200);
      expect(readback.json()).toMatchObject({ identityMatchStatus: "MATCH", actualIdentity: { status: "PROVEN" }, approvedDeploymentIdentity: { workspaceId } });

      const otherWorkspaceReadback = await app.inject({ method: "GET", url: `/v1/admin/runtime/readback?workspaceId=${otherWorkspaceId}`, headers: { authorization } });
      expect(otherWorkspaceReadback.statusCode).toBe(403);
      expect(approvedStore.read).toHaveBeenCalledWith(organizationId, workspaceId, "production");
    } finally {
      await app.close();
    }
  });

  it("approves a canonical Staging deployment from its matching Staging runtime and reads that environment back", async () => {
    const stagingIdentity: DeploymentIdentityV1 = {
      ...identity,
      environmentId: "railway-staging-1",
      environmentName: "staging",
      serviceName: "PlanLoop",
      deploymentId: "railway-staging-deployment-1",
      branch: "codex/planloop-capability-staging-20261022",
    };
    const custody = {
      read: vi.fn(async (query: any) => query.organizationId === organizationId
        && query.deploymentId === stagingIdentity.deploymentId
        && query.sourceCommit === stagingIdentity.commitSha
        ? {
            organizationId,
            deploymentId: stagingIdentity.deploymentId,
            environment: "staging",
            service: "PlanLoop",
            sourceCommit: stagingIdentity.commitSha,
            sourceTree: "a".repeat(40),
            classification: "COMPLETE",
            recordDigest: digest("d"),
          }
        : null),
    };
    let approval: any = null;
    const approvedStore = {
      approve: vi.fn(async (input: any) => {
        approval = createApprovedDeploymentIdentityV1({
          approvalId: "00000000-0000-4000-8000-000000000011",
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          approvedByUserId: input.approvedByUserId,
          approvedAt: "2026-10-09T00:00:00.000Z",
          identity: input.identity,
          sourceCustodyRecordDigest: input.sourceCustodyRecordDigest,
        });
        return approval;
      }),
      read: vi.fn(async (org: string, workspace: string, environmentName?: string) =>
        org === organizationId && workspace === workspaceId && environmentName === "staging" ? approval : null),
    };
    const freshWorkspaceResolution = {
      identityResolution: "NEW_ONLY",
      userId: NATIVE_API_TEST_USER_ID,
      truncated: false,
      workspaces: [{ organizationId, workspaceId, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, role: "workspace_admin", status: "ACTIVE", displayName: "PlanLoop Staging" }],
    };
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(organizationId),
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      cloudAdministrationPrisma: { user: { findUnique: async ({ where }: any) => where.id === NATIVE_API_TEST_USER_ID ? { id: NATIVE_API_TEST_USER_ID, active: true } : null } } as any,
      resolveFreshSessionWorkspaces: async () => freshWorkspaceResolution as any,
      resolveMembership: async (_identity: any, requestedWorkspaceId: string) => ({ membershipActive: requestedWorkspaceId === workspaceId, role: "workspace_admin", membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, userId: NATIVE_API_TEST_USER_ID }),
      deploymentCustody: custody as any,
      approvedDeploymentIdentity: approvedStore as any,
      runtimeBuildIdentity: { schema: "planloop.runtime-build-identity", version: 1, status: "PROVEN", commitSha: stagingIdentity.commitSha, branch: stagingIdentity.branch },
      runtimeDeploymentIdentity: createRuntimeDeploymentIdentityV1(stagingIdentity),
    });
    const authorization = `Bearer ${await issueNativeApiTestBearer(organizationId)}`;
    try {
      const accepted = await app.inject({
        method: "POST",
        url: "/v1/admin/runtime/approved-deployment-identity",
        headers: { authorization },
        payload: { workspaceId, identity: stagingIdentity },
      });
      expect(accepted.statusCode).toBe(201);
      expect(custody.read).toHaveBeenCalledWith({ organizationId, deploymentId: stagingIdentity.deploymentId, sourceCommit: stagingIdentity.commitSha });
      expect(approvedStore.approve).toHaveBeenCalledOnce();

      const readback = await app.inject({ method: "GET", url: `/v1/admin/runtime/readback?workspaceId=${workspaceId}`, headers: { authorization } });
      expect(readback.statusCode).toBe(200);
      expect(readback.json()).toMatchObject({ identityMatchStatus: "MATCH", actualIdentity: { status: "PROVEN", identity: { environmentName: "staging" } }, approvedDeploymentIdentity: { workspaceId } });
      expect(approvedStore.read).toHaveBeenCalledWith(organizationId, workspaceId, "staging");
    } finally {
      await app.close();
    }
  });

  it("rejects non-admin scope, incomplete custody, and reports MISMATCH for different actual identity", async () => {
    const custody = { read: vi.fn(async () => ({ classification: "PARTIAL" })) };
    const approvedStore = { approve: vi.fn(), read: vi.fn(async () => createApprovedDeploymentIdentityV1({
      approvalId: "00000000-0000-4000-8000-000000000010",
      organizationId,
      workspaceId,
      approvedByUserId: NATIVE_API_TEST_USER_ID,
      approvedAt: "2026-10-09T00:00:00.000Z",
      identity,
      sourceCustodyRecordDigest: digest("b"),
    })) };
    let adminRole: string = "workspace_admin";
    const freshWorkspaceResolution = {
      identityResolution: "NEW_ONLY",
      userId: NATIVE_API_TEST_USER_ID,
      truncated: false,
      workspaces: [{ organizationId, workspaceId, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, get role() { return adminRole; }, status: "ACTIVE", displayName: "PlanLoop" }],
    };
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(organizationId),
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      cloudAdministrationPrisma: { user: { findUnique: async () => ({ id: NATIVE_API_TEST_USER_ID, active: true }) } } as any,
      resolveFreshSessionWorkspaces: async () => freshWorkspaceResolution as any,
      resolveMembership: async () => ({ membershipActive: true, role: adminRole, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, userId: NATIVE_API_TEST_USER_ID }),
      deploymentCustody: custody as any,
      approvedDeploymentIdentity: approvedStore as any,
      runtimeBuildIdentity: { schema: "planloop.runtime-build-identity", version: 1, status: "PROVEN", commitSha: identity.commitSha, branch: identity.branch },
      runtimeDeploymentIdentity: createRuntimeDeploymentIdentityV1({ ...identity, deploymentId: "different-deployment" }),
    });
    const authorization = `Bearer ${await issueNativeApiTestBearer(organizationId)}`;
    try {
      adminRole = "workspace_viewer";
      const nonAdmin = await app.inject({ method: "POST", url: "/v1/admin/runtime/approved-deployment-identity", headers: { authorization }, payload: { workspaceId, identity } });
      expect(nonAdmin.statusCode).toBe(403);
      expect(approvedStore.approve).not.toHaveBeenCalled();

      adminRole = "workspace_admin";
      const incomplete = await app.inject({ method: "POST", url: "/v1/admin/runtime/approved-deployment-identity", headers: { authorization }, payload: { workspaceId, identity } });
      expect(incomplete.statusCode).toBe(409);
      expect(approvedStore.approve).not.toHaveBeenCalled();

      const stagingIdentity = { ...identity, environmentId: "railway-staging-1", environmentName: "staging", deploymentId: "railway-staging-deployment-1" };
      const crossEnvironment = await app.inject({ method: "POST", url: "/v1/admin/runtime/approved-deployment-identity", headers: { authorization }, payload: { workspaceId, identity: stagingIdentity } });
      expect(crossEnvironment.statusCode).toBe(409);
      expect(crossEnvironment.json()).toEqual({ error: "APPROVED_DEPLOYMENT_IDENTITY_ENVIRONMENT_MISMATCH" });
      expect(custody.read).toHaveBeenCalledOnce();

      const mismatch = await app.inject({ method: "GET", url: `/v1/admin/runtime/readback?workspaceId=${workspaceId}`, headers: { authorization } });
      expect(mismatch.statusCode).toBe(200);
      expect(mismatch.json()).toMatchObject({ identityMatchStatus: "MISMATCH" });
    } finally {
      await app.close();
    }
  });
});
