import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { createPolicyContext } from "../src/policy.js";
import { FROZEN_TOOL_NAMES } from "../src/toolSurface.js";
import { PROJECTS_INTERACTIVE_SURFACE_URI } from "../src/apps/projectsInteractiveSurface.js";
import { PROJECTS_TOOL_NAMES } from "../src/projects/projectsMcp.js";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const projectId = "00000000-0000-4000-8000-000000000002";
const cardId = "00000000-0000-4000-8000-000000000003";
const fakeClient = {
  listProjects: async () => [{ id: projectId, organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, name: "Cloud project", createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
  createProject: async (_token: string, _workspace: string, name: string) => ({ id: projectId, organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, name, createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
  listProjectCards: async () => [{ id: cardId, organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, projectId, title: "Cloud card", createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null }],
  createProjectCard: async () => ({ id: cardId, organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, projectId, title: "Cloud card", createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null }),
  batchDeleteProjectCards: async () => ({ projectId, workspaceId, deletedCount: 1, cardIds: [cardId] }),
};

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try { const parsed = JSON.parse(line.slice(5).trim()); return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : []; } catch { return []; }
  });
}

async function withApp(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-projects-mcp-"));
  const app = createReadonlyApp(await createPolicyContext(parseConfig(["--root", root])), { projectsCloudClient: fakeClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>(resolve => server.close(() => resolve())); await fs.rm(root, { recursive: true, force: true }); }
}

async function post(baseUrl: string, pathName: string, payload: Record<string, unknown>, auth = true): Promise<{ status: number; body: string }> {
  const response = await fetch(`${baseUrl}${pathName}`, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(auth ? { authorization: "Bearer human-projects-test" } : {}) }, body: JSON.stringify(payload) });
  return { status: response.status, body: await response.text() };
}

test("Projects MCP lane is bearer-gated and exposes only the five Projects tools", async () => {
  await withApp(async baseUrl => {
    const missing = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, false);
    assert.equal(missing.status, 401);
    assert.match(missing.body, /AUTH_REQUIRED/);

    const listed = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.equal(listed.status, 200);
    const tools = (parseEvents(listed.body)[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(tools.map(tool => tool.name), PROJECTS_TOOL_NAMES);
    assert.ok(tools.every(tool => !(FROZEN_TOOL_NAMES as readonly string[]).includes(String(tool.name))));
    const readOnly = tools.find(tool => tool.name === "projects_list");
    assert.deepEqual(readOnly?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    const destructive = tools.find(tool => tool.name === "project_cards_batch_delete");
    assert.equal((destructive?.annotations as Record<string, unknown>)?.destructiveHint, true);
    for (const tool of tools) assert.equal((tool._meta as Record<string, unknown>)?.["openai/outputTemplate"], PROJECTS_INTERACTIVE_SURFACE_URI);
  });
});

test("Projects MCP resource and tool call remain separate from engineering /mcp", async () => {
  await withApp(async baseUrl => {
    const resources = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id: 3, method: "resources/list", params: {} });
    const resourceList = (parseEvents(resources.body)[0]?.result as { resources?: Array<Record<string, unknown>> } | undefined)?.resources ?? [];
    assert.ok(resourceList.some(resource => resource.uri === PROJECTS_INTERACTIVE_SURFACE_URI));
    const resourceRead = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: PROJECTS_INTERACTIVE_SURFACE_URI } });
    const contents = (parseEvents(resourceRead.body)[0]?.result as { contents?: Array<Record<string, unknown>> } | undefined)?.contents ?? [];
    assert.equal(contents[0]?.uri, PROJECTS_INTERACTIVE_SURFACE_URI);
    assert.match(String(contents[0]?.text), /Cloud-backed cards/);
    const read = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "projects_list", arguments: { workspaceId, limit: 10 } } });
    const result = parseEvents(read.body)[0]?.result as { structuredContent?: { projects?: unknown[] } } | undefined;
    assert.equal(result?.structuredContent?.projects?.length, 1);

    const engineering = await post(baseUrl, "/mcp", { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} }, false);
    assert.equal(engineering.status, 200);
    const engineeringTools = (parseEvents(engineering.body)[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(engineeringTools.map(tool => tool.name).sort(), [...FROZEN_TOOL_NAMES].sort());
    assert.equal(engineeringTools.some(tool => tool.name === "projects_list"), false);
  });
});
