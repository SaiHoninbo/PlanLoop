import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveDesktopReadObservationAnchorsBridge,
} from "../src/index.js";
import type { AppConfig } from "../src/config.js";
import type { PolicyContext } from "../src/policy.js";

const bearerToken = "bridge-token-" + "a".repeat(52);
const expectedIdentity = {
  pathDigest: "a".repeat(64),
  device: "16777234",
  inode: "741932",
};
const anchors = {
  observedAt: "2026-12-15T00:00:00.000Z",
  headAnchor: "b".repeat(40),
  statusDigest: "c".repeat(64),
  observationId: "d".repeat(64),
  observationCoherence: "COHERENT" as const,
  gitProbeStatus: "COMPLETE" as const,
  worktreeIdentity: {
    status: "PROVEN" as const,
    pathDigest: expectedIdentity.pathDigest,
    device: expectedIdentity.device,
    inode: expectedIdentity.inode,
  },
};

function context(): PolicyContext {
  const root = {
    alias: "planloop",
    rootPath: "/managed/repository",
    rootRealPath: "/managed/repository",
    rootExists: true,
    rootIsDirectory: true,
    rootRealpathResolved: true,
  };
  return {
    serverMode: "controlled_readonly",
    roots: [root],
    rootByAlias: new Map([["planloop", root]]),
  } as unknown as PolicyContext;
}

function config(): AppConfig {
  return { port: 8888, host: "127.0.0.1" } as AppConfig;
}

function input(overrides: Partial<Parameters<typeof resolveDesktopReadObservationAnchorsBridge>[0]> = {}) {
  return {
    config: config(),
    context: context(),
    body: {
      repository_alias: "planloop",
      expected_path_digest: expectedIdentity.pathDigest,
      expected_device: expectedIdentity.device,
      expected_inode: expectedIdentity.inode,
    },
    host: "127.0.0.1:8888",
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${bearerToken}`,
    bearerToken,
    observe: async (rootPath: string) => {
      assert.equal(rootPath, "/managed/repository");
      return anchors;
    },
    ...overrides,
  };
}

test("Desktop anchor bridge requires its managed-runtime bearer and loopback peer", async () => {
  const missingBearer = await resolveDesktopReadObservationAnchorsBridge(input({ authorization: undefined }));
  assert.equal(missingBearer.httpStatus, 401);

  const invalidBearer = await resolveDesktopReadObservationAnchorsBridge(input({ authorization: "Bearer wrong-token" }));
  assert.equal(invalidBearer.httpStatus, 401);

  const remotePeer = await resolveDesktopReadObservationAnchorsBridge(input({ remoteAddress: "203.0.113.4" }));
  assert.equal(remotePeer.httpStatus, 403);

  const wrongHost = await resolveDesktopReadObservationAnchorsBridge(input({ host: "mcp.example.test:8888" }));
  assert.equal(wrongHost.httpStatus, 403);
});

test("Desktop anchor bridge resolves only the configured alias and rejects oversized requests", async () => {
  const wrongAlias = await resolveDesktopReadObservationAnchorsBridge(input({
    body: {
      repository_alias: "other",
      expected_path_digest: expectedIdentity.pathDigest,
      expected_device: expectedIdentity.device,
      expected_inode: expectedIdentity.inode,
    },
  }));
  assert.equal(wrongAlias.httpStatus, 403);

  const oversized = await resolveDesktopReadObservationAnchorsBridge(input({
    body: {
      repository_alias: "planloop",
      expected_path_digest: "a".repeat(5_000),
      expected_device: expectedIdentity.device,
      expected_inode: expectedIdentity.inode,
    },
  }));
  assert.equal(oversized.httpStatus, 413);
});

test("Desktop anchor bridge returns NOT_PROVEN when the configured root identity differs", async () => {
  const mismatch = await resolveDesktopReadObservationAnchorsBridge(input({
    observe: async () => ({
      ...anchors,
      worktreeIdentity: {
        ...anchors.worktreeIdentity,
        pathDigest: "e".repeat(64),
      },
    }),
  }));
  assert.equal(mismatch.httpStatus, 200);
  if ("error" in mismatch.body) throw new Error("expected bounded anchor projection");
  assert.equal(mismatch.body.observationCoherence, "NOT_PROVEN");
  assert.equal(mismatch.body.gitProbeStatus, "FAILED");
  assert.deepEqual(mismatch.body.worktreeIdentity, {
    status: "NOT_PROVEN",
    pathDigest: null,
    device: null,
    inode: null,
  });
});

test("Desktop anchor bridge returns exact observed anchors only for the matched configured root", async () => {
  let observedRoot = "";
  const matched = await resolveDesktopReadObservationAnchorsBridge(input({
    observe: async rootPath => {
      observedRoot = rootPath;
      return anchors;
    },
  }));
  assert.equal(matched.httpStatus, 200);
  assert.equal(observedRoot, "/managed/repository");
  assert.deepEqual(matched.body, anchors);
});

test("Desktop writer anchor requests require an exact lease tuple and never accept paths", async () => {
  const body = {
    repositoryAlias: "planloop",
    writerWorktreeIdentity: expectedIdentity,
    expectedHead: "b".repeat(40),
    writerLease: { id: "lease-1", epoch: 2, fencingToken: 3 },
  };
  for (const invalid of [
    { ...body, path: "/some/other/worktree" },
    { ...body, writerLease: { ...body.writerLease, fencingToken: 0 } },
    { ...body, writerWorktreeIdentity: { ...expectedIdentity, path: "/some/path" } },
    { ...body, expectedHead: "--help" },
  ]) {
    const result = await resolveDesktopReadObservationAnchorsBridge(input({ body: invalid }));
    assert.equal(result.httpStatus, 400);
  }
  const unknown = await resolveDesktopReadObservationAnchorsBridge(input({ body: { ...body, repositoryAlias: "other" } }));
  assert.equal(unknown.httpStatus, 403);
});
