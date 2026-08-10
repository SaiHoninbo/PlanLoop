import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  computeMappingFingerprint,
  loadLocalRootApprovals,
} from "../src/localRootApprovals.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-local-approvals-"));
  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

test("loadLocalRootApprovals loads explicit approved startup declarations", async () => {
  await withTempDir(async tempDir => {
    const approvalPath = path.join(tempDir, "approvals.json");
    await fs.writeFile(
      approvalPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          approvals: [
            {
              deviceId: "device-a",
              workspaceId: "workspace-a",
              logicalRepoId: "repo-a",
              alias: "planloop",
              mappingFingerprint: "a".repeat(64),
              mappingUpdatedAt: "2026-07-10T12:00:00.000Z",
              approvedAt: "2026-07-10T12:05:00.000Z",
              approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
              approvalStatus: "APPROVED",
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const loaded = await loadLocalRootApprovals(approvalPath);

    assert.equal(loaded.ok, true);
    if (!loaded.ok) {
      return;
    }
    assert.equal(loaded.approvals[0]?.approvalStatus, "APPROVED");
    assert.equal(loaded.approvals[0]?.alias, "planloop");
  });
});

test("loadLocalRootApprovals fails closed on malformed declarations", async () => {
  await withTempDir(async tempDir => {
    const approvalPath = path.join(tempDir, "approvals.json");
    await fs.writeFile(approvalPath, "{bad-json}\n", "utf8");

    const loaded = await loadLocalRootApprovals(approvalPath);

    assert.deepEqual(loaded, {
      ok: false,
      errorCode: "MALFORMED_JSON",
      safeMessage: "Local root approvals file contains malformed JSON.",
    });
  });
});

test("loadLocalRootApprovals rejects duplicate approval identities", async () => {
  await withTempDir(async tempDir => {
    const approvalPath = path.join(tempDir, "approvals.json");
    const approval = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "planloop",
      mappingFingerprint: "a".repeat(64),
      mappingUpdatedAt: "2026-07-10T12:00:00.000Z",
      approvedAt: "2026-07-10T12:05:00.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    };
    await fs.writeFile(
      approvalPath,
      `${JSON.stringify({ schemaVersion: 1, approvals: [approval, approval] }, null, 2)}\n`,
      "utf8",
    );

    const loaded = await loadLocalRootApprovals(approvalPath);

    assert.equal(loaded.ok, false);
    if (loaded.ok) {
      return;
    }
    assert.equal(loaded.errorCode, "INVALID_APPROVAL_RECORD");
    assert.equal(
      loaded.safeMessage,
      "Local root approvals file contains duplicate approval identities.",
    );
  });
});

test("loadLocalRootApprovals enforces the Cloud canonical alias grammar", async () => {
  await withTempDir(async tempDir => {
    const approvalPath = path.join(tempDir, "approvals.json");
    const approval = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      mappingFingerprint: "a".repeat(64),
      mappingUpdatedAt: "2026-07-10T12:00:00.000Z",
      approvedAt: "2026-07-10T12:05:00.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    };

    await fs.writeFile(approvalPath, `${JSON.stringify({ schemaVersion: 1, approvals: [{ ...approval, alias: "plan.loop" }] })}\n`, "utf8");
    assert.equal((await loadLocalRootApprovals(approvalPath)).ok, true);

    for (const alias of ["PlanLoop", `a${"b".repeat(64)}`, " planloop"]) {
      await fs.writeFile(approvalPath, `${JSON.stringify({ schemaVersion: 1, approvals: [{ ...approval, alias }] })}\n`, "utf8");
      const rejected = await loadLocalRootApprovals(approvalPath);
      assert.equal(rejected.ok, false);
      if (!rejected.ok) assert.equal(rejected.errorCode, "INVALID_APPROVAL_RECORD");
    }
  });
});

test("local approvals reject unknown fields, unsafe identities, and noncanonical fingerprints", async () => {
  await withTempDir(async tempDir => {
    const approvalPath = path.join(tempDir, "approvals.json");
    const base = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "planloop",
      mappingFingerprint: "a".repeat(64),
      mappingUpdatedAt: "2026-07-10T12:00:00.000Z",
      approvedAt: "2026-07-10T12:05:00.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    };
    const invalidPayloads = [
      { schemaVersion: 1, approvals: [base], futureAuthority: true },
      { schemaVersion: 1, approvals: [{ ...base, futureAuthority: true }] },
      { schemaVersion: 1, approvals: [{ ...base, logicalRepoId: "repo\nother" }] },
      { schemaVersion: 1, approvals: [{ ...base, mappingFingerprint: "fingerprint-a" }] },
      { schemaVersion: 1, approvals: [{ ...base, mappingFingerprint: "A".repeat(64) }] },
    ];
    for (const payload of invalidPayloads) {
      await fs.writeFile(approvalPath, `${JSON.stringify(payload)}\n`, "utf8");
      const loaded = await loadLocalRootApprovals(approvalPath);
      assert.equal(loaded.ok, false);
      if (!loaded.ok) assert.equal(loaded.errorCode, "INVALID_APPROVAL_RECORD");
    }
  });
});

test("computeMappingFingerprint changes when bound mapping material changes", () => {
  const base = {
    deviceId: "device-a",
    workspaceId: "workspace-a",
    logicalRepoId: "repo-a",
    alias: "planloop",
    absolutePath: "/tmp/planloop",
    status: "ACTIVE" as const,
    updatedAt: "2026-07-10T12:00:00.000Z",
  };

  assert.notEqual(
    computeMappingFingerprint(base),
    computeMappingFingerprint({ ...base, absolutePath: "/tmp/other" }),
  );
  assert.notEqual(
    computeMappingFingerprint({ ...base, locationRevision: 1, registryRevision: 1 }),
    computeMappingFingerprint({ ...base, locationRevision: 2, registryRevision: 1 }),
  );
});

test("computeMappingFingerprint normalizes path and timestamp and excludes mapping status", () => {
  const absolutePath = path.join(os.tmpdir(), "planloop-fingerprint", "..", "repo");
  const base = {
    deviceId: "device-a",
    workspaceId: "workspace-a",
    logicalRepoId: "repo-a",
    alias: "planloop",
    absolutePath,
    status: "ACTIVE" as const,
    updatedAt: "2026-07-10T12:00:00.000Z",
  };

  assert.equal(
    computeMappingFingerprint(base),
    computeMappingFingerprint({
      ...base,
      absolutePath: path.resolve(absolutePath),
      status: "PATH_MISSING",
      updatedAt: "2026-07-10T12:00:00Z",
    }),
  );
});

test("computeMappingFingerprint matches the fixed Desktop parity vector", () => {
  assert.equal(computeMappingFingerprint({
    deviceId: "device-fixed",
    workspaceId: "workspace-fixed",
    logicalRepoId: "repo-fixed",
    alias: "planloop",
    absolutePath: "/private/tmp/planloop-fixed-vector",
    status: "ACTIVE",
    updatedAt: "2026-08-09T00:00:00.000Z",
    canonicalRepoPathHash: "a".repeat(64),
    locationRevision: 3,
    registryRevision: 7,
    filesystemDeviceId: "16777244",
    filesystemInode: "70941",
  }), "c65b980bf41fa9896d34da4a6b812c97b00e6c590206c005d42292d8ac4cba50");
});
