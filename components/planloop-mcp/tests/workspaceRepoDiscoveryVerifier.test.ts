import assert from "node:assert/strict";
import test from "node:test";
import { parseDiscoveryExchange, requireDiscoveryScope, resolveExplicitRepository } from "../src/workspaceRepoDiscoveryVerifier.js";
import { repositoryRegistryProjectionDigest } from "@planloop/shared-contracts";

const issuedAt = "2026-08-07T00:00:00.000Z";
const expiresAt = "2026-08-07T00:05:00.000Z";
const projectionBase = {
  projectionVersion: 1,
  workspaceId: "workspace-1",
  deviceId: "device-1",
  membershipId: "membership-1",
  registryRevision: 3,
  issuedAt,
  expiresAt,
  repositories: [{
    logicalRepositoryId: "repository-1",
    canonicalAlias: "planloop",
    synonyms: ["main-repo"],
    displayName: "PlanLoop",
    normalizedRemoteIdentity: "https://github.com/example/planloop",
    defaultBranch: "main",
    location: { workspaceId: "workspace-1", deviceId: "device-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-07T00:00:00.000Z", canonicalRepoPathHash: "a".repeat(64), locationRevision: 1 },
  }],
};

test("verifies scoped discovery and requires explicit alias selection", () => {
  const projectionDigest = repositoryRegistryProjectionDigest(projectionBase);
  const exchange = parseDiscoveryExchange({
    authority: {
      authorityVersion: 1,
      authorityKind: "WORKSPACE_REPO_DISCOVERY",
      authorityId: "authority-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      projectionDigest,
      scope: ["repository:list", "repository:resolve"],
      authorityRevision: 3,
      issuedAt,
      expiresAt,
    },
    projection: { ...projectionBase, projectionDigest },
  });
  requireDiscoveryScope(exchange, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1" });
  assert.equal(resolveExplicitRepository(exchange, "main-repo").logicalRepositoryId, "repository-1");
  assert.throws(() => resolveExplicitRepository(exchange, ""));
  assert.throws(() => requireDiscoveryScope(exchange, { workspaceId: "workspace-2", deviceId: "device-1", membershipId: "membership-1" }));
  assert.throws(() => resolveExplicitRepository(exchange, "missing"), /REPOSITORY_ALIAS_NOT_FOUND/);
  for (const drift of [
    { authorityRevision: 4 },
    { issuedAt: "2026-08-07T00:00:01.000Z" },
    { expiresAt: "2026-08-07T00:04:59.000Z" },
  ]) {
    assert.throws(() => parseDiscoveryExchange({
      authority: {
        authorityVersion: 1,
        authorityKind: "WORKSPACE_REPO_DISCOVERY",
        authorityId: "authority-1",
        workspaceId: "workspace-1",
        deviceId: "device-1",
        membershipId: "membership-1",
        projectionDigest,
        scope: ["repository:list", "repository:resolve"],
        authorityRevision: 3,
        issuedAt,
        expiresAt,
        ...drift,
      },
      projection: { ...projectionBase, projectionDigest },
    }), /not bound/);
  }
});
