import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { parseConfig } from "../src/config.js";
import {
  ControlledAuthorityError,
  createMcpTraceChannel,
  parseCapabilityBearer,
  parseCloudflareAccessAssertion,
} from "../src/controlledAuthority.js";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { resolvePluginMcpOAuth } from "../src/pluginAuth.js";
import {
  createControlledPolicyContext,
  createPolicyContext,
  isMultiRoot,
  parseScopedPath,
  PolicyError,
} from "../src/policy.js";
import { createReadonlyApp } from "../src/index.js";
import type { AuthoritativeGoalRepoBindingReadback, ControlAuthoritySnapshot } from "@planloop/shared-contracts";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";

const VALID_TOKEN = "capability_12345678901234567890";
const TRACE_REQUEST_ID = "00000000-0000-4000-8000-000000000000";

function makeAuthority(
  overrides: Partial<ControlAuthoritySnapshot> = {},
): ControlAuthoritySnapshot {
  return {
    snapshotVersion: 1,
    sessionId: "session-1",
    workspaceId: "workspace-1",
    deviceId: "device-1",
    repositoryId: "repo-1",
    canonicalAlias: "planloop",
    canonicalRepoPathHash: "a".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef: "goal-1",
    authorityRevision: 1,
    scope: ["readonly_filesystem"],
    expiresAt: "2099-07-19T00:05:00.000Z",
    ...overrides,
  };
}

function pathDigest(root: string): string {
  return createHash("sha256").update(realpathSync(root)).digest("hex");
}

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-controlled-"));
  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function writeMappings(
  filePath: string,
  mappings: Array<Record<string, unknown>>,
): Promise<void> {
  await fs.writeFile(
    filePath,
    `${JSON.stringify({ schemaVersion: 1, mappings }, null, 2)}\n`,
    "utf8",
  );
  const approvalsPath = path.join(path.dirname(filePath), "local-root-approvals.json");
  await fs.writeFile(approvalsPath, `${JSON.stringify({
    schemaVersion: 1,
    approvals: mappings.map(candidate => ({
      deviceId: candidate.deviceId,
      workspaceId: candidate.workspaceId,
      logicalRepoId: candidate.logicalRepoId,
      alias: candidate.alias,
      mappingFingerprint: computeMappingFingerprint(candidate as never),
      mappingUpdatedAt: new Date(String(candidate.updatedAt)).toISOString(),
      approvedAt: "2026-07-19T00:00:01.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    })),
  }, null, 2)}\n`, "utf8");
}

function approvalArgs(mappingsPath: string): string[] {
  return ["--local-root-approvals-file", path.join(path.dirname(mappingsPath), "local-root-approvals.json")];
}

function mapping(absolutePath: string, overrides: Record<string, unknown> = {}) {
  return {
    deviceId: "device-1",
    workspaceId: "workspace-1",
    logicalRepoId: "repo-1",
    alias: "planloop",
    absolutePath,
    status: "ACTIVE",
    updatedAt: "2026-07-19T00:00:00.000Z",
    canonicalRepoPathHash: pathDigest(absolutePath),
    locationRevision: 1,
    registryRevision: 1,
    filesystemDeviceId: statSync(realpathSync(absolutePath), { bigint: true }).dev.toString(),
    filesystemInode: statSync(realpathSync(absolutePath), { bigint: true }).ino.toString(),
    ...overrides,
  };
}

function authoritativeGoalReadback(): AuthoritativeGoalRepoBindingReadback {
  return {
    authority: "CLOUD_AUTHORITATIVE",
    source: "cloud_control_plane",
    goal: {
      goalId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      organizationId: "33333333-3333-4333-8333-333333333333",
      codexGoalId: "codex-goal-1",
      planloopDisposition: null,
      providerState: "ACTIVE",
    },
    goalVersion: {
      goalVersionId: "44444444-4444-4444-8444-444444444444",
      goalVersion: 3,
      contractDigest: "a".repeat(64),
      contractSchemaVersion: 1,
    },
    binding: {
      bindingId: "55555555-5555-4555-8555-555555555555",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sessionId: "77777777-7777-4777-8777-777777777777",
      goalId: "11111111-1111-4111-8111-111111111111",
      goalVersionId: "44444444-4444-4444-8444-444444444444",
      goalVersion: 3,
      legacyActiveGoalRef: "codex-goal-1",
      repositoryId: "66666666-6666-4666-8666-666666666666",
      canonicalRemoteIdentity: "https://github.com/example/planloop",
      branch: "main",
      inheritedHead: "f".repeat(40),
      inheritedStatusDigest: "b".repeat(64),
      authorityRevision: 7,
      boundAt: "2026-09-05T00:00:00.000Z",
    },
  };
}

test("MCP trace channel writes only allowlisted metadata with restricted permissions", async () => {
  await withTempDir(async tempDir => {
    const tracePath = path.join(tempDir, "trace", "events.ndjson");
    const channel = createMcpTraceChannel(tracePath);
    channel.write({
      request_id: TRACE_REQUEST_ID,
      call_id: "mcp-call-42",
      stage: "request.received",
      tool_name: "read_file",
      route: "/mcp",
      method: "POST",
      assertion_present: true,
      assertion_three_segment_shape: true,
      ...( { assertion: "header.payload.signature", token: "capability-secret" } as unknown as Record<string, unknown>),
    } as never);
    channel.write({
      request_id: TRACE_REQUEST_ID,
      call_id: "mcp-call-42",
      stage: "tool.call.result",
      tool_name: "read_file",
      result_kind: "success",
      response_status: 200,
    });
    channel.write({
      request_id: TRACE_REQUEST_ID,
      stage: "authority.exchange.result",
      http_status: 502,
      error_code: "UNKNOWN_SECRET_ERROR",
      elapsed_ms: 12,
    });
    await channel.flush();

    const directoryStat = await fs.stat(path.dirname(tracePath));
    const fileStat = await fs.stat(tracePath);
    assert.equal(directoryStat.mode & 0o777, 0o700);
    assert.equal(fileStat.mode & 0o777, 0o600);
    const content = await fs.readFile(tracePath, "utf8");
    assert.match(content, /"route":"\/mcp"/);
    assert.match(content, /"call_id":"mcp-call-42"/);
    assert.match(content, /"stage":"tool.call.result"/);
    assert.match(content, /"tool_name":"read_file"/);
    assert.match(content, /"error_code":"UNPARSEABLE"/);
    assert.doesNotMatch(content, /header\.payload\.signature|capability-secret|UNKNOWN_SECRET_ERROR|assertion"|token"/);
    await channel.close();
  });
});

test("MCP tool-call trace correlates JSON-RPC id and preserves isError result kind", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    await fs.mkdir(root);
    const tracePath = path.join(tempDir, "trace", "events.ndjson");
    const channel = createMcpTraceChannel(tracePath);
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const app = createReadonlyApp(context, { traceChannel: channel });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "call-1", method: "tools/call", params: { name: "list_dir", arguments: { relative_path: "missing" } } }),
      });
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.match(body, /isError/);
      await channel.flush();
      const events = (await fs.readFile(tracePath, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line) as Record<string, unknown>);
      const result = events.find(event => event.stage === "tool.call.result" && event.call_id === "call-1");
      assert.deepEqual(result && { request_id: result.request_id, call_id: result.call_id, tool_name: result.tool_name, result_kind: result.result_kind }, {
        request_id: result?.request_id,
        call_id: "call-1",
        tool_name: "list_dir",
        result_kind: "error",
      });
      assert.ok(events.some(event => event.stage === "mcp.transport.response" && event.call_id === "call-1"));
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await channel.close();
    }
  });
});

async function assertControlledContextRejects(
  config: Parameters<typeof createControlledPolicyContext>[0],
  authority: ControlAuthoritySnapshot,
  code: string,
): Promise<void> {
  await assert.rejects(
    () => createControlledPolicyContext(config, authority),
    error => error instanceof PolicyError && error.code === code,
  );
}

test("controlled mode requires exactly one well-formed Bearer capability", () => {
  const invalidHeaders = [
    {},
    { authorization: undefined },
    { authorization: "" },
    { authorization: "Basic token" },
    { authorization: `Bearer ${"a".repeat(19)}` },
    { authorization: `bearer ${VALID_TOKEN}` },
    { authorization: `Bearer ${VALID_TOKEN} ` },
    { authorization: "Bearer one Bearer two" },
    { authorization: ["Bearer first", "Bearer second"] },
  ];

  for (const headers of invalidHeaders) {
    assert.throws(
      () => parseCapabilityBearer(headers),
      error =>
        error instanceof ControlledAuthorityError &&
        (error.code === "CAPABILITY_REQUIRED" || error.code === "INVALID_CAPABILITY_HEADER"),
    );
  }

  assert.equal(parseCapabilityBearer({ authorization: `Bearer ${VALID_TOKEN}` }), VALID_TOKEN);
});

test("access exchange mode requires HTTPS, endpoint identity, and a redacted JWT assertion", () => {
  assert.throws(
    () => parseConfig([
      "--cloudflare-access-exchange",
      "--control-plane-url", "http://cloud.example",
      "--endpoint-identity", "endpoint_identity_123456",
    ]),
    /HTTPS control-plane URL/,
  );

  const config = parseConfig([
    "--cloudflare-access-exchange",
    "--control-plane-url", "https://cloud.example",
    "--endpoint-identity", "endpoint_identity_123456",
  ]);
  assert.equal(config.accessExchangeMode, true);
  assert.equal(config.controlledMode, true);
  assert.equal(config.endpointIdentity, "endpoint_identity_123456");

  const assertion = "header.payload.signature";
  assert.equal(parseCloudflareAccessAssertion({ "cf-access-jwt-assertion": assertion }), assertion);
  for (const headers of [{}, { "cf-access-jwt-assertion": "not-a-jwt" }]) {
    assert.throws(
      () => parseCloudflareAccessAssertion(headers),
      error => error instanceof ControlledAuthorityError && error.code.startsWith("ACCESS_ASSERTION") || error instanceof ControlledAuthorityError && error.code === "INVALID_ACCESS_ASSERTION",
    );
  }
  assert.throws(
    () => parseCloudflareAccessAssertion({ "cf-access-jwt-assertion": "bad.secret.value!" }),
    error => error instanceof ControlledAuthorityError && !String((error as Error).message).includes("bad.secret.value"),
  );
});

test("controlled policy context selects only the bound device workspace repository mapping", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "README.md"), "bound\n", "utf8");
    await writeMappings(mappings, [mapping(root)]);

    const config = parseConfig([
      "--root", path.join(tempDir, "legacy-root"),
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);
    const context = await createControlledPolicyContext(config, makeAuthority({ canonicalRepoPathHash: pathDigest(root) }));
    assert.equal(context.serverMode, "controlled_readonly");
    assert.equal(context.roots.length, 1);
    assert.equal(context.rootPath, await fs.realpath(root));
    assert.equal(context.roots[0]?.alias, "bound");
    assert.equal(context.authority?.sessionId, "session-1");
    assert.equal(context.authority?.repositoryId, "repo-1");
  });
});

test("controlled policy uses the verified canonical realpath as the bound root", async t => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const symlink = path.join(tempDir, "repo-link");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    try {
      await fs.symlink(root, symlink);
    } catch (error) {
      t.skip(`symlinks unavailable: ${String(error)}`);
      return;
    }
    await writeMappings(mappings, [mapping(symlink)]);
    const config = parseConfig(["--root", root, "--controlled", "--device-repo-mappings-file", mappings, ...approvalArgs(mappings), "--control-plane-url", "https://cloud.example"]);
    const context = await createControlledPolicyContext(config, makeAuthority({ canonicalRepoPathHash: pathDigest(root) }));
    assert.equal(context.rootPath, await fs.realpath(root));
    assert.equal(context.roots[0]?.rootPath, await fs.realpath(root));
    assert.notEqual(context.rootPath, symlink);
  });
});

test("wrong device, workspace, and repository authorities fail closed", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await writeMappings(mappings, [mapping(root)]);
    const config = parseConfig([
      "--root", root,
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);

    for (const authority of [
      makeAuthority({ deviceId: "other-device" }),
      makeAuthority({ workspaceId: "other-workspace" }),
      makeAuthority({ repositoryId: "other-repository" }),
    ]) {
      await assertControlledContextRejects(config, { ...authority, canonicalRepoPathHash: pathDigest(root) }, "REPOSITORY_CONTEXT_REQUIRED");
    }
  });
});

test("Cloud alias, path digest, location revision, and registry revision must match local authority", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const substituted = path.join(tempDir, "substituted");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await fs.mkdir(substituted);
    await writeMappings(mappings, [mapping(root)]);
    const config = parseConfig(["--root", root, "--controlled", "--device-repo-mappings-file", mappings, ...approvalArgs(mappings), "--control-plane-url", "https://cloud.example"]);
    const exact = makeAuthority({ canonicalRepoPathHash: pathDigest(root) });

    for (const authority of [
      { ...exact, canonicalAlias: "other" },
      { ...exact, canonicalRepoPathHash: "b".repeat(64) },
      { ...exact, locationRevision: 2 },
      { ...exact, registryRevision: 2 },
    ]) {
      await assertControlledContextRejects(config, authority, "REPOSITORY_AUTHORITY_MISMATCH");
    }

    await writeMappings(mappings, [mapping(substituted)]);
    await assertControlledContextRejects(config, exact, "REPOSITORY_AUTHORITY_MISMATCH");
  });
});

test("inactive mapping fails closed instead of binding the repository", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await writeMappings(mappings, [mapping(root, { status: "INACTIVE" })]);
    const config = parseConfig([
      "--root", root,
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);

    await assertControlledContextRejects(config, makeAuthority({ canonicalRepoPathHash: pathDigest(root) }), "REPOSITORY_AUTHORITY_MISMATCH");
  });
});

test("duplicate logical mapping identity fails closed before controlled binding", async () => {
  await withTempDir(async tempDir => {
    const firstRoot = path.join(tempDir, "first");
    const secondRoot = path.join(tempDir, "second");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(firstRoot);
    await fs.mkdir(secondRoot);
    await writeMappings(mappings, [
      mapping(firstRoot),
      mapping(secondRoot, { alias: "second" }),
    ]);
    const config = parseConfig([
      "--root", firstRoot,
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);

    await assertControlledContextRejects(config, makeAuthority({ canonicalRepoPathHash: pathDigest(firstRoot) }), "REPOSITORY_MAPPING_UNAVAILABLE");
  });
});

test("controlled binding reduces configured legacy multi-root state to one bound root", async () => {
  await withTempDir(async tempDir => {
    const firstRoot = path.join(tempDir, "first");
    const boundRoot = path.join(tempDir, "bound");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(firstRoot);
    await fs.mkdir(boundRoot);
    await writeMappings(mappings, [mapping(boundRoot)]);

    const config = parseConfig([
      "--root-map", `first=${firstRoot}`,
      "--root-map", `second=${boundRoot}`,
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);
    const context = await createControlledPolicyContext(config, makeAuthority({ canonicalRepoPathHash: pathDigest(boundRoot) }));

    assert.equal(context.config.roots.length, 1);
    assert.equal(context.config.root, await fs.realpath(boundRoot));
    assert.equal(context.roots.length, 1);
    assert.equal(context.roots[0]?.alias, "bound");
    assert.equal(isMultiRoot(context), false);
    assert.equal(parseScopedPath(context, "README.md").root.alias, "bound");
  });
});

test("controlled MCP POST introspects every request and fails closed before filesystem binding", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "README.md"), "bound\n", "utf8");
    await writeMappings(mappings, [mapping(root)]);

    let introspections = 0;
    const authority = makeAuthority({ canonicalRepoPathHash: pathDigest(root) });
    const config = parseConfig(["--root", root, "--controlled", "--device-repo-mappings-file", mappings, ...approvalArgs(mappings), "--control-plane-url", "https://cloud.example"]);
    const baseContext = await createControlledPolicyContext(config, authority);
    const app = createReadonlyApp(baseContext, {
      controlPlaneClient: {
        introspectCapability: async () => {
          introspections += 1;
          return authority;
        },
      },
    });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const missing = await fetch(`http://127.0.0.1:${address.port}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal(missing.status, 401);
      assert.equal(introspections, 0);

      const malformed = await fetch(`http://127.0.0.1:${address.port}/mcp`, { method: "POST", headers: { authorization: "Bearer short", "content-type": "application/json" }, body: "{}" });
      assert.equal(malformed.status, 401);
      assert.equal(introspections, 0);

      const validRequest = { method: "POST", headers: { authorization: `Bearer ${VALID_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) };
      const valid = await fetch(`http://127.0.0.1:${address.port}/mcp`, validRequest);
      assert.notEqual(valid.status, 401);
      assert.equal(introspections, 1);
      const secondValid = await fetch(`http://127.0.0.1:${address.port}/mcp`, { ...validRequest, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) });
      assert.notEqual(secondValid.status, 401);
      assert.equal(introspections, 2);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("controlled Goal semantic requests use only the request-scoped Cloud readback", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "README.md"), "bound\n", "utf8");
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const repositoryId = "66666666-6666-4666-8666-666666666666";
    const sessionId = "77777777-7777-4777-8777-777777777777";
    await writeMappings(mappings, [mapping(root, { workspaceId, logicalRepoId: repositoryId })]);

    const authority = makeAuthority({
      canonicalRepoPathHash: pathDigest(root),
      workspaceId,
      repositoryId,
      sessionId,
      activeGoalRef: "codex-goal-1",
      authorityRevision: 7,
    });
    const readback = authoritativeGoalReadback();
    let suppliedReadback: AuthoritativeGoalRepoBindingReadback | undefined = readback;
    let readbackCalls = 0;
    const config = parseConfig([
      "--root", root,
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);
    const baseContext = await createPolicyContext(config);
    const app = createReadonlyApp(baseContext, {
      controlPlaneClient: {
        introspectCapability: async token => {
          assert.equal(token, VALID_TOKEN);
          return authority;
        },
        getAuthoritativeGoalRepoBindingReadback: async (token, sessionId) => {
          readbackCalls += 1;
          assert.equal(token, VALID_TOKEN);
          assert.equal(sessionId, authority.sessionId);
          if (!suppliedReadback) throw new ControlledAuthorityError("GOAL_REPO_BINDING_NOT_FOUND", "not found", 404);
          return suppliedReadback;
        },
      } as never,
    });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const fetchGoal = async () => await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${VALID_TOKEN}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "goal-readback",
          method: "tools/call",
          params: { name: "planloop_goal_state_get", arguments: { repository_alias: "planloop" } },
        }),
      });
      const response = await fetchGoal();
      assert.equal(response.status, 200);
      const body = await response.text();
      const dataLine = body.split(/\r?\n/).find(line => line.startsWith("data:"));
      assert.ok(dataLine);
      const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { state?: string; authoritative_readback?: { authority?: string; source?: string } | null } } } };
      assert.equal(readbackCalls, 1);
      assert.equal(payload.result?.structuredContent?.data?.state, "PROVEN");
      assert.equal(payload.result?.structuredContent?.data?.authoritative_readback?.authority, "CLOUD_AUTHORITATIVE");
      assert.equal(payload.result?.structuredContent?.data?.authoritative_readback?.source, "cloud_control_plane");

      for (const mismatched of [
        { ...readback, binding: { ...readback.binding, sessionId: "88888888-8888-4888-8888-888888888888" } },
        { ...readback, binding: { ...readback.binding, workspaceId: "99999999-9999-4999-8999-999999999999" } },
        { ...readback, binding: { ...readback.binding, repositoryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } },
        { ...readback, binding: { ...readback.binding, authorityRevision: 8 } },
        { ...readback, binding: { ...readback.binding, legacyActiveGoalRef: "different-goal" } },
      ]) {
        suppliedReadback = mismatched;
        const mismatchResponse = await fetchGoal();
        assert.equal(mismatchResponse.status, 200);
        const mismatchBody = await mismatchResponse.text();
        const mismatchLine = mismatchBody.split(/\r?\n/).find(line => line.startsWith("data:"));
        assert.ok(mismatchLine);
        const mismatchPayload = JSON.parse(mismatchLine.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { state?: string; authoritative_readback?: unknown } } } };
        assert.equal(mismatchPayload.result?.structuredContent?.data?.state, "NOT_MATERIALIZED");
        assert.equal(mismatchPayload.result?.structuredContent?.data?.authoritative_readback, null);
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("controlled Goal semantic requests stay non-materialized when Cloud readback is unavailable", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await writeMappings(mappings, [mapping(root)]);
    const authority = makeAuthority({ canonicalRepoPathHash: pathDigest(root) });
    const config = parseConfig([
      "--root", root,
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);
    const app = createReadonlyApp(await createPolicyContext(config), {
      controlPlaneClient: {
        introspectCapability: async () => authority,
        getAuthoritativeGoalRepoBindingReadback: async () => {
          throw new ControlledAuthorityError("GOAL_REPO_BINDING_NOT_FOUND", "not found", 404);
        },
      } as never,
    });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${VALID_TOKEN}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "goal-readback-missing",
          method: "tools/call",
          params: { name: "planloop_goal_state_get", arguments: { repository_alias: "planloop" } },
        }),
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      const dataLine = body.split(/\r?\n/).find(line => line.startsWith("data:"));
      assert.ok(dataLine);
      const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { state?: string; authoritative_readback?: unknown } } } };
      assert.equal(payload.result?.structuredContent?.data?.state, "NOT_MATERIALIZED");
      assert.equal(payload.result?.structuredContent?.data?.authoritative_readback, null);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("managed access exchange mode exchanges the assertion before MCP authority introspection", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "README.md"), "bound\n", "utf8");
    await writeMappings(mappings, [mapping(root)]);

    const config = parseConfig([
      "--root", root,
      "--cloudflare-access-exchange",
      "--endpoint-identity", "endpoint_identity_123456",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
    ]);
    const baseContext = await createPolicyContext(config);
    const authority = makeAuthority({ canonicalRepoPathHash: pathDigest(root) });
    let exchanged = 0;
    let introspected = 0;
    const app = createReadonlyApp(baseContext, {
      controlPlaneClient: {
        exchangeAccessAssertion: async (assertion, endpointIdentity, repositoryAlias) => {
          exchanged += 1;
          assert.equal(assertion, "header.payload.signature");
          assert.equal(endpointIdentity, "endpoint_identity_123456");
          assert.equal(repositoryAlias, "planloop");
          return { exchangeVersion: 1, capabilityToken: VALID_TOKEN, expiresAt: authority.expiresAt };
        },
        exchangeDiscoveryAssertion: async (assertion, endpointIdentity) => {
          exchanged += 1;
          assert.equal(assertion, "header.payload.signature");
          assert.equal(endpointIdentity, "endpoint_identity_123456");
          return {
            authority: {
              authorityVersion: 1,
              authorityKind: "WORKSPACE_REPO_DISCOVERY",
              authorityId: "discovery-authority-123",
              workspaceId: authority.workspaceId,
              deviceId: authority.deviceId,
              membershipId: authority.membershipId,
              projectionDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              scope: ["repository:list", "repository:resolve"],
              authorityRevision: 1,
              issuedAt: new Date(Date.now() - 1_000).toISOString(),
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
            projection: {
              projectionVersion: 1,
              projectionKind: "DEVICE_DECLARED_REPOSITORIES",
              workspaceId: authority.workspaceId,
              deviceId: authority.deviceId,
              membershipId: authority.membershipId,
              registryRevision: 1,
              projectionDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              issuedAt: new Date(Date.now() - 1_000).toISOString(),
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              repositories: [],
            },
          };
        },
        introspectCapability: async token => {
          introspected += 1;
          assert.equal(token, VALID_TOKEN);
          return authority;
        },
      },
    });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": "header.payload.signature", "x-planloop-repository-alias": "planloop", accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      assert.equal(response.status, 200);
      assert.equal(exchanged, 1);
      assert.equal(introspected, 1);

      const missingSelection = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": "header.payload.signature", accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
      });
      assert.equal(missingSelection.status, 200);
      assert.equal(exchanged, 2);
      assert.equal(introspected, 1);

      const missingFilesystemSelection = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": "header.payload.signature", accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "read_file", arguments: { relative_path: "README.md" } } }),
      });
      assert.equal(missingFilesystemSelection.status, 403);
      assert.deepEqual(await missingFilesystemSelection.json(), { error: "REPOSITORY_SELECTION_REQUIRED" });

      const argumentSelection = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": "header.payload.signature", accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_file", arguments: { repository_alias: "planloop", relative_path: "README.md" } } }),
      });
      assert.notEqual(argumentSelection.status, 403);
      assert.equal(exchanged, 3);
      assert.equal(introspected, 2);

      const legacy = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${VALID_TOKEN}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      assert.equal(legacy.status, 401);
      assert.deepEqual(await legacy.json(), { error: "ACCESS_ASSERTION_REQUIRED" });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("managed access exchange mode routes pre-Goal PM bootstrap through the Cloudflare assertion path", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    await fs.mkdir(root);
    const config = parseConfig([
      "--root", root,
      "--cloudflare-access-exchange",
      "--endpoint-identity", "endpoint_identity_123456",
      "--control-plane-url", "https://cloud.example",
    ]);
    const baseContext = await createPolicyContext(config);
    let bootstrapped = 0;
    const app = createReadonlyApp(baseContext, {
      controlPlaneClient: {
        getPmBootstrapFromAccessAssertion: async (assertion, intentId, workspaceId) => {
          bootstrapped += 1;
          assert.equal(assertion, "header.payload.signature");
          assert.equal(intentId, "intent-mcp-pre-goal");
          assert.equal(workspaceId, "22222222-2222-4222-8222-222222222222");
          return {
            kind: "planloop.engineering-intent-pm-bootstrap",
            version: 1,
            intent: { id: intentId, revision: 1, revisionId: "revision-1", state: "INTENT_DRAFT" },
            authority: { executionAuthorized: false },
          } as any;
        },
      },
    });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { "cf-access-jwt-assertion": "header.payload.signature", accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "planloop_context_get", arguments: { intent_id: "intent-mcp-pre-goal", workspace_id: "22222222-2222-4222-8222-222222222222" } } }),
      });
      const responseBody = await response.text();
      assert.equal(response.status, 200, responseBody);
      const dataLine = responseBody.split(/\r?\n/).find(line => line.startsWith("data:"));
      assert.ok(dataLine);
      const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { cloud_pm_context?: { intent?: { id?: string } } } } } };
      assert.equal(payload.result?.structuredContent?.data?.cloud_pm_context?.intent?.id, "intent-mcp-pre-goal");
      assert.equal(bootstrapped, 1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("formal planloop_context_get consumes only validated Cloud runtime binding facts", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "README.md"), "bound\n", "utf8");
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const repositoryId = "66666666-6666-4666-8666-666666666666";
    const sessionId = "77777777-7777-4777-8777-777777777777";
    await writeMappings(mappings, [mapping(root, { workspaceId, logicalRepoId: repositoryId })]);
    const authority = makeAuthority({
      canonicalRepoPathHash: pathDigest(root),
      workspaceId,
      repositoryId,
      sessionId,
      activeGoalRef: "codex-goal-1",
      authorityRevision: 7,
    });
    const config = parseConfig([
      "--root", root,
      "--port", "8888",
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
      "--endpoint-identity", "endpoint_identity_123456",
    ]);
    const pluginMcpOAuth = resolvePluginMcpOAuth(
      { host: config.host, port: config.port },
      {
        MCP_PLUGIN_AUTH_MODE: "human_bearer",
        MCP_PUBLIC_ORIGIN: "https://mcp.example.test",
        MCP_PLUGIN_OAUTH_ISSUER: "https://login.example.test",
        MCP_PLUGIN_OAUTH_SCOPES: "openid profile",
      },
    );
    assert.ok(pluginMcpOAuth);
    const capabilityPolicyV2 = {
      snapshotVersion: 2 as const,
      sessionId,
      workspaceId,
      deviceId: authority.deviceId,
      repositoryId,
      canonicalAlias: "planloop",
      canonicalRepoPathHash: pathDigest(root),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: authority.activeGoalRef,
      authorityRevision: authority.authorityRevision,
      defaultEffect: "DENY" as const,
      capabilities: [{
        capabilityId: "LOCAL_REPO_READONLY" as const,
        effect: "ALLOW" as const,
        binding: { workspaceId, sessionId, deviceId: authority.deviceId, repositoryId, goalRef: authority.activeGoalRef },
        authorityRevision: authority.authorityRevision,
        issuedAt: "2026-09-18T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      }],
      issuedAt: "2026-09-18T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    };
    const app = createReadonlyApp(await createPolicyContext({ ...config, pluginMcpOAuth }), {
      controlPlaneClient: {
        exchangePluginHumanBearer: async () => ({ exchangeVersion: 1, capabilityToken: VALID_TOKEN, expiresAt: "2099-01-01T00:00:00.000Z", capabilityPolicyV2 }),
        introspectCapability: async () => authority,
        getAuthoritativeGoalRepoBindingReadback: async () => authoritativeGoalReadback(),
      } as never,
    });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${VALID_TOKEN}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "formal-context",
          method: "tools/call",
          params: { name: "planloop_context_get", arguments: { repository_alias: "planloop" } },
        }),
      });
      const responseBody = await response.text();
      assert.equal(response.status, 200, responseBody);
      const dataLine = responseBody.split(/\r?\n/).find(line => line.startsWith("data:"));
      assert.ok(dataLine);
      const payload = JSON.parse(dataLine.slice("data:".length).trim()) as {
        result?: { structuredContent?: { data?: { engineering_goal_state_delivery?: { runtimeSelection?: { formal?: { classification?: string; formalEligible?: boolean } } } } } };
      };
      assert.equal(payload.result?.structuredContent?.data?.engineering_goal_state_delivery?.runtimeSelection?.formal?.classification, "FORMAL_DESKTOP_PLUGIN");
      assert.equal(payload.result?.structuredContent?.data?.engineering_goal_state_delivery?.runtimeSelection?.formal?.formalEligible, true);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("formal managed MCP records capability usage after an authorized tool result", async () => {
  await withTempDir(async tempDir => {
    const root = path.join(tempDir, "repo");
    const mappings = path.join(tempDir, "mappings.json");
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "README.md"), "capability use\n", "utf8");
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const repositoryId = "66666666-6666-4666-8666-666666666666";
    const sessionId = "77777777-7777-4777-8777-777777777777";
    await writeMappings(mappings, [mapping(root, { workspaceId, logicalRepoId: repositoryId })]);
    const authority = makeAuthority({
      canonicalRepoPathHash: pathDigest(root),
      workspaceId,
      repositoryId,
      sessionId,
      activeGoalRef: "codex-goal-1",
      authorityRevision: 7,
    });
    const config = parseConfig([
      "--root", root,
      "--port", "8888",
      "--controlled",
      "--device-repo-mappings-file", mappings,
      ...approvalArgs(mappings),
      "--control-plane-url", "https://cloud.example",
      "--endpoint-identity", "endpoint_identity_123456",
    ]);
    const pluginMcpOAuth = resolvePluginMcpOAuth(
      { host: config.host, port: config.port },
      {
        MCP_PLUGIN_AUTH_MODE: "human_bearer",
        MCP_PUBLIC_ORIGIN: "https://mcp.example.test",
        MCP_PLUGIN_OAUTH_ISSUER: "https://login.example.test",
        MCP_PLUGIN_OAUTH_SCOPES: "openid profile",
      },
    );
    assert.ok(pluginMcpOAuth);
    const capabilityPolicyV2 = {
      snapshotVersion: 2 as const,
      sessionId,
      workspaceId,
      deviceId: authority.deviceId,
      repositoryId,
      canonicalAlias: "planloop",
      canonicalRepoPathHash: pathDigest(root),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: authority.activeGoalRef,
      authorityRevision: authority.authorityRevision,
      defaultEffect: "DENY" as const,
      capabilities: [{
        capabilityId: "LOCAL_REPO_READONLY" as const,
        effect: "ALLOW" as const,
        binding: { workspaceId, sessionId, deviceId: authority.deviceId, repositoryId, goalRef: authority.activeGoalRef },
        authorityRevision: authority.authorityRevision,
        issuedAt: "2026-09-18T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      }],
      issuedAt: "2026-09-18T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    };
    type UsageReport = {
      token: string;
      event: {
        requestId: string;
        capabilityId: string;
        operationId: string;
        eventType: "USED" | "UNMET_DEMAND";
        result: "SUCCEEDED" | "FAILED" | "DENIED";
      };
    };
    let resolveUsageReport!: (report: UsageReport) => void;
    const usageReported = new Promise<UsageReport>(resolve => { resolveUsageReport = resolve; });
    const staleConfiguredPolicy = { ...capabilityPolicyV2, capabilities: [] };
    const app = createReadonlyApp(await createPolicyContext({ ...config, pluginMcpOAuth, capabilityPolicyV2: staleConfiguredPolicy }), {
      controlPlaneClient: {
        exchangePluginHumanBearer: async () => ({ exchangeVersion: 1, capabilityToken: VALID_TOKEN, expiresAt: "2099-01-01T00:00:00.000Z", capabilityPolicyV2 }),
        introspectCapability: async () => authority,
        getAuthoritativeGoalRepoBindingReadback: async () => authoritativeGoalReadback(),
        recordCapabilityUsageEvent: async (token: string, event: UsageReport["event"]) => {
          resolveUsageReport({ token, event });
        },
      } as never,
    });
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${VALID_TOKEN}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "usage-read",
          method: "tools/call",
          params: { name: "list_dir", arguments: { repository_alias: "planloop", relative_path: "." } },
        }),
      });
      const responseBody = await response.text();
      assert.equal(response.status, 200, responseBody);
      assert.match(responseBody, /README\.md/u);
      let timer: NodeJS.Timeout | undefined;
      const report = await Promise.race([
        usageReported,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("MCP runtime did not report the observed capability use")), 2_000);
        }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      assert.equal(report.token, VALID_TOKEN);
      assert.match(report.event.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu);
      assert.deepEqual(report.event, {
        requestId: report.event.requestId,
        capabilityId: "LOCAL_REPO_READONLY",
        operationId: "mcp.list_dir",
        eventType: "USED",
        result: "SUCCEEDED",
      });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("Cloud unavailable and timeout are explicit fail-closed transport outcomes", async () => {
  const unavailable = new HttpControlPlaneClient(
    "https://cloud.example",
    100,
    async () => {
      throw new Error("offline");
    },
  );
  await assert.rejects(
    () => unavailable.introspectCapability(VALID_TOKEN),
    error =>
      error instanceof ControlledAuthorityError &&
      error.code === "CONTROL_PLANE_UNAVAILABLE" &&
      error.httpStatus === 503,
  );

  const timeout = new HttpControlPlaneClient(
    "https://cloud.example",
    10,
    async (_url, init) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      }),
  );
  await assert.rejects(
    () => timeout.introspectCapability(VALID_TOKEN),
    error =>
      error instanceof ControlledAuthorityError &&
      error.code === "CONTROL_PLANE_TIMEOUT" &&
      error.httpStatus === 503,
  );
});
