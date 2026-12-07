import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { completeNativePmToken, startNativeHumanAuthorization, verifyNativeHumanPassword } from "../src/nativeHumanAuthService.js";
import { CHATGPT_PM_CLIENT_ID, CHATGPT_PM_REDIRECT_URI, WORKSPACE_MCP_OAUTH_SCOPE } from "../src/nativePmOAuth.js";
import { InMemoryPasswordCredentialLifecycleStore, createOrReplacePlanLoopPasswordCredential } from "../src/passwordAuthService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { createNativeApiTestRuntime } from "./helpers/nativeApiAuthFixture.js";
import { canonicalGoalVersionBytes, type GoalContractPayload } from "@planloop/shared-contracts";
import { deriveCloudflareManagedTransportRoute, type CloudflareManagedTransportBinding } from "../src/cloudflareManagedTransportProvider.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const userId = "33333333-3333-4333-8333-333333333333";
const membershipId = "44444444-4444-4444-8444-444444444444";
const email = "managed-admission-owner@example.test";
const password = "isolated-managed-admission-password-2026";
const workspaceMcpResource = "https://workspace-mcp.example.test/mcp";

async function workspaceOAuthRuntime() {
  const native = createNativeApiTestRuntime(organizationId, { userId, membershipId, email });
  native.config.pmOAuthResource = "https://planloop.example.test/pm/mcp";
  native.config.workspaceMcpOAuthResource = workspaceMcpResource;
  native.now = () => Date.now();
  const passwordStore = new InMemoryPasswordCredentialLifecycleStore();
  const passwordRuntime = { config: { enabled: true as const }, store: passwordStore };
  native.passwordAuth = passwordRuntime;
  await createOrReplacePlanLoopPasswordCredential(passwordRuntime, { userId, password });
  const revoked = new Set<string>();
  const consumed = new Set<string>();
  native.pmTokenRevocations = {
    isRevoked: async tokenId => revoked.has(tokenId),
    revoke: async ({ tokenId }) => { revoked.add(tokenId); },
    consumeRefresh: async ({ tokenId }) => {
      if (consumed.has(tokenId)) return false;
      consumed.add(tokenId);
      return true;
    },
  };
  native.pmClientMetadataFetch = async url => {
    expect(url).toBe(CHATGPT_PM_CLIENT_ID);
    return Response.json({
      client_id: CHATGPT_PM_CLIENT_ID,
      redirect_uris: [CHATGPT_PM_REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    });
  };

  const verifier = "managed-admission-pkce-verifier-2026".padEnd(43, "A");
  const authorization = await startNativeHumanAuthorization(native, {
    responseType: "code",
    clientId: CHATGPT_PM_CLIENT_ID,
    redirectUri: CHATGPT_PM_REDIRECT_URI,
    scope: `${WORKSPACE_MCP_OAUTH_SCOPE} offline_access`,
    resource: workspaceMcpResource,
    state: "managed-admission-state",
    codeChallengeMethod: "S256",
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const signedIn = await verifyNativeHumanPassword(native, {
    email,
    password,
    transactionId: authorization.transactionId,
    state: authorization.state,
    pmConsent: true,
  });
  const grant = await completeNativePmToken(native, {
    grantType: "authorization_code",
    clientId: CHATGPT_PM_CLIENT_ID,
    redirectUri: CHATGPT_PM_REDIRECT_URI,
    code: signedIn.code,
    codeVerifier: verifier,
    resource: workspaceMcpResource,
  });
  return { native, accessToken: grant.access_token };
}

function makeApp(native: Awaited<ReturnType<typeof workspaceOAuthRuntime>>["native"], membershipActive: boolean) {
  const findMany = vi.fn(async () => [] as unknown[]);
  const createCapability = vi.fn(async () => { throw new Error("Session rejection must precede Capability issue"); });
  const revokeCapability = vi.fn(async () => { throw new Error("No Capability should be issued on empty Session selection"); });
  const fetch = vi.fn(async () => { throw new Error("Session rejection must precede Tunnel dispatch"); });
  const findTunnel = vi.fn(async () => null);
  const app = buildCloudApp({
    nativeHumanAuth: native,
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership: async (_identity, requestedWorkspaceId) => ({
      membershipActive: membershipActive && requestedWorkspaceId === workspaceId,
      membershipId: membershipActive ? membershipId : null,
      role: "workspace_owner",
      userId: membershipActive ? userId : null,
    }),
    repoLocalAuthorityPrisma: { controlSession: { findMany } } as never,
    controlPlaneStore: { createCapability, revokeCapability } as never,
    managedRepositoryTransport: {
      bindings: { find: findTunnel, save: vi.fn() },
      managedBaseDomain: "managed.example.test",
      access: { clientId: "fixture-service-id", clientSecret: "fixture-service-secret" },
      fetch,
    },
  });
  return { app, findMany, createCapability, revokeCapability, findTunnel, fetch };
}

function makeAdminReadbackDependencies(options: { membershipRole?: string; sessionInWorkspace?: boolean; sessionStatus?: string; sessionMembershipId?: string } = {}) {
  const sessionId = "55555555-5555-4555-8555-555555555555";
  const goalId = "66666666-6666-4666-8666-666666666666";
  const goalVersionId = "77777777-7777-4777-8777-777777777777";
  const bindingId = "88888888-8888-4888-8888-888888888888";
  const deviceId = "99999999-9999-4999-8999-999999999999";
  const repositoryId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const targetMembershipId = options.sessionMembershipId ?? membershipId;
  const endpointIdentity = "diagnostic-endpoint";
  const activeGoalRef = "provider-goal-m2c";
  const now = Date.now();
  const issuedAt = new Date(now - 1_000).toISOString();
  const expiresAt = new Date(now + 60_000).toISOString();
  const payload: GoalContractPayload = { objective: "M2-C diagnostic fixture", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
  const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
  const binding = {
    id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1,
    legacyActiveGoalRef: activeGoalRef, repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git",
    branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 5,
    boundAt: new Date(now - 10_000),
  };
  const session = {
    id: sessionId, organizationId, workspaceId, deviceId, membershipId: targetMembershipId, repositoryId, activeGoalRef,
    currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId,
    currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 5, status: options.sessionStatus ?? "ACTIVE",
    currentGoalRepoBinding: binding,
  };
  const goalVersion = {
    id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE",
    contractPayload: payload, contractDigest, contractSchemaVersion: 1,
  };
  const goalBindingTx = {
    controlSession: {
      findFirst: vi.fn(async ({ where }: any) => options.sessionInWorkspace === false ? null
        : where.id === sessionId && where.organizationId === organizationId && where.workspaceId === workspaceId ? { id: sessionId } : null),
      findUnique: vi.fn(async () => session),
    },
    organization: { findUnique: vi.fn(async () => ({ id: organizationId, active: true })) },
    workspace: { findUnique: vi.fn(async () => ({ id: workspaceId, organizationId, active: true })) },
    logicalRepository: { findUnique: vi.fn(async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" })) },
    goal: { findUnique: vi.fn(async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: activeGoalRef, status: "ACTIVE", runtimeDisposition: null })) },
    goalVersion: { findUnique: vi.fn(async () => goalVersion) },
    goalLifecycleDisposition: { findUnique: vi.fn(async () => null) },
    membership: { findUnique: vi.fn(async () => ({ id: targetMembershipId, workspaceId, status: "ACTIVE", role: options.membershipRole ?? "workspace_owner" })) },
    device: { findUnique: vi.fn(async () => ({ id: deviceId, organizationId, workspaceId, membershipId: targetMembershipId, status: "ACTIVE" })) },
  };
  const goalBindingPrisma = {
    controlSession: { findFirst: goalBindingTx.controlSession.findFirst },
    $transaction: vi.fn(async (work: (tx: typeof goalBindingTx) => unknown) => work(goalBindingTx)),
  };

  const route = deriveCloudflareManagedTransportRoute({ organizationId, deviceId, endpointIdentity }, "managed.example.test");
  const managedSession = {
    ...session,
    device: {
      id: deviceId,
      organizationId,
      workspaceId,
      membershipId: targetMembershipId,
      status: "ACTIVE",
      revokedAt: null,
      desktopLeaseExpiresAt: new Date(now + 60_000),
      endpointRegistration: { id: "endpoint-registration", endpointIdentity, status: "ACTIVE", revokedAt: null },
    },
  };
  const managedControlSession = {
    findMany: vi.fn(async ({ where }: any) => managedSession.status === "ACTIVE" && where.membershipId === managedSession.membershipId ? [managedSession] : []),
    findFirst: vi.fn(async () => managedSession),
  };
  const providerThreadId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const attestation = {
    organizationId, workspaceId, goalId, goalRepoBindingId: bindingId, sessionId, deviceId, membershipId: targetMembershipId,
    repositoryId, goalVersionId, goalVersion: 1, goalContractDigest: contractDigest, providerGoalId: activeGoalRef,
    providerThreadId, observedState: "ACTIVE", canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch,
    inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, authorityRevision: 5,
    provenanceKind: "DEVICE_ATTESTED_PROVIDER_OBSERVATION", expiresAt: new Date(now + 60_000),
    providerThreadBindingId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    deviceRepositoryLocationId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", deviceRepositoryLocationRevision: 1,
    deviceRepositoryPathDigest: "c".repeat(64), deviceRepositoryObservedAt: new Date(now - 1_000),
  };
  const repoLocalAuthorityPrisma = {
    controlSession: managedControlSession,
    goalRepoBinding: { findUnique: vi.fn(async () => binding) },
    goal: { findUnique: vi.fn(async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: activeGoalRef,
      status: "ACTIVE", runtimeDisposition: null, lifecycleDisposition: null })) },
    goalVersion: { findUnique: vi.fn(async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 1,
      status: "ACTIVE", contractDigest })) },
    providerGoalBindingAttestation: { findFirst: vi.fn(async () => attestation) },
    providerThreadBinding: { findUnique: vi.fn(async () => ({ id: attestation.providerThreadBindingId, providerThreadId, reusable: true,
      terminalDisposition: null, terminalAt: null, organizationId, workspaceId, goalId, providerGoalId: activeGoalRef })) },
    deviceRepositoryLocation: { findUnique: vi.fn(async () => ({ organizationId, workspaceId, membershipId: targetMembershipId, deviceId,
      repositoryId, locationRevision: 1, canonicalRepoPathHash: "c".repeat(64), observedAt: new Date(now - 1_000) })) },
    $transaction: vi.fn(async (work: (tx: any) => unknown) => work({
      device: { findUnique: vi.fn(async () => ({
        id: deviceId, workspaceId, membershipId: targetMembershipId, status: "ACTIVE", revokedAt: null,
        desktopLeaseExpiresAt: new Date(now + 60_000),
        workspace: { id: workspaceId, active: true, registryRevision: 2, organization: { id: organizationId, active: true } },
      })) },
      membership: { findUnique: vi.fn(async () => ({ id: targetMembershipId, workspaceId, status: "ACTIVE" })) },
      deviceRepositoryLocation: { findMany: vi.fn(async () => [{
        workspaceId, membershipId: targetMembershipId, deviceId, repositoryId, id: "location-1", locationRevision: 1,
        canonicalRepoPathHash: "c".repeat(64), observedAt: new Date(now - 1_000),
        repository: { displayName: "PlanLoop", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main", status: "ACTIVE",
          repositoryAliases: [{ kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop" }] },
      }]) },
    })),
  };
  const policy = {
    snapshotVersion: 2,
    workspaceId,
    sessionId,
    deviceId,
    repositoryId,
    canonicalAlias: "planloop",
    canonicalRepoPathHash: "c".repeat(64),
    locationRevision: 1,
    registryRevision: 2,
    activeGoalRef,
    authorityRevision: 5,
    issuedAt,
    expiresAt,
    defaultEffect: "DENY",
    capabilities: [{
      capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW", authorityRevision: 5, issuedAt, expiresAt,
      binding: { workspaceId, sessionId, deviceId, repositoryId, goalRef: activeGoalRef },
    }],
  };
  const capabilityState = {
    createCapability: vi.fn(async () => { throw new Error("readback must not issue capability"); }),
    revokeCapability: vi.fn(async () => { throw new Error("readback must not revoke capability"); }),
    readCapabilityPolicyV2ForSession: vi.fn(async () => policy),
  };
  const transportBinding: CloudflareManagedTransportBinding = {
    organizationId, deviceId, endpointIdentity, state: "ACTIVE", publicHostname: route.publicHostname,
    providerType: "cloudflare", tunnelId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", updatedAt: issuedAt,
  };
  const transport = {
    bindings: { find: vi.fn(async (): Promise<CloudflareManagedTransportBinding | null> => transportBinding), save: vi.fn() },
    managedBaseDomain: "managed.example.test",
    access: { clientId: "service-client-id", clientSecret: "service-client-secret" },
    fetch: vi.fn(async () => { throw new Error("readback must not dispatch"); }),
  };
  return {
    sessionId,
    goalBindingPrisma,
    repoLocalAuthorityPrisma,
    controlPlaneStore: capabilityState,
    managedRepositoryTransport: transport,
    goalBindingTx,
    managedControlSession,
    capabilityState,
  };
}

const requestPayload = {
  workspaceId,
  repositoryAlias: "planloop",
  tool: "read_file",
  arguments: { relative_path: "README.md" },
};

describe("managed repository admission error provenance", () => {
  it("returns only bounded request/stage metadata for an Owner's authorized managed conflict", async () => {
    const { native, accessToken } = await workspaceOAuthRuntime();
    const state = makeApp(native, true);
    try {
      const response = await state.app.inject({
        method: "POST",
        url: "/v1/workspace-mcp/repository-tool",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: requestPayload,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
        diagnostic: { requestId: expect.stringMatching(/^[0-9a-f-]{36}$/iu), failureStage: "SESSION_SELECTION", httpStatus: 409 },
      });
      expect(Object.keys(response.json().diagnostic).sort()).toEqual(["failureStage", "httpStatus", "requestId"]);
      expect(JSON.stringify(response.json())).not.toContain("fixture-service-secret");
      expect(state.findMany).toHaveBeenCalledOnce();
      expect(state.createCapability).not.toHaveBeenCalled();
      expect(state.revokeCapability).not.toHaveBeenCalled();
      expect(state.findTunnel).not.toHaveBeenCalled();
      expect(state.fetch).not.toHaveBeenCalled();
    } finally {
      await state.app.close();
    }
  });

  it("returns the matching HTTP status with a bounded stage when the verified Tunnel binding is absent", async () => {
    const { native, accessToken } = await workspaceOAuthRuntime();
    const fixture = makeAdminReadbackDependencies();
    fixture.managedRepositoryTransport.bindings.find.mockResolvedValueOnce(null);
    const app = buildCloudApp({
      nativeHumanAuth: native,
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: fixture.goalBindingPrisma as never,
      repoLocalAuthorityPrisma: fixture.repoLocalAuthorityPrisma as never,
      controlPlaneStore: fixture.controlPlaneStore as never,
      managedRepositoryTransport: fixture.managedRepositoryTransport as never,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId }),
    } as never);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/workspace-mcp/repository-tool",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: requestPayload,
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        error: "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE",
        diagnostic: { requestId: expect.stringMatching(/^[0-9a-f-]{36}$/iu), failureStage: "MANAGED_TUNNEL", httpStatus: 503 },
      });
      expect(Object.keys(response.json().diagnostic).sort()).toEqual(["failureStage", "httpStatus", "requestId"]);
      expect(fixture.capabilityState.createCapability).not.toHaveBeenCalled();
      expect(fixture.capabilityState.revokeCapability).not.toHaveBeenCalled();
      expect(fixture.managedRepositoryTransport.fetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns no admission diagnostic when workspace membership is denied", async () => {
    const { native, accessToken } = await workspaceOAuthRuntime();
    const state = makeApp(native, false);
    try {
      const response = await state.app.inject({
        method: "POST",
        url: "/v1/workspace-mcp/repository-tool",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: requestPayload,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
      expect(response.json()).not.toHaveProperty("diagnostic");
      expect(state.findMany).not.toHaveBeenCalled();
      expect(state.createCapability).not.toHaveBeenCalled();
      expect(state.revokeCapability).not.toHaveBeenCalled();
      expect(state.fetch).not.toHaveBeenCalled();
    } finally {
      await state.app.close();
    }
  });
});

describe("Owner/Admin managed admission readback", () => {
  it("returns the bounded admission projection for a Native workspace OAuth Owner without capabilities or dispatch", async () => {
    const { native, accessToken } = await workspaceOAuthRuntime();
    const fixture = makeAdminReadbackDependencies();
    const app = buildCloudApp({
      nativeHumanAuth: native,
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: fixture.goalBindingPrisma as never,
      repoLocalAuthorityPrisma: fixture.repoLocalAuthorityPrisma as never,
      controlPlaneStore: fixture.controlPlaneStore as never,
      managedRepositoryTransport: fixture.managedRepositoryTransport as never,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId }),
    } as never);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const response = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${fixture.sessionId}/goal-authority-readback?workspaceId=${workspaceId}&diagnostics=1&repositoryAlias=planloop`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        readback: { authority: "CLOUD_AUTHORITATIVE" },
        managedRepositoryAdmission: {
          authority: "NOT_PROVEN",
          source: "cloud_control_plane",
          requestId: expect.stringMatching(/^[0-9a-f-]{36}$/iu),
          executionAuthority: false,
          requestScope: { status: "CONFIRMED", callerMembershipMatchesSession: true },
          checks: {
            sessionSelection: { status: "CONFIRMED", candidateCount: 1 },
            goalRepoBinding: { status: "CONFIRMED", consistent: true },
            formalGoalAuthority: { status: "CONFIRMED" },
            deviceLease: { status: "CONFIRMED", active: true },
            endpointRegistration: { status: "CONFIRMED", active: true, unique: true },
            repositoryAlias: { status: "CONFIRMED", unique: true, matchesBoundRepository: true },
            revisions: { status: "CONFIRMED", locationRegistryAuthorityMatch: true },
            managedTunnelBinding: { status: "CONFIRMED", active: true, hostnameMatches: true },
            effectiveCapabilityPolicy: { status: "CONFIRMED", localRepoReadonlyAllowed: true },
            dispatchRecheck: { status: "NOT_PROVEN", reason: "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC" },
          },
        },
      });
      const admission = response.json().managedRepositoryAdmission;
      const correlatedLog = info.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .find(entry => entry.requestId === admission.requestId);
      expect(correlatedLog).toMatchObject({
        event: "managed_repository_admission_diagnostic",
        requestId: admission.requestId,
        requestScope: "CONFIRMED",
        checks: { formalGoalAuthority: "CONFIRMED" },
      });
      expect(JSON.stringify(correlatedLog)).not.toContain(fixture.sessionId);
      expect(JSON.stringify(correlatedLog)).not.toContain(membershipId);
      expect(JSON.stringify(correlatedLog)).not.toContain("service-client-secret");
      expect(JSON.stringify(admission)).not.toContain(fixture.sessionId);
      expect(JSON.stringify(admission)).not.toContain(membershipId);
      expect(JSON.stringify(admission)).not.toContain("service-client-secret");
      expect(fixture.capabilityState.createCapability).not.toHaveBeenCalled();
      expect(fixture.capabilityState.revokeCapability).not.toHaveBeenCalled();
      expect(fixture.managedRepositoryTransport.fetch).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
      await app.close();
    }
  });

  it.each([
    ["workspace member", true, "workspace_member", 403, "MEMBERSHIP_NOT_AUTHORIZED"],
    ["cross-tenant Session ID", false, "workspace_owner", 404, "GOAL_REPO_BINDING_NOT_FOUND"],
  ])("returns no managed admission projection for %s", async (_case, sessionInWorkspace, role, expectedStatus, expectedError) => {
    const { native, accessToken } = await workspaceOAuthRuntime();
    const fixture = makeAdminReadbackDependencies({ sessionInWorkspace, membershipRole: role });
    const app = buildCloudApp({
      nativeHumanAuth: native,
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: fixture.goalBindingPrisma as never,
      repoLocalAuthorityPrisma: fixture.repoLocalAuthorityPrisma as never,
      controlPlaneStore: fixture.controlPlaneStore as never,
      managedRepositoryTransport: fixture.managedRepositoryTransport as never,
      resolveMembership: async () => ({ membershipActive: true, role, membershipId, userId }),
    } as never);
    try {
      const response = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${fixture.sessionId}/goal-authority-readback?workspaceId=${workspaceId}&diagnostics=1&repositoryAlias=planloop`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(response.statusCode).toBe(expectedStatus);
      expect(response.json()).toEqual({ error: expectedError });
      expect(response.json()).not.toHaveProperty("managedRepositoryAdmission");
      expect(fixture.managedControlSession.findMany).not.toHaveBeenCalled();
      expect(fixture.capabilityState.createCapability).not.toHaveBeenCalled();
      expect(fixture.managedRepositoryTransport.fetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("lets an Owner inspect target-member facts while reporting caller scope as ineligible", async () => {
    const { native, accessToken } = await workspaceOAuthRuntime();
    const targetMembershipId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const fixture = makeAdminReadbackDependencies({ sessionMembershipId: targetMembershipId, membershipRole: "workspace_admin" });
    const app = buildCloudApp({
      nativeHumanAuth: native,
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: fixture.goalBindingPrisma as never,
      repoLocalAuthorityPrisma: fixture.repoLocalAuthorityPrisma as never,
      controlPlaneStore: fixture.controlPlaneStore as never,
      managedRepositoryTransport: fixture.managedRepositoryTransport as never,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId }),
    } as never);
    try {
      const response = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${fixture.sessionId}/goal-authority-readback?workspaceId=${workspaceId}&diagnostics=1&repositoryAlias=planloop`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(response.statusCode).toBe(200);
      const admission = response.json().managedRepositoryAdmission;
      expect(admission).toMatchObject({
        requestScope: { status: "FAILED", callerMembershipMatchesSession: false },
        checks: {
          sessionSelection: { status: "FAILED", candidateCount: 0 },
          goalRepoBinding: { status: "CONFIRMED", consistent: true },
          deviceLease: { status: "CONFIRMED", active: true },
          repositoryAlias: { status: "CONFIRMED", unique: true, matchesBoundRepository: true },
          revisions: { status: "CONFIRMED", locationRegistryAuthorityMatch: true },
        },
      });
      expect(admission.failureCode).toBe("MANAGED_REPOSITORY_SESSION_UNAVAILABLE");
      expect(JSON.stringify(admission)).not.toContain(targetMembershipId);
      expect(fixture.capabilityState.createCapability).not.toHaveBeenCalled();
      expect(fixture.capabilityState.revokeCapability).not.toHaveBeenCalled();
      expect(fixture.managedRepositoryTransport.fetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns diagnostics for a tenant-scoped Session whose managed Session selection is empty", async () => {
    const { native, accessToken } = await workspaceOAuthRuntime();
    const fixture = makeAdminReadbackDependencies({ sessionStatus: "CLOSED" });
    const app = buildCloudApp({
      nativeHumanAuth: native,
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: fixture.goalBindingPrisma as never,
      repoLocalAuthorityPrisma: fixture.repoLocalAuthorityPrisma as never,
      controlPlaneStore: fixture.controlPlaneStore as never,
      managedRepositoryTransport: fixture.managedRepositoryTransport as never,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId }),
    } as never);
    try {
      const response = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${fixture.sessionId}/goal-authority-readback?workspaceId=${workspaceId}&diagnostics=1&repositoryAlias=planloop`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        readback: null,
        goalAuthorityReadbackStatus: { authority: "NOT_PROVEN", executionAuthority: false, failureCode: "SESSION_NOT_ACTIVE" },
        managedRepositoryAdmission: {
          authority: "NOT_PROVEN",
          executionAuthority: false,
          checks: { sessionSelection: { status: "FAILED", candidateCount: 0 } },
        },
      });
      expect(fixture.capabilityState.createCapability).not.toHaveBeenCalled();
      expect(fixture.capabilityState.revokeCapability).not.toHaveBeenCalled();
      expect(fixture.managedRepositoryTransport.fetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
