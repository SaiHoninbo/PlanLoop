import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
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
        ["approved", approvedRoot],
      ],
    );
    assert.equal(result.proposals[0]?.activationState, "ACTIVE_ROOT");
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

    const mapping = {
      deviceId: "device-1",
      workspaceId: "workspace-1",
      logicalRepoId: "repo-1",
      alias: "bound",
      absolutePath: boundRoot,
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
      activeGoalRef: "goal-1",
      authorityRevision: 1,
      scope: ["readonly_filesystem"],
      expiresAt: "2099-07-19T00:05:00.000Z",
    };
    const requestContext = await createControlledPolicyContext(activatedConfig, authority);

    assert.equal(requestContext.roots.length, 1);
    assert.equal(requestContext.rootPath, boundRoot);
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
          mappingFingerprint: "stale-fingerprint",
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
      ["approved", approvedRoot],
    ]);
    assert.equal(result.config.root, approvedRoot);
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
          mappingFingerprint: "stale",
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
      ["EXPLICIT_ROOT_CONFLICT", "EXPLICIT_ROOT_CONFLICT"],
    );
  });
});

test("buildStartupRootActivation does not block approved mapping with stale same-path metadata", async () => {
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
          mappingFingerprint: "stale",
          mappingUpdatedAt: staleMapping.updatedAt,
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
      ["ACTIVE_ROOT", "APPROVAL_STALE"],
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
      ["EXPLICIT_ROOT_CONFLICT", "EXPLICIT_ROOT_CONFLICT"],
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
