import { describe, expect, it, vi } from "vitest";
import { MANAGED_REPOSITORY_CAPABILITY_HEADER } from "@planloop/shared-contracts";
import { deriveCloudflareManagedTransportRoute, type CloudflareManagedTransportBinding } from "../src/cloudflareManagedTransportProvider.js";
import type { ControlPlaneStore } from "../src/controlPlaneService.js";
import { callManagedRepositoryTool, type ManagedRepositoryToolRequest } from "../src/managedRepositoryTools.js";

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
    status: "ACTIVE", currentGoalRepoBinding: { sessionId, repositoryId, authorityRevision: snapshot.authorityRevision },
    device: { endpointRegistration: { endpointIdentity } },
  };
  const sessions = vi.fn(async () => [session]);
  const prisma = {
    controlSession: { findMany: sessions },
    $transaction: async (work: (model: unknown) => unknown) => work({
      device: { findUnique: async () => ({
        workspaceId: authority.workspaceId, membershipId: authority.membershipId, status: "ACTIVE",
        desktopLeaseExpiresAt: new Date(expiresAt), workspace: { active: true, organization: { active: true }, registryRevision: 2 },
      }) },
      membership: { findUnique: async () => ({ status: "ACTIVE" }) },
      deviceRepositoryLocation: { findMany: async () => [{
        workspaceId: authority.workspaceId, membershipId: authority.membershipId, deviceId, repositoryId,
        id: "location-1", canonicalRepoPathHash: snapshot.canonicalRepoPathHash, observedAt: new Date(issuedAt), locationRevision: 1,
        repository: { displayName: "PlanLoop", normalizedRemoteIdentity: "https://example.test/planloop", defaultBranch: "main",
          repositoryAliases: [{ kind: "CANONICAL", alias: "planloop" }] },
      }] },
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
    bindings: { find: vi.fn(async () => binding), save: vi.fn() },
    fetch,
  };
  return { session, sessions, binding, transport, issued, revoked, policy,
    call: (input = request) => callManagedRepositoryTool(prisma as never, store, transport, authority, input) };
}

describe("workspace MCP managed repository routing", () => {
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
});

