import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";
import { createControlledPolicyContext, isMultiRoot } from "../src/policy.js";
import {
  activateApprovedStartupRoots,
  buildStartupRootActivation,
} from "../src/startupRootActivation.js";
import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-startup-activation-"));
  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function writeJson(filePath: string, payload: unknown): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

test("buildStartupRootActivation appends approved active mappings to explicit startup roots", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const approvedRoot = path.join(tempDir, "approved");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(approvedRoot);

    const mapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "approved",
      absolutePath: approvedRoot,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: mapping.deviceId,
          workspaceId: mapping.workspaceId,
          logicalRepoId: mapping.logicalRepoId,
          alias: mapping.alias,
          mappingFingerprint: computeMappingFingerprint(mapping),
          mappingUpdatedAt: mapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    const config = parseConfig([
      "--root-map",
      `explicit=${explicitRoot}`,
      "--device-repo-mappings-file",
      mappingsPath,
      "--local-root-approvals-file",
      approvalsPath,
    ]);

    const result = await buildStartupRootActivation(config);

    assert.deepEqual(
      result.config.roots.map(root => [root.alias, root.path]),
      [
        ["explicit", explicitRoot],
        ["approved", await fs.realpath(approvedRoot)],
      ],
    );
    assert.equal(result.proposals[0]?.activationState, "ACTIVE_ROOT");
  });
});

test("controlled managed startup requires path and revision provenance", async () => {
  await withTempDir(async tempDir => {
    const repoPath = path.join(tempDir, "repo");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(repoPath);
    const repoStats = await fs.stat(await fs.realpath(repoPath), { bigint: true });
    const mapping = {
      deviceId: "device-provenance",
      workspaceId: "workspace-provenance",
      logicalRepoId: "repo-provenance",
      alias: "provenance",
      absolutePath: repoPath,
      canonicalRepoPathHash: crypto.createHash("sha256").update(await fs.realpath(repoPath)).digest("hex"),
      locationRevision: 4,
      registryRevision: 9,
      filesystemDeviceId: repoStats.dev.toString(),
      filesystemInode: repoStats.ino.toString(),
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, { schemaVersion: 1, approvals: [{
      deviceId: mapping.deviceId,
      workspaceId: mapping.workspaceId,
      logicalRepoId: mapping.logicalRepoId,
      alias: mapping.alias,
      mappingFingerprint: computeMappingFingerprint(mapping),
      mappingUpdatedAt: mapping.updatedAt,
      approvedAt: "2026-07-10T12:05:00.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    }] });
    const previous = process.env.MCP_REQUIRE_REPO_PROVENANCE;
    process.env.MCP_REQUIRE_REPO_PROVENANCE = "true";
    try {
      const config = parseConfig([
        "--controlled",
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
        "--control-plane-url",
        "https://cloud.example",
      ]);
      const result = await buildStartupRootActivation(config);
      assert.equal(result.proposals[0]?.activationState, "ACTIVE_ROOT");
    } finally {
      if (previous === undefined) delete process.env.MCP_REQUIRE_REPO_PROVENANCE;
      else process.env.MCP_REQUIRE_REPO_PROVENANCE = previous;
    }
  });
});

test("controlled startup activation does not grant legacy multi-root scope to a bound request", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const boundRoot = path.join(tempDir, "bound");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(boundRoot);
    const boundStats = await fs.stat(await fs.realpath(boundRoot), { bigint: true });

    const mapping = {
      deviceId: "device-1",
      workspaceId: "workspace-1",
      logicalRepoId: "repo-1",
      alias: "bound",
      absolutePath: boundRoot,
      canonicalRepoPathHash: crypto.createHash("sha256").update(await fs.realpath(boundRoot)).digest("hex"),
      locationRevision: 1,
      registryRevision: 1,
      filesystemDeviceId: boundStats.dev.toString(),
      filesystemInode: boundStats.ino.toString(),
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [{
        deviceId: mapping.deviceId,
        workspaceId: mapping.workspaceId,
        logicalRepoId: mapping.logicalRepoId,
        alias: mapping.alias,
        mappingFingerprint: computeMappingFingerprint(mapping),
        mappingUpdatedAt: mapping.updatedAt,
        approvedAt: "2026-07-10T12:05:00.000Z",
        approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
        approvalStatus: "APPROVED",
      }],
    });

    const config = parseConfig([
      "--root-map",
      `explicit=${explicitRoot}`,
      "--controlled",
      "--device-repo-mappings-file",
      mappingsPath,
      "--local-root-approvals-file",
      approvalsPath,
      "--control-plane-url",
      "https://cloud.example",
    ]);
    const activatedConfig = await activateApprovedStartupRoots(config);

    assert.deepEqual(activatedConfig.roots.map(root => root.alias), ["explicit", "bound"]);

    const authority: ControlAuthoritySnapshot = {
      snapshotVersion: 1,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      canonicalAlias: "bound",
      canonicalRepoPathHash: crypto.createHash("sha256").update(await fs.realpath(boundRoot)).digest("hex"),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: "goal-1",
      authorityRevision: 1,
      scope: ["readonly_filesystem"],
      expiresAt: "2099-07-19T00:05:00.000Z",
    };
    const requestContext = await createControlledPolicyContext(activatedConfig, authority);

    assert.equal(requestContext.roots.length, 1);
    assert.equal(requestContext.rootPath, await fs.realpath(boundRoot));
    assert.equal(requestContext.roots[0]?.alias, "bound");
    assert.equal(isMultiRoot(requestContext), false);
  });
});

test("buildStartupRootActivation throws when configured approval file is missing", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const approvedRoot = path.join(tempDir, "approved");
    const mappingsPath = path.join(tempDir, "mappings.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(approvedRoot);
    await writeJson(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "approved",
          absolutePath: approvedRoot,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });

    await assert.rejects(
      async () =>
        await buildStartupRootActivation(
          parseConfig([
            "--root-map",
            `explicit=${explicitRoot}`,
            "--device-repo-mappings-file",
            mappingsPath,
            "--local-root-approvals-file",
            path.join(tempDir, "missing-approvals.json"),
          ]),
        ),
      /Local root approvals load failed \(FILE_NOT_FOUND\): Local root approvals file was not found\./,
    );
  });
});

test("buildStartupRootActivation throws when configured approval file is malformed", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const approvedRoot = path.join(tempDir, "approved");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(approvedRoot);
    await writeJson(mappingsPath, {
      schemaVersion: 1,
      mappings: [
        {
          deviceId: "device-a",
          workspaceId: "workspace-a",
          logicalRepoId: "repo-a",
          alias: "approved",
          absolutePath: approvedRoot,
          status: "ACTIVE",
          updatedAt: "2026-07-10T12:00:00.000Z",
        },
      ],
    });
    await fs.writeFile(approvalsPath, "{bad-json}\n", "utf8");

    await assert.rejects(
      async () =>
        await buildStartupRootActivation(
          parseConfig([
            "--root-map",
            `explicit=${explicitRoot}`,
            "--device-repo-mappings-file",
            mappingsPath,
            "--local-root-approvals-file",
            approvalsPath,
          ]),
        ),
      /Local root approvals load failed \(MALFORMED_JSON\): Local root approvals file contains malformed JSON\./,
    );
  });
});

test("buildStartupRootActivation preserves existing roots when approval is stale", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const approvedRoot = path.join(tempDir, "approved");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(approvedRoot);

    const mapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "approved",
      absolutePath: approvedRoot,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: mapping.deviceId,
          workspaceId: mapping.workspaceId,
          logicalRepoId: mapping.logicalRepoId,
          alias: mapping.alias,
          mappingFingerprint: "b".repeat(64),
          mappingUpdatedAt: mapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(result.config.roots.map(root => root.alias), ["explicit"]);
    assert.equal(result.proposals[0]?.failureState, "APPROVAL_STALE");
    assert.equal(result.proposals[0]?.activationState, "STALE");
  });
});

test("buildStartupRootActivation replaces fallback root only when approved candidates exist", async () => {
  await withTempDir(async tempDir => {
    const fallbackRoot = path.join(tempDir, "fallback");
    const approvedRoot = path.join(tempDir, "approved");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(fallbackRoot);
    await fs.mkdir(approvedRoot);

    const mapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "approved",
      absolutePath: approvedRoot,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: mapping.deviceId,
          workspaceId: mapping.workspaceId,
          logicalRepoId: mapping.logicalRepoId,
          alias: mapping.alias,
          mappingFingerprint: computeMappingFingerprint(mapping),
          mappingUpdatedAt: "2026-07-10T12:00:00Z",
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root",
        fallbackRoot,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(result.config.fallbackRoot.path, fallbackRoot);
    assert.deepEqual(result.config.explicitConfiguredRoots, []);
    assert.deepEqual(result.config.roots.map(root => [root.alias, root.path]), [
      ["approved", await fs.realpath(approvedRoot)],
    ]);
    assert.equal(result.config.root, await fs.realpath(approvedRoot));
  });
});

test("buildStartupRootActivation preserves fallback root when no approved candidates activate", async () => {
  await withTempDir(async tempDir => {
    const fallbackRoot = path.join(tempDir, "fallback");
    const approvedRoot = path.join(tempDir, "approved");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(fallbackRoot);
    await fs.mkdir(approvedRoot);

    const mapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "approved",
      absolutePath: approvedRoot,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: mapping.deviceId,
          workspaceId: mapping.workspaceId,
          logicalRepoId: mapping.logicalRepoId,
          alias: mapping.alias,
          mappingFingerprint: "b".repeat(64),
          mappingUpdatedAt: mapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root",
        fallbackRoot,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(result.config.roots.map(root => [root.alias, root.path]), [
      ["default", fallbackRoot],
    ]);
    assert.equal(result.config.root, fallbackRoot);
  });
});

test("buildStartupRootActivation rejects alias conflicts without overwriting explicit roots", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const approvedRoot = path.join(tempDir, "approved");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(approvedRoot);

    const mapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "explicit",
      absolutePath: approvedRoot,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: mapping.deviceId,
          workspaceId: mapping.workspaceId,
          logicalRepoId: mapping.logicalRepoId,
          alias: mapping.alias,
          mappingFingerprint: computeMappingFingerprint(mapping),
          mappingUpdatedAt: mapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(result.config.roots.map(root => [root.alias, root.path]), [
      ["explicit", explicitRoot],
    ]);
    assert.equal(result.proposals[0]?.failureState, "ALIAS_CONFLICT");
  });
});

test("buildStartupRootActivation rejects all duplicate logical repo proposals", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const firstRoot = path.join(tempDir, "first");
    const secondRoot = path.join(tempDir, "second");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(firstRoot);
    await fs.mkdir(secondRoot);

    const mappings = [
      {
        deviceId: "device-b",
        workspaceId: "workspace-a",
        logicalRepoId: "repo-a",
        alias: "first",
        absolutePath: firstRoot,
        status: "ACTIVE",
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
      {
        deviceId: "device-a",
        workspaceId: "workspace-a",
        logicalRepoId: "repo-a",
        alias: "second",
        absolutePath: secondRoot,
        status: "ACTIVE",
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
    ];
    await writeJson(mappingsPath, { schemaVersion: 1, mappings });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: mappings.map(mapping => ({
        deviceId: mapping.deviceId,
        workspaceId: mapping.workspaceId,
        logicalRepoId: mapping.logicalRepoId,
        alias: mapping.alias,
        mappingFingerprint: computeMappingFingerprint(mapping),
        mappingUpdatedAt: mapping.updatedAt,
        approvedAt: "2026-07-10T12:05:00.000Z",
        approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
        approvalStatus: "APPROVED",
      })),
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(result.config.roots.map(root => root.alias), ["explicit"]);
    assert.deepEqual(
      result.proposals.map(proposal => proposal.failureState),
      ["DUPLICATE_LOGICAL_REPO", "DUPLICATE_LOGICAL_REPO"],
    );
  });
});

test("buildStartupRootActivation does not block approved mapping with unapproved duplicate logical repo metadata", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const approvedRoot = path.join(tempDir, "approved");
    const inactiveRoot = path.join(tempDir, "inactive");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(approvedRoot);
    await fs.mkdir(inactiveRoot);

    const approvedMapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "approved",
      absolutePath: approvedRoot,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    const inactiveUnapprovedMapping = {
      deviceId: "device-b",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "inactive",
      absolutePath: inactiveRoot,
      status: "INACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, {
      schemaVersion: 1,
      mappings: [approvedMapping, inactiveUnapprovedMapping],
    });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: approvedMapping.deviceId,
          workspaceId: approvedMapping.workspaceId,
          logicalRepoId: approvedMapping.logicalRepoId,
          alias: approvedMapping.alias,
          mappingFingerprint: computeMappingFingerprint(approvedMapping),
          mappingUpdatedAt: approvedMapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(result.config.roots.map(root => root.alias), ["explicit", "approved"]);
    assert.deepEqual(
      result.proposals.map(proposal => proposal.failureState ?? proposal.activationState),
      ["ACTIVE_ROOT", "APPROVAL_MISSING"],
    );
  });
});

test("buildStartupRootActivation rejects same canonical path under different aliases", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const sharedRoot = path.join(tempDir, "shared");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(sharedRoot);

    const mappings = [
      {
        deviceId: "device-a",
        workspaceId: "workspace-a",
        logicalRepoId: "repo-a",
        alias: "first",
        absolutePath: sharedRoot,
        status: "ACTIVE",
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
      {
        deviceId: "device-b",
        workspaceId: "workspace-a",
        logicalRepoId: "repo-b",
        alias: "second",
        absolutePath: path.join(sharedRoot, "."),
        status: "ACTIVE",
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
    ];
    await writeJson(mappingsPath, { schemaVersion: 1, mappings });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: mappings.map(mapping => ({
        deviceId: mapping.deviceId,
        workspaceId: mapping.workspaceId,
        logicalRepoId: mapping.logicalRepoId,
        alias: mapping.alias,
        mappingFingerprint: computeMappingFingerprint(mapping),
        mappingUpdatedAt: mapping.updatedAt,
        approvedAt: "2026-07-10T12:05:00.000Z",
        approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
        approvalStatus: "APPROVED",
      })),
    });

    await assert.rejects(
      () => buildStartupRootActivation(parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ])),
      /duplicate active filesystem identities/,
    );
  });
});

test("buildStartupRootActivation rejects stale same-path metadata before approval selection", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const sharedRoot = path.join(tempDir, "shared");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(sharedRoot);

    const approvedMapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "approved",
      absolutePath: sharedRoot,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    const staleMapping = {
      deviceId: "device-b",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-b",
      alias: "stale",
      absolutePath: path.join(sharedRoot, "."),
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, {
      schemaVersion: 1,
      mappings: [approvedMapping, staleMapping],
    });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: approvedMapping.deviceId,
          workspaceId: approvedMapping.workspaceId,
          logicalRepoId: approvedMapping.logicalRepoId,
          alias: approvedMapping.alias,
          mappingFingerprint: computeMappingFingerprint(approvedMapping),
          mappingUpdatedAt: approvedMapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
        {
          deviceId: staleMapping.deviceId,
          workspaceId: staleMapping.workspaceId,
          logicalRepoId: staleMapping.logicalRepoId,
          alias: staleMapping.alias,
          mappingFingerprint: "b".repeat(64),
          mappingUpdatedAt: staleMapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    await assert.rejects(
      () => buildStartupRootActivation(parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ])),
      /duplicate active filesystem identities/,
    );
  });
});

test("buildStartupRootActivation rejects symlink paths resolving to the same realpath without first-wins", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const realRoot = path.join(tempDir, "real");
    const symlinkRoot = path.join(tempDir, "symlink");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(realRoot);
    await fs.symlink(realRoot, symlinkRoot);

    const mappings = [
      {
        deviceId: "device-a",
        workspaceId: "workspace-a",
        logicalRepoId: "repo-a",
        alias: "real",
        absolutePath: realRoot,
        status: "ACTIVE",
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
      {
        deviceId: "device-b",
        workspaceId: "workspace-a",
        logicalRepoId: "repo-b",
        alias: "link",
        absolutePath: symlinkRoot,
        status: "ACTIVE",
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
    ];
    await writeJson(mappingsPath, { schemaVersion: 1, mappings });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: mappings.map(mapping => ({
        deviceId: mapping.deviceId,
        workspaceId: mapping.workspaceId,
        logicalRepoId: mapping.logicalRepoId,
        alias: mapping.alias,
        mappingFingerprint: computeMappingFingerprint(mapping),
        mappingUpdatedAt: mapping.updatedAt,
        approvedAt: "2026-07-10T12:05:00.000Z",
        approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
        approvalStatus: "APPROVED",
      })),
    });

    await assert.rejects(
      () => buildStartupRootActivation(parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ])),
      /duplicate active filesystem identities/,
    );
  });
});

test("buildStartupRootActivation rejects non-directory mapping without failing explicit roots", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    const filePath = path.join(tempDir, "not-a-directory.txt");
    await fs.mkdir(explicitRoot);
    await fs.writeFile(filePath, "not a directory\n", "utf8");

    const mapping = {
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: "repo-a",
      alias: "file",
      absolutePath: filePath,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [mapping] });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [
        {
          deviceId: mapping.deviceId,
          workspaceId: mapping.workspaceId,
          logicalRepoId: mapping.logicalRepoId,
          alias: mapping.alias,
          mappingFingerprint: computeMappingFingerprint(mapping),
          mappingUpdatedAt: mapping.updatedAt,
          approvedAt: "2026-07-10T12:05:00.000Z",
          approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
          approvalStatus: "APPROVED",
        },
      ],
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(result.config.roots.map(root => root.alias), ["explicit"]);
    assert.equal(result.proposals[0]?.failureState, "CANONICAL_VALIDATION_FAILED");
  });
});

test("buildStartupRootActivation classifies non-approved approval statuses", async () => {
  await withTempDir(async tempDir => {
    const explicitRoot = path.join(tempDir, "explicit");
    const expiredRoot = path.join(tempDir, "expired");
    const rejectedRoot = path.join(tempDir, "rejected");
    const pendingRoot = path.join(tempDir, "pending");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(explicitRoot);
    await fs.mkdir(expiredRoot);
    await fs.mkdir(rejectedRoot);
    await fs.mkdir(pendingRoot);

    const mappings = [
      ["expired", expiredRoot, "EXPIRED"],
      ["rejected", rejectedRoot, "REJECTED"],
      ["pending", pendingRoot, "PENDING_LOCAL_APPROVAL"],
    ].map(([alias, absolutePath, approvalStatus]) => ({
      deviceId: "device-a",
      workspaceId: "workspace-a",
      logicalRepoId: `repo-${alias}`,
      alias,
      absolutePath,
      status: "ACTIVE",
      updatedAt: "2026-07-10T12:00:00.000Z",
      approvalStatus,
    }));
    await writeJson(mappingsPath, {
      schemaVersion: 1,
      mappings: mappings.map(({ approvalStatus: _approvalStatus, ...mapping }) => mapping),
    });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: mappings.map(({ approvalStatus, ...mapping }) => ({
        deviceId: mapping.deviceId,
        workspaceId: mapping.workspaceId,
        logicalRepoId: mapping.logicalRepoId,
        alias: mapping.alias,
        mappingFingerprint: computeMappingFingerprint(mapping),
        mappingUpdatedAt: mapping.updatedAt,
        approvedAt: "2026-07-10T12:05:00.000Z",
        approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
        approvalStatus,
      })),
    });

    const result = await buildStartupRootActivation(
      parseConfig([
        "--root-map",
        `explicit=${explicitRoot}`,
        "--device-repo-mappings-file",
        mappingsPath,
        "--local-root-approvals-file",
        approvalsPath,
      ]),
    );

    assert.deepEqual(
      result.proposals.map(proposal => proposal.failureState),
      ["APPROVAL_EXPIRED", "APPROVAL_REJECTED", "APPROVAL_MISSING"],
    );
  });
});

test("public startup admits valid PlanLoop while a stale non-PlanLoop alias remains request-isolated", async () => {
  await withTempDir(async tempDir => {
    const planloopRoot = path.join(tempDir, "planloop");
    const desktopRoot = path.join(tempDir, "desktop_control");
    const mappingsPath = path.join(tempDir, "mappings.json");
    const approvalsPath = path.join(tempDir, "approvals.json");
    await fs.mkdir(planloopRoot);
    await fs.mkdir(desktopRoot);

    const mapping = async (alias: string, logicalRepoId: string, absolutePath: string) => {
      const canonicalPath = await fs.realpath(absolutePath);
      const stats = await fs.stat(canonicalPath, { bigint: true });
      return {
        deviceId: "device-public",
        workspaceId: "workspace-public",
        logicalRepoId,
        alias,
        absolutePath: canonicalPath,
        canonicalRepoPathHash: crypto.createHash("sha256").update(canonicalPath).digest("hex"),
        locationRevision: 1,
        registryRevision: 2,
        filesystemDeviceId: stats.dev.toString(),
        filesystemInode: stats.ino.toString(),
        status: "ACTIVE" as const,
        updatedAt: "2026-08-09T00:00:00.000Z",
      };
    };
    const planloop = await mapping("planloop", "repo-planloop", planloopRoot);
    const desktop = await mapping("desktop_control", "repo-desktop", desktopRoot);
    await writeJson(mappingsPath, { schemaVersion: 1, mappings: [planloop, desktop] });
    const approval = (candidate: typeof planloop, fingerprint = computeMappingFingerprint(candidate)) => ({
      deviceId: candidate.deviceId,
      workspaceId: candidate.workspaceId,
      logicalRepoId: candidate.logicalRepoId,
      alias: candidate.alias,
      mappingFingerprint: fingerprint,
      mappingUpdatedAt: candidate.updatedAt,
      approvedAt: "2026-08-09T00:00:01.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    });
    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [approval(planloop), approval(desktop, "b".repeat(64))],
    });
    const managedArguments = [
      "--cloudflare-access-exchange",
      "--endpoint-identity", "endpoint_identity_123456",
      "--device-repo-mappings-file", mappingsPath,
      "--local-root-approvals-file", approvalsPath,
      "--control-plane-url", "https://cloud.example",
    ];
    const config = parseConfig([
      "--root-map", `planloop=${planloop.absolutePath}`,
      ...managedArguments,
    ]);

    const activated = await activateApprovedStartupRoots(config);
    const canonicalPlanloopRoot = await fs.realpath(planloopRoot);
    assert.equal(activated.root, canonicalPlanloopRoot);
    assert.equal(activated.rootLabel, "PLANLOOP");
    assert.deepEqual(activated.roots, [{
      alias: "planloop",
      path: canonicalPlanloopRoot,
      rootLabel: "PLANLOOP",
    }]);
    assert.deepEqual(activated.activeStartupRoots, activated.roots);
    assert.deepEqual(activated.explicitConfiguredRoots, activated.roots);
    assert.deepEqual(activated.fallbackRoot, activated.roots[0]);

    const alternateRoot = path.join(tempDir, "alternate-planloop-checkout");
    const symlinkRoot = path.join(tempDir, "planloop-symlink");
    await fs.mkdir(alternateRoot);
    await fs.symlink(planloopRoot, symlinkRoot);
    const rejectedBootstrapArguments = [
      ["--root", planloop.absolutePath],
      [],
      ["--root-map", `desktop_control=${desktopRoot}`],
      [
        "--root-map", `planloop=${planloop.absolutePath}`,
        "--root-map", `desktop_control=${desktopRoot}`,
      ],
      ["--root-map", `planloop=${alternateRoot}`],
      ["--root-map", `planloop=${symlinkRoot}`],
    ];
    for (const bootstrapArguments of rejectedBootstrapArguments) {
      const rejectedConfig = parseConfig([...bootstrapArguments, ...managedArguments]);
      await assert.rejects(
        () => activateApprovedStartupRoots(rejectedConfig),
        /MANAGED_REPOSITORY_AUTHORITY_INVALID/,
      );
    }

    const authority = (candidate: typeof planloop): ControlAuthoritySnapshot => ({
      snapshotVersion: 1,
      sessionId: "session-public",
      workspaceId: candidate.workspaceId,
      deviceId: candidate.deviceId,
      repositoryId: candidate.logicalRepoId,
      canonicalAlias: candidate.alias,
      canonicalRepoPathHash: candidate.canonicalRepoPathHash,
      locationRevision: candidate.locationRevision,
      registryRevision: candidate.registryRevision,
      activeGoalRef: "goal-public",
      authorityRevision: 1,
      scope: ["readonly_filesystem"],
      expiresAt: "2099-08-09T00:05:00.000Z",
    });
    await assert.doesNotReject(() => createControlledPolicyContext(activated, authority(planloop)));
    await assert.rejects(
      () => createControlledPolicyContext(activated, authority(desktop)),
      error => error instanceof Error && "code" in error && error.code === "REPOSITORY_AUTHORITY_MISMATCH",
    );

    await writeJson(approvalsPath, {
      schemaVersion: 1,
      approvals: [approval(planloop, "c".repeat(64)), approval(desktop, "b".repeat(64))],
    });
    await assert.rejects(() => activateApprovedStartupRoots(config), /MANAGED_REPOSITORY_AUTHORITY_INVALID/);
  });
});
