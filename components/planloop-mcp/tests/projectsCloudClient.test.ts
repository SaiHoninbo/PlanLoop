import test from "node:test";
import assert from "node:assert/strict";
import { ProjectsCloudClient, ProjectsCloudError } from "../src/projects/projectsCloudClient.js";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const projectId = "00000000-0000-4000-8000-000000000002";
const token = "Bearer human-token-never-returned";
const project = { id: projectId, organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, name: "Cloud", createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
const card = { id: "00000000-0000-4000-8000-000000000003", organizationId: project.organizationId, workspaceId, projectId, title: "Card", createdByUserId: project.createdByUserId, createdAt: project.createdAt, updatedAt: project.updatedAt, deletedAt: null };

function response(payload: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" }, ...init });
}

test("Projects Cloud client uses request-scoped bearer and bounded list calls", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = new ProjectsCloudClient({ baseUrl: "https://projects.example.test", fetchImpl: async (input, init) => { calls.push({ url: String(input), init: init ?? {} }); return response({ projects: [project] }); } });
  const rows = await client.listProjects(token, workspaceId, 7);
  assert.equal(rows[0]?.id, projectId);
  assert.match(calls[0].url, /workspaceId=.*&limit=7$/);
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, token);
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].init.credentials, "omit");
});

test("Projects Cloud client validates human identity without returning identity payload", async () => {
  const calls: Array<{ path: string; method?: string; authorization?: string }> = [];
  const client = new ProjectsCloudClient({ baseUrl: "https://projects.example.test", fetchImpl: async (input, init) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: init?.method, authorization: (init?.headers as Record<string, string>).authorization });
    return response({ identity: { organizationId: "00000000-0000-4000-8000-000000000004", subject: "opaque" } });
  } });
  assert.equal(await client.validateHumanIdentity(token), undefined);
  assert.deepEqual(calls, [{ path: "/v1/identity/validate", method: "POST", authorization: token }]);
});

test("Projects Cloud client normalizes status failures without exposing bearer", async () => {
  for (const [status, code] of [[401, "AUTH_REQUIRED"], [403, "FORBIDDEN"], [404, "NOT_FOUND"], [409, "CONFLICT"], [503, "CLOUD_UNAVAILABLE"]] as const) {
    const client = new ProjectsCloudClient({ baseUrl: "https://projects.example.test", fetchImpl: async () => response({ error: "server detail" }, { status }) });
    await assert.rejects(client.createProject(token, workspaceId, "Name"), error => {
      assert.ok(error instanceof ProjectsCloudError);
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /human-token/);
      return true;
    });
  }
});

test("Projects Cloud client fails closed for malformed, oversized, and timed out responses", async () => {
  const malformed = new ProjectsCloudClient({ baseUrl: "https://projects.example.test", fetchImpl: async () => response({ projects: [{ nope: true }] }) });
  await assert.rejects(malformed.listProjects(token, workspaceId), (error: unknown) => error instanceof ProjectsCloudError && error.code === "CLOUD_RESPONSE_INVALID");

  const oversized = new ProjectsCloudClient({ baseUrl: "https://projects.example.test", maxResponseBytes: 1024, fetchImpl: async () => response({ projects: [project] }, { headers: { "content-length": "2048" } }) });
  await assert.rejects(oversized.listProjects(token, workspaceId), (error: unknown) => error instanceof ProjectsCloudError && error.code === "CLOUD_RESPONSE_INVALID");

  const timeout = new ProjectsCloudClient({ baseUrl: "https://projects.example.test", timeoutMs: 100, fetchImpl: async (_input, init) => await new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))); }) });
  await assert.rejects(timeout.listProjects(token, workspaceId), (error: unknown) => error instanceof ProjectsCloudError && error.code === "CLOUD_TIMEOUT");
  assert.throws(() => new ProjectsCloudClient({ baseUrl: "https://projects.example.test" }).listProjectCards(token, projectId, workspaceId, 0), (error: unknown) => error instanceof ProjectsCloudError && error.code === "CLOUD_REQUEST_FAILED");
});

test("Projects Cloud client validates write response contracts", async () => {
  let call = 0;
  const client = new ProjectsCloudClient({ baseUrl: "https://projects.example.test", fetchImpl: async () => { call += 1; return call === 1 ? response(project) : call === 2 ? response(card) : response({ projectId, workspaceId, deletedCount: 1, cardIds: [card.id] }); } });
  assert.equal((await client.createProject(token, workspaceId, "Cloud")).id, projectId);
  assert.equal((await client.createProjectCard(token, projectId, workspaceId, "Card")).id, card.id);
  assert.equal((await client.batchDeleteProjectCards(token, projectId, workspaceId, [card.id])).deletedCount, 1);
});
