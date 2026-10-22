import { afterEach, describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { PlatformCapabilityLifecycleService } from "../src/platformCapabilityLifecycleService.js";
import {
  createNativeApiTestRuntime,
  issueNativeApiTestBearer,
  NATIVE_API_TEST_MEMBERSHIP_ID,
  NATIVE_API_TEST_USER_ID,
} from "./helpers/nativeApiAuthFixture.js";

const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";

describe("platform capability catalog authorization", () => {
  const apps: Array<Awaited<ReturnType<typeof buildCloudApp>>> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map(app => app.close(() => undefined)));
  });

  async function createApp(role: string, options: {
    catalogEntries?: readonly any[];
    enabledCapabilityIds?: readonly string[];
    policyStoreAvailable?: boolean;
  } = {}) {
    const token = await issueNativeApiTestBearer(ORGANIZATION_ID);
    const refreshCalls: unknown[] = [];
    const publishCalls: unknown[] = [];
    const withdrawCalls: unknown[] = [];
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
    });
    apps.push(app);
    return { app, token, refreshCalls, publishCalls, withdrawCalls };
  }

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
