import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createSecretKey } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const ownerUserId = "00000000-0000-4000-8000-000000000003";
const enrollmentSecret = createSecretKey(Buffer.from("planloop-projects-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "00000000-0000-4000-8000-000000000010",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: enrollmentSecret,
};

async function token(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, "human-subject");
}

function makeDb() {
  const state: any = {
    organizations: [{ id: organizationId, active: true }],
    workspaces: [{ id: workspaceId, organizationId, active: true }],
    memberships: [{ id: "00000000-0000-4000-8000-000000000011", userId: ownerUserId, workspaceId, role: "workspace_owner", status: "ACTIVE" }],
    projects: [],
    cards: [],
    audits: [],
  };
  const db: any = {
    organization: { findUnique: async ({ where }: any) => state.organizations.find((row: any) => row.id === where.id) ?? null },
    workspace: { findUnique: async ({ where }: any) => state.workspaces.find((row: any) => row.id === where.id) ?? null },
    membership: { findFirst: async ({ where }: any) => state.memberships.find((row: any) => row.userId === where.userId && row.workspaceId === where.workspaceId && row.status === where.status) ?? null },
    project: {
      create: async ({ data }: any) => { const now = new Date(); const row = { ...data, createdAt: now, updatedAt: now }; state.projects.push(row); return row; },
      findFirst: async ({ where }: any) => state.projects.find((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      findMany: async ({ where }: any) => state.projects.filter((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)),
    },
    projectCard: {
      create: async ({ data }: any) => { const now = new Date(); const row = { ...data, createdAt: now, updatedAt: now, deletedAt: null }; state.cards.push(row); return row; },
      findMany: async ({ where }: any) => state.cards.filter((row: any) => {
        if (where.id?.in && !where.id.in.includes(row.id)) return false;
        return Object.entries(where).every(([key, value]) => {
          if (key === "id") return true;
          if (value === null) return row[key] === null;
          return row[key] === value;
        });
      }),
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.cards) {
          if (where.id?.in && !where.id.in.includes(row.id)) continue;
          if (row.organizationId !== where.organizationId || row.workspaceId !== where.workspaceId || row.projectId !== where.projectId || row.deletedAt !== null) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    auditEvent: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
    $transaction: async (callback: (tx: any) => unknown) => callback(db),
  };
  return { db, state };
}

function makeApp(db: any, membershipActive = true, oauthConfigured = true, nativeHumanAuth = createNativeApiTestRuntime(provider.organizationId)) {
  if (!oauthConfigured) nativeHumanAuth.config.issuer = "";
  return buildCloudApp({
    nativeHumanAuth,
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    projectsPrisma: db,
    projectsMcpPublicOrigin: "https://cloud.example.test",
    resolveMembership: async () => ({ membershipActive, role: "workspace_owner", userId: membershipActive ? ownerUserId : undefined }),
  });
}

describe("Projects Cloud HTTP API", () => {
  it("creates, reads, cards, and batch-deletes through the authenticated routes", async () => {
    const { db } = makeDb();
    const app = makeApp(db);
    const authorization = `Bearer ${await token()}`;

    const created = await app.inject({ method: "POST", url: "/v1/projects", headers: { authorization }, payload: { workspaceId, name: "Projects API" } });
    expect(created.statusCode).toBe(201);
    const project = created.json();
    expect(project).toMatchObject({ organizationId, workspaceId, name: "Projects API", createdByUserId: ownerUserId });

    const listed = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}`, headers: { authorization } });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().projects).toHaveLength(1);
    const bounded = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}&limit=1`, headers: { authorization } });
    expect(bounded.statusCode).toBe(200);
    expect(bounded.json().projects).toHaveLength(1);
    const invalidLimit = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}&limit=0`, headers: { authorization } });
    expect(invalidLimit.statusCode).toBe(400);

    const cardResponse = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards`, headers: { authorization }, payload: { workspaceId, title: "First card" } });
    expect(cardResponse.statusCode).toBe(201);
    const card = cardResponse.json();
    expect(card).toMatchObject({ projectId: project.id, title: "First card", createdByUserId: ownerUserId });

    const cards = await app.inject({ method: "GET", url: `/v1/projects/${project.id}/cards?workspaceId=${workspaceId}`, headers: { authorization } });
    expect(cards.statusCode).toBe(200);
    expect(cards.json().cards).toHaveLength(1);

    const deleted = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards/batch-delete`, headers: { authorization }, payload: { workspaceId, cardIds: [card.id] } });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toMatchObject({ projectId: project.id, workspaceId, deletedCount: 1, cardIds: [card.id] });

    const empty = await app.inject({ method: "GET", url: `/v1/projects/${project.id}/cards?workspaceId=${workspaceId}`, headers: { authorization } });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().cards).toEqual([]);
    await app.close();
  });

  it("rejects blank and overlength card input at the HTTP boundary", async () => {
    const { db } = makeDb();
    const app = makeApp(db);
    const authorization = `Bearer ${await token()}`;
    const blank = await app.inject({ method: "POST", url: "/v1/projects", headers: { authorization }, payload: { workspaceId, name: "   " } });
    expect(blank.statusCode).toBe(400);
    expect(blank.json()).toEqual({ error: "INVALID_REQUEST" });

    const created = await app.inject({ method: "POST", url: "/v1/projects", headers: { authorization }, payload: { workspaceId, name: "Bounded" } });
    const project = created.json();
    const tooLong = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards`, headers: { authorization }, payload: { workspaceId, title: "x".repeat(121) } });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json()).toEqual({ error: "INVALID_REQUEST" });
    const duplicate = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards/batch-delete`, headers: { authorization }, payload: { workspaceId, cardIds: ["00000000-0000-4000-8000-000000000099", "00000000-0000-4000-8000-000000000099"] } });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json()).toEqual({ error: "INVALID_REQUEST" });
    await app.close();
  });

  it("preserves OAuth metadata and the unauthenticated challenge on the in-process MCP route", async () => {
    const { db } = makeDb();
    const app = makeApp(db);
    const standardMetadata = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" });
    const mcpMetadata = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource/mcp" });
    expect(standardMetadata.statusCode).toBe(200);
    expect(mcpMetadata.statusCode).toBe(200);
    expect(mcpMetadata.json()).toEqual({
      resource: "https://cloud.example.test/mcp",
      authorization_servers: ["https://planloop.example.test"],
      scopes_supported: ["openid", "profile"],
      bearer_methods_supported: ["header"],
    });
    expect(standardMetadata.json()).toEqual(mcpMetadata.json());

    const unauthorized = await app.inject({
      method: "POST",
      url: "/mcp",
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers["www-authenticate"]).toBe('Bearer realm="planloop-projects", resource_metadata="https://cloud.example.test/.well-known/oauth-protected-resource/mcp"');
    expect(unauthorized.json()).toEqual({ error: "AUTH_REQUIRED" });
    expect((await app.inject({ method: "GET", url: "/mcp" })).statusCode).toBe(405);
    expect((await app.inject({ method: "DELETE", url: "/mcp" })).statusCode).toBe(405);
    await app.close();
  });

  it("does not advertise protected-resource metadata when OAuth is not configured", async () => {
    const { db } = makeDb();
    const app = makeApp(db, true, false);
    const standardMetadata = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" });
    const mcpMetadata = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource/mcp" });
    expect(standardMetadata.statusCode).toBe(503);
    expect(standardMetadata.json()).toEqual({ error: "OAUTH_NOT_CONFIGURED" });
    expect(mcpMetadata.statusCode).toBe(503);
    expect(mcpMetadata.json()).toEqual({ error: "OAUTH_NOT_CONFIGURED" });

    const unauthorized = await app.inject({
      method: "POST",
      url: "/mcp",
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.json()).toEqual({ error: "AUTH_REQUIRED" });
    expect(unauthorized.headers["www-authenticate"]).toBe('Bearer realm="planloop-projects"');
    expect(unauthorized.headers["www-authenticate"]).not.toContain("resource_metadata");
    expect((await app.inject({ method: "GET", url: "/mcp" })).statusCode).toBe(405);
    await app.close();
  });

  it("releases the MCP request slot and contains setup failures", async () => {
    const { db } = makeDb();
    const app = makeApp(db);
    const authorization = `Bearer ${await token()}`;
    const registerResource = vi.spyOn(McpServer.prototype, "registerResource");
    registerResource.mockImplementation(() => { throw new Error("injected MCP setup failure"); });

    try {
      for (let attempt = 0; attempt < 32; attempt += 1) {
        const failedSetup = await app.inject({
          method: "POST",
          url: "/mcp",
          headers: { authorization },
          payload: { jsonrpc: "2.0", id: `setup-${attempt}`, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "setup-failure-test", version: "1" } } },
        });
        expect(failedSetup.statusCode).toBe(500);
        expect(failedSetup.json()).toEqual({ error: "PROJECTS_MCP_UNAVAILABLE" });
      }
    } finally {
      registerResource.mockRestore();
    }

    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "projects-mcp-after-setup-failure", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
      requestInit: { headers: { authorization } },
    });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools).toHaveLength(5);
      expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    } finally {
      await client.close();
      await app.close();
    }
  });

  it("serves all five Projects tools through shared Cloud auth and operations with REST-parity readbacks", async () => {
    const { db } = makeDb();
    const app = makeApp(db);
    const authorization = `Bearer ${await token()}`;
    const originalFetch = globalThis.fetch.bind(globalThis);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => originalFetch(input, init));
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "projects-mcp-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
      requestInit: { headers: { authorization } },
      fetch: originalFetch,
    });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map(tool => tool.name)).toEqual([
        "projects_list",
        "project_create",
        "project_cards_list",
        "project_card_create",
        "project_cards_batch_delete",
      ]);
      const wireList = await originalFetch(`${address}/mcp`, {
        method: "POST",
        headers: { authorization, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "wire-tools-list", method: "tools/list", params: {} }),
      });
      expect(wireList.status).toBe(200);
      const wireBody = await wireList.text();
      const wireDataLine = wireBody.split(/\r?\n/u).find(line => line.startsWith("data:"));
      const wirePayload = JSON.parse(wireDataLine ? wireDataLine.slice("data:".length).trim() : wireBody) as { result: { tools: Array<{ securitySchemes?: unknown }> } };
      expect(wirePayload.result.tools).toHaveLength(5);
      for (const tool of wirePayload.result.tools) expect(tool.securitySchemes).toEqual([{ type: "oauth2", scopes: ["openid", "profile"] }]);

      const listed = await client.callTool({ name: "projects_list", arguments: { workspaceId, limit: 20 } });
      expect(listed.isError).not.toBe(true);
      expect(listed.structuredContent).toEqual({ projects: [] });

      const created = await client.callTool({ name: "project_create", arguments: { workspaceId, name: "MCP parity" } });
      const project = (created.structuredContent as { project: { id: string } }).project;
      const restProjects = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}`, headers: { authorization } });
      expect(restProjects.statusCode).toBe(200);
      expect((restProjects.json().projects as Array<{ id: string }>).find(item => item.id === project.id)).toEqual(project);

      const emptyCards = await client.callTool({ name: "project_cards_list", arguments: { projectId: project.id, workspaceId } });
      expect(emptyCards.structuredContent).toEqual({ cards: [] });
      const cardCreated = await client.callTool({ name: "project_card_create", arguments: { projectId: project.id, workspaceId, title: "MCP card" } });
      const card = (cardCreated.structuredContent as { card: { id: string; title: string } }).card;
      const restCards = await app.inject({ method: "GET", url: `/v1/projects/${project.id}/cards?workspaceId=${workspaceId}`, headers: { authorization } });
      expect(restCards.statusCode).toBe(200);
      expect(restCards.json().cards).toEqual([card]);

      const deleted = await client.callTool({ name: "project_cards_batch_delete", arguments: { projectId: project.id, workspaceId, cardIds: [card.id] } });
      expect(deleted.structuredContent).toEqual({ projectId: project.id, workspaceId, deletedCount: 1, cardIds: [card.id] });
      const restDelete = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards/batch-delete`, headers: { authorization }, payload: { workspaceId, cardIds: [card.id] } });
      // The REST route observes the already deleted card and reports its canonical conflict.
      expect(restDelete.statusCode).toBe(404);
      expect(restDelete.json()).toEqual({ error: "PROJECT_CARD_NOT_FOUND" });
      const restCardCreated = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards`, headers: { authorization }, payload: { workspaceId, title: "REST parity card" } });
      expect(restCardCreated.statusCode).toBe(201);
      const restCard = restCardCreated.json();
      const restSuccessfulDelete = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards/batch-delete`, headers: { authorization }, payload: { workspaceId, cardIds: [restCard.id] } });
      expect(restSuccessfulDelete.statusCode).toBe(200);
      expect(restSuccessfulDelete.json()).toEqual({ projectId: project.id, workspaceId, deletedCount: 1, cardIds: [restCard.id] });
      const afterDelete = await client.callTool({ name: "project_cards_list", arguments: { projectId: project.id, workspaceId } });
      expect(afterDelete.structuredContent).toEqual({ cards: [] });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await client.close();
      fetchSpy.mockRestore();
      await app.close();
    }
  });

  it("isolates the ChatGPT MCP resource audience from the existing Desktop audience", async () => {
    const { db, state } = makeDb();
    const resource = "https://cloud.example.test/mcp";
    const mcpClient = {
      clientId: "chatgpt-staging-test-client",
      redirectUri: "https://chatgpt.com/connector/oauth/test-callback-id",
      resource,
    };
    const nativeHumanAuth = createNativeApiTestRuntime(provider.organizationId);
    nativeHumanAuth.config.chatgptMcpClient = mcpClient;
    const app = makeApp(db, true, true, nativeHumanAuth);
    const mcpToken = await issueNativeApiTestBearer(provider.organizationId, "human-subject", {}, mcpClient);
    const desktopToken = await token();

    const mcpRestRequest = await app.inject({
      method: "POST", url: "/v1/projects", headers: { authorization: `Bearer ${mcpToken}` },
      payload: { workspaceId, name: "must not be created by an MCP-only token" },
    });
    expect(mcpRestRequest.statusCode).toBe(401);
    expect(state.projects).toHaveLength(0);

    const desktopRestRequest = await app.inject({
      method: "POST", url: "/v1/projects", headers: { authorization: `Bearer ${desktopToken}` },
      payload: { workspaceId, name: "Desktop audience remains valid" },
    });
    expect(desktopRestRequest.statusCode).toBe(201);

    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const acceptedClient = new Client({ name: "mcp-audience-test", version: "1.0.0" });
    const acceptedTransport = new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${mcpToken}` } },
    });
    const rejectedClient = new Client({ name: "desktop-audience-rejection-test", version: "1.0.0" });
    const rejectedTransport = new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${desktopToken}` } },
    });
    try {
      await acceptedClient.connect(acceptedTransport);
      expect((await acceptedClient.listTools()).tools).toHaveLength(5);
      await expect(rejectedClient.connect(rejectedTransport)).rejects.toThrow();
    } finally {
      await Promise.allSettled([acceptedClient.close(), rejectedClient.close()]);
      await app.close();
    }
  });

  it("keeps Cloud membership rejection aligned with the REST authorization result", async () => {
    const { db } = makeDb();
    const app = makeApp(db, false);
    const authorization = `Bearer ${await token()}`;
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "projects-mcp-denied-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
      requestInit: { headers: { authorization } },
    });
    try {
      await client.connect(transport);
      const result = await client.callTool({ name: "projects_list", arguments: { workspaceId } });
      expect(result.isError).toBe(true);
      expect(result.content).toContainEqual({ type: "text", text: JSON.stringify({ error: "FORBIDDEN" }) });
      const rest = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}`, headers: { authorization } });
      expect(rest.statusCode).toBe(403);
      expect(rest.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    } finally {
      await client.close();
      await app.close();
    }
  });
});
