import { describe, expect, it, vi } from "vitest";
import { MANAGED_REPOSITORY_CAPABILITY_HEADER } from "@planloop/shared-contracts";
import { CloudDomainError } from "../src/errors.js";
import { deriveCloudflareManagedTransportRoute, type CloudflareManagedTransportBinding } from "../src/cloudflareManagedTransportProvider.js";
import type { ControlPlaneStore } from "../src/controlPlaneService.js";
import { callManagedRepositoryTool, readManagedRepositoryAdmissionDiagnostic, type ManagedRepositoryToolRequest } from "../src/managedRepositoryTools.js";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const authority = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  membershipId: "33333333-3333-4333-8333-333333333333",
};
const deviceId = "44444444-4444-4444-8444-444444444444";
const sessionId = "55555555-5555-4555-8555-555555555555";
const repositoryId = "66666666-6666-4666-8666-666666666666";
const endpointIdentity = "managed_fixture_endpoint";
const activeGoalRef = "bound-goal";
const managedBaseDomain = "managed.example.test";
const endpoint = { organizationId: authority.organizationId, deviceId, endpointIdentity };
const route = deriveCloudflareManagedTransportRoute(endpoint, managedBaseDomain);
const request: ManagedRepositoryToolRequest = {
  workspaceId: authority.workspaceId, repositoryAlias: "planloop", tool: "read_file", arguments: { relative_path: "README.md" },
};

function fixture() {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const issuedAt = new Date(Date.now() - 1_000).toISOString();
  const snapshot = {
    snapshotVersion: 1, workspaceId: authority.workspaceId, sessionId, deviceId, repositoryId,
    canonicalAlias: "planloop", canonicalRepoPathHash: "a".repeat(64), locationRevision: 1, registryRevision: 2,
    activeGoalRef, authorityRevision: 3, expiresAt, scope: ["readonly_filesystem"],
  };
  const session = {
    ...authority, id: sessionId, deviceId, repositoryId, activeGoalRef, authorityRevision: snapshot.authorityRevision,
    status: "ACTIVE", currentGoalRepoBindingId: "binding-1",
    currentGoalRepoBinding: { id: "binding-1", organizationId: authority.organizationId, workspaceId: authority.workspaceId,
      sessionId, goalId: "goal-1", goalVersionId: "goal-version-1", goalVersion: 1, repositoryId,
      legacyActiveGoalRef: activeGoalRef, canonicalRemoteIdentity: "https://example.test/planloop.git", branch: "main",
      inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: snapshot.authorityRevision },
    device: { id: deviceId, organizationId: authority.organizationId, workspaceId: authority.workspaceId,
      membershipId: authority.membershipId, status: "ACTIVE", revokedAt: null,
      desktopLeaseExpiresAt: new Date(expiresAt),
      endpointRegistration: { id: "endpoint-registration-1", endpointIdentity, status: "ACTIVE", revokedAt: null } },
  };
  const sessions = vi.fn(async () => [session]);
  const findSession = vi.fn(async () => session);
  const aliasRows = [{
    workspaceId: authority.workspaceId, membershipId: authority.membershipId, deviceId, repositoryId,
    id: "location-1", canonicalRepoPathHash: snapshot.canonicalRepoPathHash, observedAt: new Date(issuedAt), locationRevision: 1,
    repository: { displayName: "PlanLoop", normalizedRemoteIdentity: "https://example.test/planloop", defaultBranch: "main",
      status: "ACTIVE", repositoryAliases: [{ kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop" }] },
  }];
  const repositoryLocationRead = vi.fn(async () => aliasRows);
  const mutationSpies = {
    controlSessionUpdate: vi.fn(),
    repositoryLocationUpsert: vi.fn(),
    capabilityUpdateMany: vi.fn(),
    auditCreate: vi.fn(),
  };
  const deviceMembership = {
    id: deviceId, workspaceId: authority.workspaceId, membershipId: authority.membershipId, status: "ACTIVE", revokedAt: null,
    desktopLeaseExpiresAt: new Date(expiresAt), workspace: { active: true, organization: { active: true }, registryRevision: 2 },
  };
  const prisma = {
    controlSession: { findMany: sessions, findFirst: findSession, update: mutationSpies.controlSessionUpdate },
    goalRepoBinding: { findUnique: vi.fn(async () => session.currentGoalRepoBinding) },
    goal: { findUnique: vi.fn(async () => ({ id: "goal-1", organizationId: authority.organizationId, workspaceId: authority.workspaceId,
      status: "ACTIVE", runtimeDisposition: null, lifecycleDisposition: null, codexGoalId: activeGoalRef })) },
    goalVersion: { findUnique: vi.fn(async () => ({ id: "goal-version-1", organizationId: authority.organizationId, workspaceId: authority.workspaceId,
      goalId: "goal-1", version: 1, status: "ACTIVE", contractDigest: "c".repeat(64) })) },
    providerGoalBindingAttestation: { findFirst: vi.fn(async () => ({
      organizationId: authority.organizationId, workspaceId: authority.workspaceId, goalId: "goal-1", goalRepoBindingId: "binding-1",
      sessionId, deviceId, membershipId: authority.membershipId, repositoryId, goalVersionId: "goal-version-1", goalVersion: 1,
      goalContractDigest: "c".repeat(64), providerGoalId: activeGoalRef, providerThreadId: "provider-thread-1", observedState: "ACTIVE",
      canonicalRemoteIdentity: "https://example.test/planloop.git", branch: "main", inheritedHead: "a".repeat(40),
      inheritedStatusDigest: "b".repeat(64), authorityRevision: snapshot.authorityRevision,
      provenanceKind: "DEVICE_ATTESTED_PROVIDER_OBSERVATION", expiresAt: new Date(expiresAt), providerThreadBindingId: "thread-1",
      deviceRepositoryLocationId: "location-1", deviceRepositoryLocationRevision: 1, deviceRepositoryPathDigest: snapshot.canonicalRepoPathHash,
      deviceRepositoryObservedAt: new Date(issuedAt),
    })) },
    providerThreadBinding: { findUnique: vi.fn(async () => ({ id: "thread-1", providerThreadId: "provider-thread-1", reusable: true,
      terminalDisposition: null, terminalAt: null, organizationId: authority.organizationId, workspaceId: authority.workspaceId,
      goalId: "goal-1", providerGoalId: activeGoalRef })) },
    deviceRepositoryLocation: { findUnique: vi.fn(async () => ({ organizationId: authority.organizationId, workspaceId: authority.workspaceId,
      membershipId: authority.membershipId, deviceId, repositoryId, locationRevision: 1,
      canonicalRepoPathHash: snapshot.canonicalRepoPathHash, observedAt: new Date(issuedAt) })) },
    $transaction: async (work: (model: unknown) => unknown) => work({
      device: { findUnique: async () => deviceMembership },
      membership: { findUnique: async () => ({ status: "ACTIVE" }) },
      deviceRepositoryLocation: { findMany: repositoryLocationRead, upsert: mutationSpies.repositoryLocationUpsert },
      readonlyCapability: { updateMany: mutationSpies.capabilityUpdateMany },
      auditEvent: { create: mutationSpies.auditCreate },
    }),
  };
  const issued = vi.fn(async () => ({ id: "capability-1" }));
  const revoked = vi.fn(async () => undefined);
  const policy = vi.fn(async () => {
    const { scope: _scope, ...facts } = snapshot;
    return {
      ...facts, snapshotVersion: 2, issuedAt, defaultEffect: "DENY",
      capabilities: [{
        capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW", authorityRevision: snapshot.authorityRevision, issuedAt, expiresAt,
        binding: { workspaceId: authority.workspaceId, sessionId, deviceId, repositoryId, goalRef: activeGoalRef },
      }],
    };
  });
  const store = {
    getSession: async () => session,
    isRepositoryDeclaredForDevice: async () => true,
    createCapability: issued,
    introspectCapability: async () => snapshot,
    revokeCapability: revoked,
    readCapabilityPolicyV2ForSession: policy,
  } as unknown as ControlPlaneStore;
  const binding: CloudflareManagedTransportBinding = {
    ...endpoint, state: "ACTIVE", publicHostname: route.publicHostname, providerType: "cloudflare",
    tunnelId: "77777777-7777-4777-8777-777777777777", updatedAt: issuedAt,
  };
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(url).toBe(`https://${route.publicHostname}/mcp`);
    expect(init?.redirect).toBe("error");
    const headers = new Headers(init?.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.get("cf-access-client-id")).toBe("fixture-service-id");
    expect(headers.get(MANAGED_REPOSITORY_CAPABILITY_HEADER)).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ method: "tools/call", params: {
      name: "read_file", arguments: { repository_alias: "planloop", relative_path: "README.md" },
    } });
    return Response.json({
      jsonrpc: "2.0", id: body.id,
      result: { content: [{ type: "text", text: "authorized repository bytes" }], _meta: { internalTransport: "hidden" } },
    });
  });
  const transport = {
    managedBaseDomain,
    access: { clientId: "fixture-service-id", clientSecret: "fixture-service-secret" },
    bindings: { find: vi.fn(async (): Promise<CloudflareManagedTransportBinding | null> => binding), save: vi.fn() },
    fetch,
  };
  return { session, sessions, findSession, aliasRows, repositoryLocationRead, mutationSpies, deviceMembership, binding, transport, issued, revoked, policy, store, snapshot, prisma,
    call: (input = request) => callManagedRepositoryTool(prisma as never, store, transport, authority, input) };
}

describe("workspace MCP managed repository routing", () => {
  it("returns a bounded read-only admission projection without issuing or revoking a capability or fetching the Tunnel", async () => {
    const state = fixture();
    const admission = await readManagedRepositoryAdmissionDiagnostic({
      prisma: state.prisma as never,
      store: state.store,
      transport: state.transport,
      authority,
      sessionId,
      repositoryAlias: "planloop",
    });

    expect(admission).toMatchObject({
      authority: "NOT_PROVEN",
      source: "cloud_control_plane",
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
    });
    expect(admission.requestId).toMatch(/^[0-9a-f-]{36}$/iu);
    expect(JSON.stringify(admission)).not.toContain(sessionId);
    expect(JSON.stringify(admission)).not.toContain(deviceId);
    expect(JSON.stringify(admission)).not.toContain(repositoryId);
    expect(JSON.stringify(admission)).not.toContain(endpointIdentity);
    expect(state.issued).not.toHaveBeenCalled();
    expect(state.revoked).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
  });

  const rejectionCases: Array<[string, (state: ReturnType<typeof fixture>) => void, string]> = [
    ["no eligible Session", (state: ReturnType<typeof fixture>) => { state.sessions.mockResolvedValueOnce([]); }, "MANAGED_REPOSITORY_SESSION_UNAVAILABLE"],
    ["multiple eligible Sessions", (state: ReturnType<typeof fixture>) => { state.sessions.mockResolvedValueOnce([state.session, { ...state.session, id: "second-session" }]); }, "MANAGED_REPOSITORY_SESSION_UNAVAILABLE"],
    ["Binding revision mismatch", (state: ReturnType<typeof fixture>) => { state.session.currentGoalRepoBinding!.authorityRevision += 1; }, "MANAGED_REPOSITORY_AUTHORITY_STALE"],
    ["Device organization mismatch", (state: ReturnType<typeof fixture>) => { state.session.device!.organizationId = "77777777-7777-4777-8777-777777777777"; }, "MANAGED_REPOSITORY_AUTHORITY_STALE"],
    ["Device workspace mismatch", (state: ReturnType<typeof fixture>) => { state.session.device!.workspaceId = "77777777-7777-4777-8777-777777777777"; }, "MANAGED_REPOSITORY_AUTHORITY_STALE"],
    ["missing Alias", (state: ReturnType<typeof fixture>) => { state.repositoryLocationRead.mockResolvedValueOnce([]); }, "REPOSITORY_ALIAS_NOT_FOUND"],
    ["Alias resolves to another Repo", (state: ReturnType<typeof fixture>) => { state.aliasRows[0]!.repositoryId = "77777777-7777-4777-8777-777777777777"; }, "MANAGED_REPOSITORY_AUTHORITY_STALE"],
    ["ambiguous Alias", (state: ReturnType<typeof fixture>) => { state.aliasRows.push({ ...state.aliasRows[0]!, id: "location-2", repositoryId: "77777777-7777-4777-8777-777777777777" }); }, "REPOSITORY_ALIAS_AMBIGUOUS"],
    ["expired Device Lease", (state: ReturnType<typeof fixture>) => { state.sessions.mockResolvedValueOnce([]); Object.assign(state.session.device!, { desktopLeaseExpiresAt: new Date(Date.now() - 10_000) }); }, "MANAGED_REPOSITORY_SESSION_UNAVAILABLE"],
    ["missing Endpoint Registration", (state: ReturnType<typeof fixture>) => { state.sessions.mockResolvedValueOnce([]); Object.assign(state.session.device!, { endpointRegistration: null }); }, "MANAGED_REPOSITORY_SESSION_UNAVAILABLE"],
    ["revoked Endpoint Registration", (state: ReturnType<typeof fixture>) => { state.sessions.mockResolvedValueOnce([]); Object.assign(state.session.device!.endpointRegistration!, { revokedAt: new Date() }); }, "MANAGED_REPOSITORY_SESSION_UNAVAILABLE"],
    ["missing Tunnel binding", (state: ReturnType<typeof fixture>) => { state.transport.bindings.find.mockResolvedValueOnce(null); }, "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE"],
    ["mismatched Tunnel host", (state: ReturnType<typeof fixture>) => { state.transport.bindings.find.mockResolvedValueOnce({ ...state.binding, publicHostname: "unrelated.example.test" }); }, "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE"],
    ["LOCAL_REPO_READONLY policy denial", (state: ReturnType<typeof fixture>) => { state.policy.mockResolvedValueOnce({ ...state.snapshot, snapshotVersion: 2, issuedAt: new Date().toISOString(), defaultEffect: "DENY", capabilities: [] } as never); }, "MANAGED_REPOSITORY_READ_DENIED"],
  ];
  it.each(rejectionCases)("reports %s without issuing/revoking a Capability or dispatching", async (_name, configure, failureCode) => {
    const state = fixture();
    configure(state);
    const admission = await readManagedRepositoryAdmissionDiagnostic({
      prisma: state.prisma as never, store: state.store, transport: state.transport,
      authority, sessionId, repositoryAlias: "planloop",
    });
    expect(admission.failureCode).toBe(failureCode);
    if (_name.startsWith("Device ")) {
      expect(admission.checks.deviceLease).toEqual({ status: "FAILED", active: false });
    }
    expect(admission.authority).toBe("NOT_PROVEN");
    expect(admission.executionAuthority).toBe(false);
    expect(state.issued).not.toHaveBeenCalled();
    expect(state.revoked).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
    expect(state.mutationSpies.controlSessionUpdate).not.toHaveBeenCalled();
    expect(state.mutationSpies.repositoryLocationUpsert).not.toHaveBeenCalled();
    expect(state.mutationSpies.capabilityUpdateMany).not.toHaveBeenCalled();
    expect(state.mutationSpies.auditCreate).not.toHaveBeenCalled();
  });

  it.each([
    ["stale attestation", (state: ReturnType<typeof fixture>) => { state.prisma.providerGoalBindingAttestation.findFirst.mockResolvedValueOnce(null as never); }, "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED"],
    ["terminal Goal", (state: ReturnType<typeof fixture>) => { state.prisma.goal.findUnique.mockResolvedValueOnce({ id: "goal-1", organizationId: authority.organizationId,
      workspaceId: authority.workspaceId, status: "COMPLETED", runtimeDisposition: null, lifecycleDisposition: null, codexGoalId: activeGoalRef }); }, "GOAL_TERMINAL"],
    ["stale formal Binding", (state: ReturnType<typeof fixture>) => { state.session.currentGoalRepoBinding!.legacyActiveGoalRef = "different-goal"; }, "ATTESTATION_STALE"],
  ])("reports formal authority failure for %s without granting execution", async (_name, configure, failureCode) => {
    const state = fixture();
    configure(state);
    const admission = await readManagedRepositoryAdmissionDiagnostic({
      prisma: state.prisma as never, store: state.store, transport: state.transport,
      authority, sessionId, repositoryAlias: "planloop",
    });
    expect(admission.checks.formalGoalAuthority).toEqual({ status: "FAILED", failureCode });
    expect(admission.failureCode).toBe(failureCode);
    expect(admission.executionAuthority).toBe(false);
    expect(state.issued).not.toHaveBeenCalled();
    expect(state.revoked).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
  });

  it("reports caller scope separately while inspecting another same-workspace member's target Session", async () => {
    const state = fixture();
    const targetMembershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    state.session.membershipId = targetMembershipId;
    state.session.device!.membershipId = targetMembershipId;
    state.aliasRows[0]!.membershipId = targetMembershipId;
    state.deviceMembership.membershipId = targetMembershipId;
    state.sessions.mockResolvedValueOnce([]);

    const admission = await readManagedRepositoryAdmissionDiagnostic({
      prisma: state.prisma as never,
      store: state.store,
      transport: state.transport,
      authority,
      sessionId,
      repositoryAlias: "planloop",
    });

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
    expect(state.issued).not.toHaveBeenCalled();
    expect(state.revoked).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
    expect(state.mutationSpies.controlSessionUpdate).not.toHaveBeenCalled();
    expect(state.mutationSpies.repositoryLocationUpsert).not.toHaveBeenCalled();
    expect(state.mutationSpies.capabilityUpdateMany).not.toHaveBeenCalled();
    expect(state.mutationSpies.auditCreate).not.toHaveBeenCalled();
  });

  const revisionMismatches: Array<[string, (state: ReturnType<typeof fixture>) => void]> = [
    ["location", (state: ReturnType<typeof fixture>) => { state.snapshot.locationRevision += 1; }],
    ["registry", (state: ReturnType<typeof fixture>) => { state.snapshot.registryRevision += 1; }],
    ["Session authority", (state: ReturnType<typeof fixture>) => {
      const readPolicy = state.policy.getMockImplementation()!;
      state.policy.mockImplementationOnce(async () => ({ ...(await readPolicy()), authorityRevision: 4 }) as never);
    }],
  ];
  it.each(revisionMismatches)("marks a mismatched %s revision as FAILED without issuing or dispatching", async (_name, changeSnapshot) => {
    const state = fixture();
    changeSnapshot(state);

    const admission = await readManagedRepositoryAdmissionDiagnostic({
      prisma: state.prisma as never,
      store: state.store,
      transport: state.transport,
      authority,
      sessionId,
      repositoryAlias: "planloop",
    });

    expect(admission.checks.revisions).toEqual({ status: "FAILED", locationRegistryAuthorityMatch: false });
    expect(admission.authority).toBe("NOT_PROVEN");
    expect(admission.executionAuthority).toBe(false);
    expect(state.issued).not.toHaveBeenCalled();
    expect(state.revoked).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
    expect(state.mutationSpies.controlSessionUpdate).not.toHaveBeenCalled();
    expect(state.mutationSpies.repositoryLocationUpsert).not.toHaveBeenCalled();
    expect(state.mutationSpies.capabilityUpdateMany).not.toHaveBeenCalled();
    expect(state.mutationSpies.auditCreate).not.toHaveBeenCalled();
  });

  it("leaves revision status NOT_PROVEN only when the readback omits revision evidence", async () => {
    const state = fixture();
    const readPolicy = state.policy.getMockImplementation()!;
    state.policy.mockImplementationOnce(async () => {
      const policy = await readPolicy();
      const { locationRevision: _locationRevision, registryRevision: _registryRevision, ...withoutRevisions } = policy;
      return withoutRevisions as never;
    });

    const admission = await readManagedRepositoryAdmissionDiagnostic({
      prisma: state.prisma as never,
      store: state.store,
      transport: state.transport,
      authority,
      sessionId,
      repositoryAlias: "planloop",
    });

    expect(admission.checks.revisions).toEqual({ status: "NOT_PROVEN", locationRegistryAuthorityMatch: null });
    expect(state.issued).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
  });

  it("uses only the current session tunnel and revokes the temporary capability", async () => {
    const state = fixture();
    await expect(state.call()).resolves.toEqual({ content: [{ type: "text", text: "authorized repository bytes" }] });
    expect(state.issued).toHaveBeenCalledOnce();
    expect(state.revoked).toHaveBeenCalledWith("capability-1", expect.any(Number));
    expect(state.sessions.mock.calls).toHaveLength(1);
  });

  it("checks session uniqueness, persisted route identity, and current policy before network dispatch", async () => {
    const state = fixture();
    state.sessions.mockResolvedValueOnce([state.session, state.session]);
    await expect(state.call()).rejects.toMatchObject({ code: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE" });
    state.transport.bindings.find.mockResolvedValueOnce({ ...state.binding, publicHostname: "unrelated.example.test" });
    await expect(state.call()).rejects.toMatchObject({ code: "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE" });
    state.policy.mockImplementationOnce(async () => { throw new Error("policy unavailable"); });
    await expect(state.call()).rejects.toThrow("policy unavailable");
    expect(state.issued).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
  });

  it("keeps the capability temporary when the managed transport is unavailable", async () => {
    const state = fixture();
    state.transport.fetch.mockResolvedValueOnce(new Response("Access denied", { status: 403 }));
    await expect(state.call()).rejects.toMatchObject({ code: "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE" });
    expect(state.revoked).toHaveBeenCalledOnce();
  });

  it("fails closed when a successful dispatch cannot confirm temporary capability revocation", async () => {
    const state = fixture();
    state.revoked.mockRejectedValueOnce(new Error("storage detail must not escape"));
    await expect(state.call()).rejects.toMatchObject({
      code: "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
      failureStage: "CAPABILITY_CLEANUP",
      httpStatus: 503,
    });
    expect(state.issued).toHaveBeenCalledOnce();
    expect(state.transport.fetch).toHaveBeenCalledOnce();
    expect(state.revoked).toHaveBeenCalledOnce();
  });

  it("reports revoke failure instead of masking it as the primary dispatch error", async () => {
    const state = fixture();
    state.transport.fetch.mockResolvedValueOnce(new Response("Access denied", { status: 403 }));
    state.revoked.mockRejectedValueOnce(new Error("storage detail must not escape"));
    await expect(state.call()).rejects.toMatchObject({
      code: "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
      failureStage: "CAPABILITY_CLEANUP",
      primaryFailureCode: "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE",
      httpStatus: 503,
    });
    expect(state.issued).toHaveBeenCalledOnce();
    expect(state.transport.fetch).toHaveBeenCalledOnce();
    expect(state.revoked).toHaveBeenCalledOnce();
  });

  it("rechecks authority immediately before dispatch, revokes on drift, and never fetches", async () => {
    const state = fixture();
    state.store.introspectCapability = vi.fn(async () => ({ ...state.snapshot, authorityRevision: state.snapshot.authorityRevision + 1 })) as never;
    await expect(state.call()).rejects.toMatchObject({
      code: "MANAGED_REPOSITORY_AUTHORITY_STALE",
      failureStage: "PRE_DISPATCH_RECHECK",
    });
    expect(state.issued).toHaveBeenCalledOnce();
    expect(state.revoked).toHaveBeenCalledOnce();
    expect(state.transport.fetch).not.toHaveBeenCalled();
  });

  it("labels a pre-issue CAPABILITY_STALE rejection as an authority binding failure", async () => {
    const state = fixture();
    state.issued.mockRejectedValueOnce(new CloudDomainError("CAPABILITY_STALE", "authority changed before issue", 409));
    await expect(state.call()).rejects.toMatchObject({ code: "CAPABILITY_STALE", failureStage: "AUTHORITY_BINDING" });
    expect(state.issued).toHaveBeenCalledOnce();
    expect(state.revoked).not.toHaveBeenCalled();
    expect(state.transport.fetch).not.toHaveBeenCalled();
  });

  it("returns the fresh policy only for the registered endpoint of the capability's device", async () => {
    const state = fixture();
    const devices = new InMemoryDeviceStore();
    devices.findEndpointRegistrationsByIdentity = async (id) => id === endpointIdentity ? [{
      id: "fixture-registration", deviceId, endpointIdentity, status: "ACTIVE",
      revokedAt: null, createdAt: Date.now(), updatedAt: Date.now(),
    }] : [];
    const app = buildCloudApp({
      deviceStore: devices, controlPlaneStore: state.store, providerStore: new InMemoryProviderCandidateStore([]),
      resolveMembership: async () => ({ membershipActive: false, role: "workspace_member" }),
    });
    try {
      const introspect = (payload: object) => app.inject({
        method: "POST", url: "/v1/control-capabilities/introspect",
        headers: { authorization: "Bearer " + "a".repeat(43) }, payload,
      });
      const legacy = await introspect({});
      expect(legacy.statusCode).toBe(200);
      expect(legacy.json()).toEqual(state.snapshot);
      const other = await introspect({ managedEndpointIdentity: "another_fixture_endpoint" });
      expect(other.statusCode).toBe(401);
      const current = await introspect({ managedEndpointIdentity: endpointIdentity });
      expect(current.statusCode).toBe(200);
      expect(current.json()).toMatchObject({
        snapshot: state.snapshot, capabilityPolicyV2: { snapshotVersion: 2, deviceId, repositoryId },
      });
      expect(state.policy).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
});
