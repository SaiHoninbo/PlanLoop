import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildSafeDeviceRepoMappingsOverview,
  loadDeviceRepoMappings,
  validateConfiguredDeviceRepoMappings,
} from "../src/deviceRepoMappings.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-device-mappings-"));
  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function writeMappingsFile(
  filePath: string,
  content: unknown,
): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(content, null, 2)}\n`, "utf8");
}

test("loads a valid V1 device repo mappings file", async () => {
  await withTempDir(async tempDir => {
    const repoPath = path.join(tempDir, "repo");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(repoPath);
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "planloop",
          absolutePath: repoPath,
          canonicalRepoPathHash: "a".repeat(64),
          locationRevision: 7,
          registryRevision: 11,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    const result = await loadDeviceRepoMappings(mappingsPath);

    assert.equal(result.ok, true);
    if (!result.ok) {
      return;
    }
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.mappings[0]?.alias, "planloop");
    assert.equal(result.mappings[0]?.canonicalRepoPathHash, "a".repeat(64));
    assert.equal(result.mappings[0]?.locationRevision, 7);
    assert.equal(result.mappings[0]?.registryRevision, 11);
    assert.equal(result.summaries[0]?.status, "ACTIVE");
  });
});

test("fails closed on malformed JSON", async () => {
  await withTempDir(async tempDir => {
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.writeFile(mappingsPath, "{bad-json}\n", "utf8");

    const result = await loadDeviceRepoMappings(mappingsPath);

    assert.deepEqual(result, {
      ok: false,
      errorCode: "MALFORMED_JSON",
      safeMessage: "Device repo mappings file contains malformed JSON.",
    });
  });
});

test("fails closed on unsupported schema version", async () => {
  await withTempDir(async tempDir => {
    const mappingsPath = path.join(tempDir, "mappings.json");
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 2,
      mappings: [],
    });

    const result = await loadDeviceRepoMappings(mappingsPath);

    assert.deepEqual(result, {
      ok: false,
      errorCode: "UNSUPPORTED_SCHEMA_VERSION",
      safeMessage: "Device repo mappings schema version is not supported.",
    });
  });
});

test("rejects entire file when alias is invalid", async () => {
  await withTempDir(async tempDir => {
    const repoPath = path.join(tempDir, "repo");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(repoPath);
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "invalid alias",
          absolutePath: repoPath,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    const result = await loadDeviceRepoMappings(mappingsPath);
    assert.equal(result.ok, false);
    if (result.ok) {
      return;
    }
    assert.equal(result.errorCode, "INVALID_MAPPING_RECORD");
  });
});

test("uses the Cloud canonical alias grammar for managed mappings", async () => {
  await withTempDir(async tempDir => {
    const repoPath = path.join(tempDir, "repo");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(repoPath);
    const record = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      absolutePath: repoPath,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };

    await writeMappingsFile(mappingsPath, { schemaVersion: 1, mappings: [{ ...record, alias: "plan.loop" }] });
    const dotted = await loadDeviceRepoMappings(mappingsPath);
    assert.equal(dotted.ok, true);

    for (const alias of ["PlanLoop", `a${"b".repeat(64)}`, " planloop"]) {
      await writeMappingsFile(mappingsPath, { schemaVersion: 1, mappings: [{ ...record, alias }] });
      const rejected = await loadDeviceRepoMappings(mappingsPath);
      assert.equal(rejected.ok, false);
      if (!rejected.ok) assert.equal(rejected.errorCode, "INVALID_MAPPING_RECORD");
    }
  });
});

test("managed mappings reject unknown fields, unsafe identifiers, control paths, and partial filesystem identity", async () => {
  await withTempDir(async tempDir => {
    const mappingsPath = path.join(tempDir, "mappings.json");
    const base = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "planloop",
      absolutePath: path.join(tempDir, "repo"),
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    const invalidPayloads = [
      { schemaVersion: 1, mappings: [base], futureAuthority: true },
      { schemaVersion: 1, mappings: [{ ...base, futureAuthority: true }] },
      { schemaVersion: 1, mappings: [{ ...base, deviceId: "device\u0000a" }] },
      { schemaVersion: 1, mappings: [{ ...base, absolutePath: `${base.absolutePath}\ninjected` }] },
      { schemaVersion: 1, mappings: [{ ...base, filesystemDeviceId: "1" }] },
      { schemaVersion: 1, mappings: [{ ...base, filesystemDeviceId: "0", filesystemInode: "1" }] },
    ];
    for (const payload of invalidPayloads) {
      await writeMappingsFile(mappingsPath, payload);
      const result = await loadDeviceRepoMappings(mappingsPath);
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.errorCode, "INVALID_MAPPING_RECORD");
    }
  });
});

test("rejects duplicate aliases", async () => {
  await withTempDir(async tempDir => {
    const firstRepoPath = path.join(tempDir, "repo-a");
    const secondRepoPath = path.join(tempDir, "repo-b");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(firstRepoPath);
    await fs.mkdir(secondRepoPath);
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "shared",
          absolutePath: firstRepoPath,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
        {
          deviceId: "device-b",
          workspaceId: "workspace-b",
          logicalRepoId: "repo-b",
          alias: "shared",
          absolutePath: secondRepoPath,
          status: "INACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    const result = await loadDeviceRepoMappings(mappingsPath);
    assert.equal(result.ok, false);
    if (result.ok) {
      return;
    }
    assert.equal(result.safeMessage, "Device repo mappings file contains duplicate aliases.");
  });
});

test("rejects duplicate logical mapping identities", async () => {
  await withTempDir(async tempDir => {
    const firstRepoPath = path.join(tempDir, "repo-a");
    const secondRepoPath = path.join(tempDir, "repo-b");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(firstRepoPath);
    await fs.mkdir(secondRepoPath);
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "first",
          absolutePath: firstRepoPath,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "second",
          absolutePath: secondRepoPath,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    const result = await loadDeviceRepoMappings(mappingsPath);

    assert.deepEqual(result, {
      ok: false,
      errorCode: "INVALID_MAPPING_RECORD",
      safeMessage: "Device repo mappings file contains duplicate logical mapping identities.",
    });
  });
});

test("rejects distinct logical repositories that share an active filesystem identity", async () => {
  await withTempDir(async tempDir => {
    const repoA = path.join(tempDir, "repo-a");
    const repoB = path.join(tempDir, "repo-b");
    const repoAlias = path.join(tempDir, "repo-alias");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(repoA);
    await fs.mkdir(repoB);
    await fs.symlink(repoA, repoAlias);

    const record = (logicalRepoId: string, alias: string, absolutePath: string) => ({
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId,
      alias,
      absolutePath,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    });
    const duplicatePayloads = [
      [record("repo-a", "first", repoA), record("repo-b", "second", repoA)],
      [record("repo-a", "first", repoA), record("repo-b", "second", repoAlias)],
      [
        { ...record("repo-a", "first", repoA), filesystemDeviceId: "7", filesystemInode: "11" },
        { ...record("repo-b", "second", repoB), filesystemDeviceId: "7", filesystemInode: "11" },
      ],
    ];

    for (const mappings of duplicatePayloads) {
      await writeMappingsFile(mappingsPath, { schemaVersion: 1, mappings });
      const result = await loadDeviceRepoMappings(mappingsPath);
      assert.deepEqual(result, {
        ok: false,
        errorCode: "INVALID_MAPPING_RECORD",
        safeMessage: "Device repo mappings file contains duplicate active filesystem identities.",
      });
    }

    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [record("repo-a", "first", repoA), record("repo-b", "second", repoB)],
    });
    assert.equal((await loadDeviceRepoMappings(mappingsPath)).ok, true);
  });
});

test("missing path produces PATH_MISSING effective status", async () => {
  await withTempDir(async tempDir => {
    const missingRepoPath = path.join(tempDir, "missing");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "planloop",
          absolutePath: missingRepoPath,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    const result = await loadDeviceRepoMappings(mappingsPath);
    assert.equal(result.ok, true);
    if (!result.ok) {
      return;
    }
    assert.equal(result.summaries[0]?.status, "PATH_MISSING");
  });
});

test("unreadable path produces PERMISSION_DENIED effective status", async t => {
  await withTempDir(async tempDir => {
    const repoPath = path.join(tempDir, "repo");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(repoPath);
    try {
      await fs.chmod(repoPath, 0o000);
    } catch (error) {
      t.skip(`chmod unavailable for permission test: ${String(error)}`);
      return;
    }

    try {
      await writeMappingsFile(mappingsPath, {
        schemaVersion: 1,
        mappings: [
          {
            deviceId: "device-a",
            workspaceId: "workspace-a",
            logicalRepoId: "repo-a",
            alias: "planloop",
            absolutePath: repoPath,
            status: "ACTIVE",
            updatedAt: "2026-07-10T12:00:00.000Z",
          },
        ],
      });

      const result = await loadDeviceRepoMappings(mappingsPath);
      assert.equal(result.ok, true);
      if (!result.ok) {
        return;
      }
      assert.equal(result.summaries[0]?.status, "PERMISSION_DENIED");
    } finally {
      await fs.chmod(repoPath, 0o755);
    }
  });
});

test("safe summary excludes absolutePath and mapping file path", async () => {
  await withTempDir(async tempDir => {
    const repoPath = path.join(tempDir, "repo");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(repoPath);
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "planloop",
          absolutePath: repoPath,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    const overview = await buildSafeDeviceRepoMappingsOverview(mappingsPath);
    const summary = overview.mappings[0] as Record<string, unknown>;

    assert.equal("absolutePath" in summary, false);
    assert.equal("mappingFilePath" in summary, false);
  });
});

test("unset configuration returns not-configured overview", async () => {
  const overview = await buildSafeDeviceRepoMappingsOverview(undefined);

  assert.deepEqual(overview, {
    configured: false,
    totalMappings: 0,
    activeMappings: 0,
    issueMappings: 0,
    mappings: [],
  });
});

test("startup validation rejects explicit invalid configuration", async () => {
  await withTempDir(async tempDir => {
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.writeFile(mappingsPath, "{bad-json}\n", "utf8");

    await assert.rejects(
      async () => await validateConfiguredDeviceRepoMappings(mappingsPath),
      /Device repo mappings load failed \(MALFORMED_JSON\): Device repo mappings file contains malformed JSON\./,
    );
  });
});

test("load does not write or mutate source JSON", async () => {
  await withTempDir(async tempDir => {
    const repoPath = path.join(tempDir, "repo");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(repoPath);
    await writeMappingsFile(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "planloop",
          absolutePath: repoPath,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    const before = await fs.readFile(mappingsPath, "utf8");
    await loadDeviceRepoMappings(mappingsPath);
    const after = await fs.readFile(mappingsPath, "utf8");

    assert.equal(after, before);
  });
});
