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
import { ProjectsCloudError } from "../src/projects/projectsCloudClient.js";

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

async function withCustomApp(projectsCloudClient: unknown, run: (baseUrl: string) => Promise<void>, authorizeOperation?: (operation: string) => Promise<boolean> | boolean): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-projects-mcp-"));
  const app = createReadonlyApp(await createPolicyContext(parseConfig(["--root", root])), { projectsCloudClient: projectsCloudClient as never, authorizeOperation });
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>(resolve => server.close(() => resolve())); await fs.rm(root, { recursive: true, force: true }); }
}

async function withApp(run: (baseUrl: string) => Promise<void>): Promise<void> {
  await withCustomApp(fakeClient, run);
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
    assert.match(String(readOnly?.description), /resolve the available Cloud-authoritative Projects/);
    const cardsRead = tools.find(tool => tool.name === "project_cards_list");
    assert.match(String(cardsRead?.description), /before modifying a Project and again afterward/);
    const cardCreate = tools.find(tool => tool.name === "project_card_create");
    assert.match(String(cardCreate?.description), /repeatedly in the same user task/);
    const destructive = tools.find(tool => tool.name === "project_cards_batch_delete");
    assert.equal((destructive?.annotations as Record<string, unknown>)?.destructiveHint, true);
    assert.match(String(destructive?.description), /exact Card IDs returned by project_cards_list/);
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

test("Projects operations honor the injected capability admission and fail closed before Cloud", async () => {
  const calls: string[] = [];
  await withCustomApp({
    ...fakeClient,
    listProjects: async () => { calls.push("projects_list"); return fakeClient.listProjects(); },
    createProject: async (...args: Parameters<typeof fakeClient.createProject>) => { calls.push("project_create"); return fakeClient.createProject(...args); },
  }, async baseUrl => {
    const denied = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id: 18, method: "tools/call", params: { name: "project_create", arguments: { workspaceId, name: "Denied" } } });
    assert.equal(denied.status, 200);
    assert.match(denied.body, /FORBIDDEN/);
    assert.deepEqual(calls, []);
    const allowed = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id: 19, method: "tools/call", params: { name: "projects_list", arguments: { workspaceId, limit: 10 } } });
    assert.equal(allowed.status, 200);
    assert.doesNotMatch(allowed.body, /FORBIDDEN/);
    assert.deepEqual(calls, ["projects_list"]);
  }, operation => operation === "projects.projects_list");
});

test("deterministic model-like workflow repeats single-card creates, recovers from partial failure, and reconciles exact IDs", async () => {
  const initialCards = new Map<string, Record<string, unknown>>([
    ["00000000-0000-4000-8000-000000000010", { id: "00000000-0000-4000-8000-000000000010", organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, projectId, title: "Verify OAuth", createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null }],
    ["00000000-0000-4000-8000-000000000011", { id: "00000000-0000-4000-8000-000000000011", organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, projectId, title: "Web ChatGPT test", createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null }],
  ]);
  let nextCard = 12;
  let failRecoveryCreate = true;
  const createTitles: string[] = [];
  const workflowClient = {
    ...fakeClient,
    listProjectCards: async () => [...initialCards.values()],
    createProjectCard: async (_token: string, _project: string, _workspace: string, title: string) => {
      createTitles.push(title);
      if (title === "Record audit readback" && failRecoveryCreate) {
        failRecoveryCreate = false;
        throw new ProjectsCloudError("CLOUD_TIMEOUT", "temporary failure", 503);
      }
      const id = `00000000-0000-4000-8000-${String(nextCard++).padStart(12, "0")}`;
      const card = { id, organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, projectId, title, createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null };
      initialCards.set(id, card);
      return card;
    },
    batchDeleteProjectCards: async (_token: string, _project: string, _workspace: string, cardIds: string[]) => {
      for (const id of cardIds) initialCards.delete(id);
      return { projectId, workspaceId, deletedCount: cardIds.length, cardIds };
    },
  };

  await withCustomApp(workflowClient, async baseUrl => {
    const call = async (name: string, args: Record<string, unknown>, id: number): Promise<Record<string, unknown>> => {
      const response = await post(baseUrl, "/projects/mcp", { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      assert.equal(response.status, 200);
      const result = parseEvents(response.body)[0]?.result;
      assert.ok(result && typeof result === "object");
      return result as Record<string, unknown>;
    };
    const listCards = async (id: number): Promise<Array<Record<string, unknown>>> => {
      const result = await call("project_cards_list", { projectId, workspaceId, limit: 100 }, id);
      assert.equal(result.isError, undefined);
      const cards = (result.structuredContent as { cards?: Array<Record<string, unknown>> } | undefined)?.cards;
      assert.ok(Array.isArray(cards));
      return cards;
    };

    const projects = await call("projects_list", { workspaceId, limit: 10 }, 9);
    assert.equal(projects.isError, undefined);
    assert.equal((projects.structuredContent as { projects?: unknown[] } | undefined)?.projects?.length, 1);
    const before = await listCards(10);
    assert.equal(before.length, 2);
    const firstCreate = await call("project_card_create", { projectId, workspaceId, title: "Deploy Projects runtime" }, 11);
    assert.equal(firstCreate.isError, undefined);
    const secondCreate = await call("project_card_create", { projectId, workspaceId, title: "Run live Web ChatGPT E2E" }, 12);
    assert.equal(secondCreate.isError, undefined);
    const partialFailure = await call("project_card_create", { projectId, workspaceId, title: "Record audit readback" }, 13);
    assert.equal(partialFailure.isError, true);
    const afterFailure = await listCards(14);
    assert.equal(afterFailure.length, 4);
    const recoveryCreate = await call("project_card_create", { projectId, workspaceId, title: "Record audit readback" }, 15);
    assert.equal(recoveryCreate.isError, undefined);

    const duplicate = afterFailure.find(card => card.title === "Verify OAuth");
    assert.ok(duplicate && typeof duplicate.id === "string");
    const deleteResult = await call("project_cards_batch_delete", { projectId, workspaceId, cardIds: [duplicate.id as string] }, 16);
    assert.equal(deleteResult.isError, undefined);
    assert.equal((deleteResult.structuredContent as { deletedCount?: number } | undefined)?.deletedCount, 1);

    const after = await listCards(17);
    assert.equal(after.length, before.length + 3 - 1);
    assert.equal(after.some(card => card.id === duplicate.id), false);
    assert.deepEqual(createTitles, ["Deploy Projects runtime", "Run live Web ChatGPT E2E", "Record audit readback", "Record audit readback"]);
  });
});
