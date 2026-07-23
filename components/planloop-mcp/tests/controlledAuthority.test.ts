import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import {
  ControlledAuthorityError,
  parseCapabilityBearer,
} from "../src/controlledAuthority.js";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import {
  createControlledPolicyContext,
  isMultiRoot,
  parseScopedPath,
  PolicyError,
} from "../src/policy.js";
import { createReadonlyApp } from "../src/index.js";
import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";

const VALID_TOKEN = "capability_12345678901234567890";

function makeAuthority(
  overrides: Partial<ControlAuthoritySnapshot> = {},
): ControlAuthoritySnapshot {
  return {
    snapshotVersion: 1,
    sessionId: "session-1",
    workspaceId: "workspace-1",
    deviceId: "device-1",
    repositoryId: "repo-1",
    activeGoalRef: "goal-1",
    authorityRevision: 1,
    scope: ["readonly_filesystem"],
    expiresAt: "2099-07-19T00:05:00.000Z",
    ...overrides,
  };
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
    ...overrides,
  };
}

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
      "--control-plane-url", "https://cloud.example",
    ]);
    const context = await createControlledPolicyContext(config, makeAuthority());
    assert.equal(context.serverMode, "controlled_readonly");
    assert.equal(context.roots.length, 1);
    assert.equal(context.rootPath, root);
    assert.equal(context.roots[0]?.alias, "bound");
    assert.equal(context.authority?.sessionId, "session-1");
    assert.equal(context.authority?.repositoryId, "repo-1");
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
      "--control-plane-url", "https://cloud.example",
    ]);

    for (const authority of [
      makeAuthority({ deviceId: "other-device" }),
      makeAuthority({ workspaceId: "other-workspace" }),
      makeAuthority({ repositoryId: "other-repository" }),
    ]) {
      await assertControlledContextRejects(config, authority, "REPOSITORY_CONTEXT_REQUIRED");
    }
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
      "--control-plane-url", "https://cloud.example",
    ]);

    await assertControlledContextRejects(config, makeAuthority(), "REPOSITORY_MAPPING_AMBIGUOUS");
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
      "--control-plane-url", "https://cloud.example",
    ]);

    await assertControlledContextRejects(config, makeAuthority(), "REPOSITORY_MAPPING_UNAVAILABLE");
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
      "--control-plane-url", "https://cloud.example",
    ]);
    const context = await createControlledPolicyContext(config, makeAuthority());

    assert.equal(context.config.roots.length, 1);
    assert.equal(context.config.root, boundRoot);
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
    const authority = makeAuthority();
    const config = parseConfig(["--root", root, "--controlled", "--device-repo-mappings-file", mappings, "--control-plane-url", "https://cloud.example"]);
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
