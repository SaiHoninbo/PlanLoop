import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createProjectsApp, parseProjectsRuntimeConfig } from "../src/projectsRuntime.js";
import { ProjectsCloudError } from "../src/projects/projectsCloudClient.js";
import { PROJECTS_TOOL_NAMES, PROJECTS_TOOL_SECURITY_SCHEMES } from "../src/projects/projectsMcp.js";

const fakeClient = {
  validateHumanIdentity: async () => undefined,
  listProjects: async () => [],
  createProject: async () => ({ id: "00000000-0000-4000-8000-000000000001", organizationId: "00000000-0000-4000-8000-000000000002", workspaceId: "00000000-0000-4000-8000-000000000003", name: "Project", createdByUserId: "00000000-0000-4000-8000-000000000004", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
  listProjectCards: async () => [],
  createProjectCard: async () => ({ id: "00000000-0000-4000-8000-000000000005", organizationId: "00000000-0000-4000-8000-000000000002", workspaceId: "00000000-0000-4000-8000-000000000003", projectId: "00000000-0000-4000-8000-000000000001", title: "Card", createdByUserId: "00000000-0000-4000-8000-000000000004", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null }),
  batchDeleteProjectCards: async () => ({ projectId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-000000000003", deletedCount: 1, cardIds: ["00000000-0000-4000-8000-000000000005"] }),
};

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try { const parsed = JSON.parse(line.slice(5).trim()); return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : []; } catch { return []; }
  });
}

async function withApp(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "http://127.0.0.1:8790", cloudClient: fakeClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

async function post(baseUrl: string, body: Record<string, unknown>, auth = true): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(auth ? { authorization: "Bearer standalone-test" } : {}) },
    body: JSON.stringify(body),
  });
}

test("standalone Projects runtime exposes health and exactly five bearer-gated tools without a filesystem root", async () => {
  await withApp(async baseUrl => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok", service: "planloop-projects", endpoint: "/mcp", toolCount: 5 });

    const missing = await post(baseUrl, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, false);
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("www-authenticate"), 'Bearer realm="planloop-projects"');
    assert.match(await missing.text(), /AUTH_REQUIRED/);
    const malformed = await fetch(`${baseUrl}/mcp`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json", authorization: "Bearer " }, body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list", params: {} }) });
    assert.equal(malformed.status, 401);
    assert.match(malformed.headers.get("www-authenticate") ?? "", /Bearer realm="planloop-projects"/);

    const listed = await post(baseUrl, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.equal(listed.status, 200);
    const listedBody = await listed.text();
    const tools = (parseEvents(listedBody)[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(tools.map(tool => tool.name), PROJECTS_TOOL_NAMES);
    assert.equal(tools.length, 5);
    assert.deepEqual(tools.map(tool => tool.securitySchemes), PROJECTS_TOOL_NAMES.map(() => PROJECTS_TOOL_SECURITY_SCHEMES));
    assert.ok(tools.every(tool => JSON.stringify((tool._meta as Record<string, unknown> | undefined)?.securitySchemes).includes('"oauth2"')));
  });
});

test("standalone Projects runtime does not expose the engineering or compatibility route", async () => {
  await withApp(async baseUrl => {
    const engineering = await fetch(`${baseUrl}/projects/mcp`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    assert.equal(engineering.status, 404);
  });
});

test("standalone Projects runtime publishes protected-resource metadata only when an OAuth issuer is configured", async () => {
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", oauthIssuer: "https://identity.example.test", oauthScopes: ["openid", "profile"], cloudClient: fakeClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    const metadata = await fetch(`http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), {
      resource: "https://projects.example.test/mcp",
      authorization_servers: ["https://identity.example.test"],
      scopes_supported: ["openid", "profile"],
      bearer_methods_supported: ["header"],
    });
    const spoofed = await fetch(`http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource/mcp`, { headers: { host: "attacker.example.test" } });
    assert.equal((await spoofed.json()).resource, "https://projects.example.test/mcp");
    const missing = await fetch(`http://127.0.0.1:${address.port}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(missing.status, 401);
    assert.match(missing.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp"/);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("standalone Projects runtime config requires explicit opt-in for public bind", () => {
  assert.throws(() => parseProjectsRuntimeConfig(["--host", "0.0.0.0"]), /unsafe-allow-public-bind/);
  assert.equal(parseProjectsRuntimeConfig(["--host", "0.0.0.0", "--public-origin", "https://projects.example.test", "--unsafe-allow-public-bind"]).host, "0.0.0.0");
});

test("standalone Projects runtime validates the bearer before MCP transport", async () => {
  let toolCalls = 0;
  const invalidClient = {
    ...fakeClient,
    validateHumanIdentity: async () => { throw new ProjectsCloudError("AUTH_REQUIRED", "Cloud authentication was rejected.", 401); },
    listProjects: async () => { toolCalls += 1; return []; },
  };
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", oauthIssuer: "https://identity.example.test", cloudClient: invalidClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try {
    const response = await post(`http://127.0.0.1:${address.port}`, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp"/);
    assert.equal(toolCalls, 0);
    const spoofed = await fetch(`http://127.0.0.1:${address.port}/mcp`, { method: "POST", headers: { host: "attacker.example.test", authorization: "Bearer standalone-test", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) });
    assert.equal(spoofed.status, 401);
    assert.match(spoofed.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp"/);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("standalone Projects runtime fails closed with 503 when Cloud identity validation is unavailable", async () => {
  const unavailableClient = { ...fakeClient, validateHumanIdentity: async () => { throw new ProjectsCloudError("CLOUD_UNAVAILABLE", "unavailable", 503); } };
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", cloudClient: unavailableClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try {
    const response = await post(`http://127.0.0.1:${address.port}`, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    assert.equal(response.status, 503);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("standalone Projects tool results emit canonical OAuth challenge only for AUTH_REQUIRED", async () => {
  const authErrorClient = {
    ...fakeClient,
    listProjects: async () => { throw new ProjectsCloudError("AUTH_REQUIRED", "stale", 401); },
  };
  const forbiddenClient = {
    ...fakeClient,
    listProjects: async () => { throw new ProjectsCloudError("FORBIDDEN", "denied", 403); },
  };
  for (const [client, expectedChallenge] of [[authErrorClient, true], [forbiddenClient, false]] as const) {
    const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", oauthIssuer: "https://identity.example.test", cloudClient: client as never });
    const server = await new Promise<http.Server>((resolveServer, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolveServer(candidate)); candidate.once("error", reject); });
    const address = server.address(); assert.ok(address && typeof address === "object");
    try {
      const response = await post(`http://127.0.0.1:${address.port}`, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "projects_list", arguments: { workspaceId: "00000000-0000-4000-8000-000000000003", limit: 10 } } });
      assert.equal(response.status, 200);
      const result = parseEvents(await response.text())[0]?.result as { isError?: boolean; _meta?: Record<string, unknown> } | undefined;
      assert.equal(result?.isError, true);
      const challenge = (result?._meta?.["mcp/www_authenticate"] as string[] | undefined)?.[0];
      if (expectedChallenge) {
        assert.match(challenge ?? "", /^Bearer resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp", error="invalid_token", error_description="Authentication is required"$/);
        assert.doesNotMatch(challenge ?? "", /standalone-test|stale/);
      } else {
        assert.equal(challenge, undefined);
      }
    } finally { await new Promise<void>(resolveServer => server.close(() => resolveServer())); }
  }
});
