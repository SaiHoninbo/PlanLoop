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
              mappingFingerprint: "fingerprint-a",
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
      mappingFingerprint: "fingerprint-a",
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
