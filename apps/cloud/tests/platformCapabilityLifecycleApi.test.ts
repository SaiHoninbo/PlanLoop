import { afterEach, describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { PlatformCapabilityLifecycleService } from "../src/platformCapabilityLifecycleService.js";
import { RailwayDeploymentIdentityResolutionError } from "../src/railwayDeploymentIdentityResolver.js";
import { createDeploymentIdentityV1, createDeploymentTargetBindingsV1, createRuntimeDeploymentIdentityV1, deploymentIdentityV1Digest } from "@planloop/shared-contracts";
import {
  createNativeApiTestRuntime,
  issueNativeApiTestBearer,
  NATIVE_API_TEST_MEMBERSHIP_ID,
  NATIVE_API_TEST_USER_ID,
} from "./helpers/nativeApiAuthFixture.js";

const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const DEPLOYMENT_TARGET_BINDINGS = createDeploymentTargetBindingsV1({
  CLOUD: {
    target: "CLOUD", providerId: "RAILWAY", projectId: "33333333-3333-4333-8333-333333333333",
    projectName: "PlanLoop Production", environmentId: "44444444-4444-4444-8444-444444444444",
    environmentName: "production", serviceId: "55555555-5555-4555-8555-555555555555",
    serviceName: "planloop-cloud", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
  NATIVE_MCP: {
    target: "NATIVE_MCP", providerId: "RAILWAY", projectId: "33333333-3333-4333-8333-333333333333",
    projectName: "PlanLoop Production", environmentId: "44444444-4444-4444-8444-444444444444",
    environmentName: "production", serviceId: "66666666-6666-4666-8666-666666666666",
    serviceName: "planloop-cloud-native-mcp", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
});

describe("platform capability catalog authorization", () => {
  const apps: Array<Awaited<ReturnType<typeof buildCloudApp>>> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map(app => app.close(() => undefined)));
  });

  async function createApp(role: string, options: {
    catalogEntries?: readonly any[];
    enabledCapabilityIds?: readonly string[];
    policyStoreAvailable?: boolean;
    latestCustodyByTarget?: Partial<Record<"CLOUD" | "NATIVE_MCP", any>>;
    approvalByTarget?: Partial<Record<"CLOUD" | "NATIVE_MCP", any>>;
    resolveCurrentDeploymentIdentity?: (input: { binding: any }) => Promise<any | null>;
    runtimeDeploymentIdentity?: unknown;
  } = {}) {
    const token = await issueNativeApiTestBearer(ORGANIZATION_ID);
    const refreshCalls: unknown[] = [];
    const publishCalls: unknown[] = [];
    const withdrawCalls: unknown[] = [];
    const custodyReads: unknown[] = [];
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: createNativeApiTestRuntime(ORGANIZATION_ID),
      cloudAdministrationPrisma: {
        user: { findUnique: async () => ({ id: NATIVE_API_TEST_USER_ID, active: true }) },
      } as any,
      resolveFreshSessionWorkspaces: async () => ({
        identityResolution: "NEW_ONLY",
        userId: NATIVE_API_TEST_USER_ID,
        truncated: false,
        workspaces: [{
          organizationId: ORGANIZATION_ID,
          workspaceId: WORKSPACE_ID,
          membershipId: NATIVE_API_TEST_MEMBERSHIP_ID,
          role,
          status: "ACTIVE",
          displayName: "PlanLoop",
        }],
      }),
      resolveMembership: async () => ({ membershipActive: true, role, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, userId: NATIVE_API_TEST_USER_ID }),
      controlPlaneStore: options.policyStoreAvailable === false ? undefined : {
        readWorkspaceCapabilityPolicy: async (organizationId: string, workspaceId: string) => ({
          organizationId,
          workspaceId,
          revision: 1,
          overrides: (options.enabledCapabilityIds ?? []).map(capabilityId => ({ capabilityId, effect: "ALLOW" })),
        }),
      } as any,
      platformCapabilityLifecycle: {
        readCatalogGraph: async () => {
          const entries = options.catalogEntries ?? [];
          return {
            graph: { contractVersion: 1, revision: 1, capabilities: entries.map(entry => entry.capability) },
            entries,
          };
        },
        refreshRuntimeEvidenceFromTrustedSources: async (input: unknown) => {
          refreshCalls.push(input);
          return { capabilityId: "LOCAL_REPO_READONLY", runtimeId: "planloop-mcp", recordDigest: "a".repeat(64) };
        },
        publish: async (input: unknown) => {
          publishCalls.push(input);
          return { capability: { capabilityId: "LOCAL_REPO_READONLY", status: "PUBLISHED" }, readiness: { status: "READY" } };
        },
        withdraw: async (input: unknown) => {
          withdrawCalls.push(input);
          return { capabilityId: "LOCAL_REPO_READONLY", status: "WITHDRAWN" };
        },
      } as unknown as PlatformCapabilityLifecycleService,
      approvedDeploymentIdentity: {
        read: async (_organizationId: string, _workspaceId: string, target: "CLOUD" | "NATIVE_MCP") => options.approvalByTarget?.[target] ?? null,
      } as any,
      deploymentCustody: {
        readLatestTarget: async (query: { target: "CLOUD" | "NATIVE_MCP"; serviceId: string }) => {
          custodyReads.push(query);
          return options.latestCustodyByTarget?.[query.target] ?? null;
        },
      } as any,
      deploymentTargetBindings: DEPLOYMENT_TARGET_BINDINGS,
      resolveCurrentDeploymentIdentity: options.resolveCurrentDeploymentIdentity,
      runtimeDeploymentIdentity: options.runtimeDeploymentIdentity,
    });
    apps.push(app);
    return { app, token, refreshCalls, publishCalls, withdrawCalls, custodyReads };
  }

  it("reads target-specific current custody and approval for each production service", async () => {
    const cloudIdentity = createDeploymentIdentityV1({
      ...DEPLOYMENT_TARGET_BINDINGS.CLOUD,
      deploymentId: "77777777-7777-4777-8777-777777777777",
      commitSha: "a".repeat(40),
      sourceTree: "b".repeat(40),
    }, DEPLOYMENT_TARGET_BINDINGS.CLOUD);
    const nativeIdentity = createDeploymentIdentityV1({
      ...DEPLOYMENT_TARGET_BINDINGS.NATIVE_MCP,
      deploymentId: "88888888-8888-4888-8888-888888888888",
      commitSha: "c".repeat(40),
      sourceTree: "d".repeat(40),
    }, DEPLOYMENT_TARGET_BINDINGS.NATIVE_MCP);
    const runtimeIdentity = createRuntimeDeploymentIdentityV1("CLOUD", cloudIdentity, DEPLOYMENT_TARGET_BINDINGS.CLOUD);
    const cloudCustody = { recordDigest: "a".repeat(64), targetIdentity: cloudIdentity, trustEvidence: {} };
    const nativeCustody = { recordDigest: "b".repeat(64), targetIdentity: nativeIdentity, trustEvidence: {} };
    const cloudApproval = { status: "APPROVED", target: "CLOUD", identityDigest: deploymentIdentityV1Digest(cloudIdentity), sourceCustodyRecordDigest: cloudCustody.recordDigest };
    const { app, token, custodyReads } = await createApp("platform_operator", {
      latestCustodyByTarget: { CLOUD: cloudCustody, NATIVE_MCP: nativeCustody },
      approvalByTarget: { CLOUD: cloudApproval },
      resolveCurrentDeploymentIdentity: async ({ binding }) => binding.target === "CLOUD" ? cloudIdentity : nativeIdentity,
      runtimeDeploymentIdentity: runtimeIdentity,
    });

    const cloud = await app.inject({
      method: "GET",
      url: `/v1/platform/deployment-identities/CLOUD?workspaceId=${WORKSPACE_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const native = await app.inject({
      method: "GET",
      url: `/v1/platform/deployment-identities/NATIVE_MCP?workspaceId=${WORKSPACE_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });

    expect(cloud.statusCode).toBe(200);
    expect(cloud.json()).toMatchObject({ target: "CLOUD", approval: cloudApproval, latestCustody: cloudCustody, latestIdentityDigest: deploymentIdentityV1Digest(cloudIdentity), liveIdentityStatus: "MATCH" });
    expect(native.statusCode).toBe(200);
    expect(native.json()).toMatchObject({ target: "NATIVE_MCP", approval: null, latestCustody: nativeCustody, latestIdentityDigest: deploymentIdentityV1Digest(nativeIdentity), liveIdentityStatus: "MATCH" });
    expect(custodyReads).toEqual([
      { organizationId: ORGANIZATION_ID, target: "CLOUD", serviceId: DEPLOYMENT_TARGET_BINDINGS.CLOUD.serviceId },
      { organizationId: ORGANIZATION_ID, target: "NATIVE_MCP", serviceId: DEPLOYMENT_TARGET_BINDINGS.NATIVE_MCP.serviceId },
    ]);
  });

  it("reports a Railway read outage separately from a live identity mismatch", async () => {
    const cloudIdentity = createDeploymentIdentityV1({
      ...DEPLOYMENT_TARGET_BINDINGS.CLOUD,
      deploymentId: "99999999-9999-4999-8999-999999999999",
      commitSha: "a".repeat(40),
      sourceTree: "b".repeat(40),
    }, DEPLOYMENT_TARGET_BINDINGS.CLOUD);
    const custody = { recordDigest: "a".repeat(64), targetIdentity: cloudIdentity, trustEvidence: {} };
    const unavailable = await createApp("platform_operator", {
      latestCustodyByTarget: { CLOUD: custody },
      resolveCurrentDeploymentIdentity: async () => { throw new RailwayDeploymentIdentityResolutionError("UNAVAILABLE"); },
    });
    const unavailableResponse = await unavailable.app.inject({
      method: "GET",
      url: `/v1/platform/deployment-identities/CLOUD?workspaceId=${WORKSPACE_ID}`,
      headers: { authorization: `Bearer ${unavailable.token}` },
    });
    expect(unavailableResponse.statusCode).toBe(200);
    expect(unavailableResponse.json().liveIdentityStatus).toBe("UNAVAILABLE");

    const mismatch = await createApp("platform_operator", {
      latestCustodyByTarget: { CLOUD: custody },
      resolveCurrentDeploymentIdentity: async () => null,
    });
    const mismatchResponse = await mismatch.app.inject({
      method: "GET",
      url: `/v1/platform/deployment-identities/CLOUD?workspaceId=${WORKSPACE_ID}`,
      headers: { authorization: `Bearer ${mismatch.token}` },
    });
    expect(mismatchResponse.statusCode).toBe(200);
    expect(mismatchResponse.json().liveIdentityStatus).toBe("MISMATCH");
  });

  it("allows the exact active platform operator to inspect the platform catalog", async () => {
    const { app, token } = await createApp("platform_operator");
    const response = await app.inject({
      method: "GET",
      url: "/v1/platform/capabilities",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ contractVersion: 1, revision: 1, capabilities: [] });
  });

  it("does not grant platform ownership from a workspace administrator role", async () => {
    const { app, token } = await createApp("workspace_admin");
    const response = await app.inject({
      method: "GET",
      url: "/v1/platform/capabilities",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "PLATFORM_OWNER_REQUIRED" });
  });

  it("shows workspace admins the catalog and limits members to enabled selectable publications", async () => {
    const catalogEntries = [
      {
        capability: { capabilityId: "LOCAL_REPO_READONLY", parentCapabilityId: null, categoryId: "repository", displayName: "Repository read", summary: "Read files", status: "PUBLISHED", integrations: [{ runtimeId: "planloop-mcp", sourceCommit: "a".repeat(40), integrationDigest: "b".repeat(64) }] },
        selectable: true,
        publicationReadiness: { canPublish: true, blockers: [] },
      },
      {
        capability: { capabilityId: "LOCAL_SOURCE_WRITE", parentCapabilityId: null, categoryId: "repository", displayName: "Source write", summary: "Write files", status: "PUBLISHED", integrations: [{ runtimeId: "codex-companion", sourceCommit: "c".repeat(40), integrationDigest: "d".repeat(64) }] },
        selectable: false,
        publicationReadiness: { canPublish: false, blockers: [{ code: "RUNTIME_EVIDENCE_REQUIRED" }] },
      },
      {
        capability: { capabilityId: "NEW_CAPABILITY", parentCapabilityId: null, categoryId: "new", displayName: "Candidate", summary: "Not published", status: "CANDIDATE", integrations: [] },
        selectable: false,
        publicationReadiness: { canPublish: false, blockers: [{ code: "RUNTIME_OPERATION_NOT_MAPPED" }] },
      },
    ];

    const administrator = await createApp("workspace_admin", { catalogEntries, enabledCapabilityIds: ["LOCAL_REPO_READONLY"] });
    const adminResponse = await administrator.app.inject({
      method: "GET",
      url: `/v1/workspaces/${WORKSPACE_ID}/capabilities`,
      headers: { authorization: `Bearer ${administrator.token}` },
    });
    expect(adminResponse.statusCode).toBe(200);
    expect(adminResponse.json().capabilities).toHaveLength(3);
    expect(adminResponse.json().capabilities[2]).toHaveProperty("publicationReadiness");

    const member = await createApp("workspace_member", { catalogEntries, enabledCapabilityIds: ["LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE"] });
    const memberResponse = await member.app.inject({
      method: "GET",
      url: `/v1/workspaces/${WORKSPACE_ID}/capabilities`,
      headers: { authorization: `Bearer ${member.token}` },
    });
    expect(memberResponse.statusCode).toBe(200);
    expect(memberResponse.json().capabilities).toHaveLength(1);
    expect(memberResponse.json().capabilities[0]).toMatchObject({
      capabilityId: "LOCAL_REPO_READONLY",
      status: "PUBLISHED",
      selectable: true,
      workspaceEnabled: true,
    });
    expect(memberResponse.json().capabilities[0]).not.toHaveProperty("publicationReadiness");
  });

  it("fails closed for member capability views when workspace policy is unavailable", async () => {
    const member = await createApp("workspace_member", { policyStoreAvailable: false });
    const response = await member.app.inject({
      method: "GET",
      url: `/v1/workspaces/${WORKSPACE_ID}/capabilities`,
      headers: { authorization: `Bearer ${member.token}` },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
  });

  it("refreshes evidence from server-owned sources using only record selectors", async () => {
    const { app, token, refreshCalls } = await createApp("platform_operator");
    const response = await app.inject({
      method: "POST",
      url: "/v1/platform/capabilities/LOCAL_REPO_READONLY/runtime-evidence/refresh",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        workspaceId: WORKSPACE_ID,
        jobId: "33333333-3333-4333-8333-333333333333",
        executionRunId: "44444444-4444-4444-8444-444444444444",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ capabilityId: "LOCAL_REPO_READONLY", runtimeId: "planloop-mcp", recordDigest: "a".repeat(64) });
    expect(refreshCalls).toEqual([{
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "LOCAL_REPO_READONLY",
      jobId: "33333333-3333-4333-8333-333333333333",
      executionRunId: "44444444-4444-4444-8444-444444444444",
    }]);
  });

  it("rejects caller-supplied evidence fields instead of forwarding them to the producer", async () => {
    const { app, token, refreshCalls } = await createApp("platform_operator");
    const response = await app.inject({
      method: "POST",
      url: "/v1/platform/capabilities/LOCAL_REPO_READONLY/runtime-evidence/refresh",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        workspaceId: WORKSPACE_ID,
        jobId: "33333333-3333-4333-8333-333333333333",
        executionRunId: "44444444-4444-4444-8444-444444444444",
        evidence: { source: "CLOUD_AUTHORITATIVE", verification: { status: "PASS" } },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(refreshCalls).toHaveLength(0);
  });

  it("allows only the active platform owner to publish and withdraw a capability", async () => {
    const owner = await createApp("platform_operator");
    const publish = await owner.app.inject({
      method: "POST",
      url: "/v1/platform/capabilities/LOCAL_REPO_READONLY/publish",
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { expectedRevision: 4 },
    });
    const withdraw = await owner.app.inject({
      method: "POST",
      url: "/v1/platform/capabilities/LOCAL_REPO_READONLY/withdraw",
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { expectedRevision: 5 },
    });

    expect(publish.statusCode).toBe(201);
    expect(publish.json()).toMatchObject({ capability: { capabilityId: "LOCAL_REPO_READONLY", status: "PUBLISHED" } });
    expect(withdraw.statusCode).toBe(200);
    expect(withdraw.json()).toEqual({ capabilityId: "LOCAL_REPO_READONLY", status: "WITHDRAWN" });
    expect(owner.publishCalls).toEqual([{ capabilityId: "LOCAL_REPO_READONLY", expectedRevision: 4, actorUserId: NATIVE_API_TEST_USER_ID }]);
    expect(owner.withdrawCalls).toEqual([{ capabilityId: "LOCAL_REPO_READONLY", expectedRevision: 5, actorUserId: NATIVE_API_TEST_USER_ID }]);

    const administrator = await createApp("workspace_admin");
    const deniedPublish = await administrator.app.inject({
      method: "POST",
      url: "/v1/platform/capabilities/LOCAL_REPO_READONLY/publish",
      headers: { authorization: `Bearer ${administrator.token}` },
      payload: { expectedRevision: 4 },
    });
    const deniedWithdraw = await administrator.app.inject({
      method: "POST",
      url: "/v1/platform/capabilities/LOCAL_REPO_READONLY/withdraw",
      headers: { authorization: `Bearer ${administrator.token}` },
      payload: { expectedRevision: 5 },
    });

    expect(deniedPublish.statusCode).toBe(403);
    expect(deniedWithdraw.statusCode).toBe(403);
    expect(administrator.publishCalls).toHaveLength(0);
    expect(administrator.withdrawCalls).toHaveLength(0);
  });
});
