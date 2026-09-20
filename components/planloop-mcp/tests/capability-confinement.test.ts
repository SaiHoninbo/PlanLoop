import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseConfig } from "../src/config.js";
import {
  createPolicyContext,
  normalizeRelativePath,
  resolveScopedPath,
  PolicyError,
} from "../src/policy.js";
import {
  hasEffectiveCapabilityV2,
  parseControlAuthoritySnapshotV2,
  REGISTERED_CAPABILITY_IDS,
  type RegisteredCapabilityId,
} from "@planloop/shared-contracts";

test("CAPABILITY_CONFINEMENT_TEST: traversal, denied secrets, and symlink escape remain unavailable", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-capability-confinement-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-capability-outside-"));
  try {
    await fs.writeFile(path.join(root, "safe.txt"), "safe\n", "utf8");
    await fs.writeFile(path.join(root, ".env"), "SECRET=not-readable\n", "utf8");
    await fs.writeFile(path.join(outside, "outside.txt"), "outside\n", "utf8");
    await fs.symlink(path.join(outside, "outside.txt"), path.join(root, "escape.txt"));

    const context = await createPolicyContext(
      parseConfig(["--root", root]),
      { kind: "filesystem_fallback", source: "filesystem_fallback" },
    );
    const safe = await resolveScopedPath(context, "safe.txt");
    assert.equal(safe.relativePath, "safe.txt");

    assert.throws(() => normalizeRelativePath("../outside.txt"), (error: unknown) => {
      return error instanceof PolicyError && error.code === "path_traversal";
    });
    await assert.rejects(resolveScopedPath(context, ".env"), (error: unknown) => {
      return error instanceof PolicyError && error.code === "deny_pattern";
    });
    await assert.rejects(resolveScopedPath(context, "escape.txt"), (error: unknown) => {
      return error instanceof PolicyError && error.code === "symlink_escape";
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

const CAPABILITY_BINDING = {
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  repositoryId: "repo-1",
  goalRef: "goal-1",
} as const;

const CAPABILITY_SNAPSHOT = {
  snapshotVersion: 2,
  sessionId: "session-1",
  workspaceId: "workspace-1",
  deviceId: "device-1",
  repositoryId: "repo-1",
  canonicalAlias: "planloop",
  canonicalRepoPathHash: "a".repeat(64),
  locationRevision: 7,
  registryRevision: 11,
  activeGoalRef: "goal-1",
  authorityRevision: 4,
  defaultEffect: "DENY",
  issuedAt: "2026-09-18T00:00:00.000Z",
  expiresAt: "2026-09-18T01:00:00.000Z",
  capabilities: [],
} as const;

function capabilityEntry(
  capabilityId: RegisteredCapabilityId,
  effect: "ALLOW" | "DENY" = "ALLOW",
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    capabilityId,
    effect,
    binding: { ...CAPABILITY_BINDING },
    authorityRevision: 4,
    issuedAt: "2026-09-18T00:00:00.000Z",
    expiresAt: "2026-09-18T00:30:00.000Z",
    ...overrides,
  };
}

function snapshotWith(capabilities: readonly Record<string, unknown>[]) {
  return parseControlAuthoritySnapshotV2({ ...CAPABILITY_SNAPSHOT, capabilities });
}

test("CAPABILITY_CONFINEMENT_TEST: only explicitly enabled Local Repo Readonly is effective", () => {
  const snapshot = snapshotWith([capabilityEntry("LOCAL_REPO_READONLY")]);
  assert.equal(hasEffectiveCapabilityV2(snapshot, "LOCAL_REPO_READONLY", Date.parse("2026-09-18T00:10:00.000Z")), true);
  for (const capabilityId of REGISTERED_CAPABILITY_IDS) {
    if (capabilityId === "LOCAL_REPO_READONLY") continue;
    assert.equal(hasEffectiveCapabilityV2(snapshot, capabilityId, Date.parse("2026-09-18T00:10:00.000Z")), false, `${capabilityId} must remain denied`);
  }
});

test("CAPABILITY_CONFINEMENT_TEST: every registered capability requires explicit enablement", () => {
  const denied = snapshotWith([]);
  for (const capabilityId of REGISTERED_CAPABILITY_IDS) {
    assert.equal(hasEffectiveCapabilityV2(denied, capabilityId, Date.parse("2026-09-18T00:10:00.000Z")), false, `${capabilityId} must default deny`);
  }

  const enabled = snapshotWith(REGISTERED_CAPABILITY_IDS.map(capabilityId => capabilityEntry(capabilityId)));
  for (const capabilityId of REGISTERED_CAPABILITY_IDS) {
    assert.equal(hasEffectiveCapabilityV2(enabled, capabilityId, Date.parse("2026-09-18T00:10:00.000Z")), true, `${capabilityId} should be effective when explicitly enabled`);
  }
});

test("CAPABILITY_CONFINEMENT_TEST: revocation and AUTO_REPAIR failures are fail-closed", () => {
  const revoked = snapshotWith([
    capabilityEntry("LOCAL_REPO_READONLY"),
    capabilityEntry("AUTO_REPAIR", "DENY"),
    capabilityEntry("TEST_BUILD"),
  ]);
  assert.equal(hasEffectiveCapabilityV2(revoked, "LOCAL_REPO_READONLY", Date.parse("2026-09-18T00:10:00.000Z")), true);
  assert.equal(hasEffectiveCapabilityV2(revoked, "AUTO_REPAIR", Date.parse("2026-09-18T00:10:00.000Z")), false);
  assert.equal(hasEffectiveCapabilityV2(revoked, "TEST_BUILD", Date.parse("2026-09-18T00:10:00.000Z")), true);
  assert.equal(hasEffectiveCapabilityV2(revoked, "EXTERNAL_MCP_CONNECTORS" as RegisteredCapabilityId, Date.parse("2026-09-18T00:10:00.000Z")), false);
});

test("CAPABILITY_CONFINEMENT_TEST: expired capabilities are not effective", () => {
  const expired = snapshotWith(REGISTERED_CAPABILITY_IDS.map(capabilityId => capabilityEntry(capabilityId)));
  for (const capabilityId of REGISTERED_CAPABILITY_IDS) {
    assert.equal(hasEffectiveCapabilityV2(expired, capabilityId, Date.parse("2026-09-18T00:31:00.000Z")), false, `${capabilityId} must expire`);
  }
});

test("CAPABILITY_CONFINEMENT_TEST: wrong Goal/repository/session/device bindings fail closed", () => {
  const bindingKeys = ["goalRef", "repositoryId", "sessionId", "deviceId"] as const;
  for (const key of bindingKeys) {
    const binding = { ...CAPABILITY_BINDING, [key]: `wrong-${key}` };
    assert.throws(() => parseControlAuthoritySnapshotV2({
      ...CAPABILITY_SNAPSHOT,
      capabilities: [capabilityEntry("LOCAL_REPO_READONLY", "ALLOW", { binding })],
    }), /binding/);
  }
});

test("CAPABILITY_CONFINEMENT_TEST: stale authority revision, unknown IDs, and duplicate IDs are rejected", () => {
  assert.throws(() => parseControlAuthoritySnapshotV2({
    ...CAPABILITY_SNAPSHOT,
    capabilities: [capabilityEntry("LOCAL_REPO_READONLY", "ALLOW", { authorityRevision: 5 })],
  }), /revision/);

  assert.throws(() => parseControlAuthoritySnapshotV2({
    ...CAPABILITY_SNAPSHOT,
    capabilities: [capabilityEntry("UNKNOWN_CAPABILITY" as RegisteredCapabilityId)],
  }), /capabilityId/);

  const duplicate = capabilityEntry("LOCAL_REPO_READONLY");
  assert.throws(() => parseControlAuthoritySnapshotV2({
    ...CAPABILITY_SNAPSHOT,
    capabilities: [duplicate, duplicate],
  }), /duplicates/);
});
