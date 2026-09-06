import assert from "node:assert/strict";
import test from "node:test";
import { parseDiscoveryExchange, requireDiscoveryScope, resolveExplicitRepository } from "../src/workspaceRepoDiscoveryVerifier.js";
import { repositoryRegistryProjectionDigest } from "@planloop/shared-contracts";

function exchangeFor(scopeOverrides: Record<string, unknown> = {}) {
  const projection = {
    projectionVersion: 1,
    workspaceId: "workspace-1",
    deviceId: "device-1",
    membershipId: "membership-1",
    registryRevision: 7,
    issuedAt: "2026-08-07T00:00:00.000Z",
    expiresAt: "2026-08-07T00:05:00.000Z",
    repositories: [{
      logicalRepositoryId: "repository-1",
      canonicalAlias: "planloop",
      synonyms: [],
      displayName: "PlanLoop",
      normalizedRemoteIdentity: "https://github.com/example/planloop",
      defaultBranch: "main",
      location: { workspaceId: "workspace-1", deviceId: "device-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-07T00:00:00.000Z", canonicalRepoPathHash: "b".repeat(64), locationRevision: 2 },
    }],
  };
  const projectionDigest = repositoryRegistryProjectionDigest(projection);
  return parseDiscoveryExchange({
    authority: {
      authorityVersion: 1,
      authorityKind: "WORKSPACE_REPO_DISCOVERY",
      authorityId: "authority-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      projectionDigest,
      scope: ["repository:list", "repository:resolve"],
      authorityRevision: 7,
      issuedAt: projection.issuedAt,
      expiresAt: projection.expiresAt,
      ...scopeOverrides,
    },
    projection: { ...projection, projectionDigest },
  });
}

test("device-bound discovery resolves only an explicitly selected repository", () => {
  const exchange = exchangeFor();
  requireDiscoveryScope(exchange, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1" });
  assert.equal(resolveExplicitRepository(exchange, "planloop").logicalRepositoryId, "repository-1");
  assert.throws(() => resolveExplicitRepository(exchange, "first-repository"), /REPOSITORY_ALIAS_NOT_FOUND/);
});

test("cross-device and cross-workspace authority is rejected before filesystem routing", () => {
  const exchange = exchangeFor();
  assert.throws(() => requireDiscoveryScope(exchange, { workspaceId: "workspace-1", deviceId: "device-2", membershipId: "membership-1" }), /REPOSITORY_DISCOVERY_SCOPE_MISMATCH/);
  assert.throws(() => requireDiscoveryScope(exchange, { workspaceId: "workspace-2", deviceId: "device-1", membershipId: "membership-1" }), /REPOSITORY_DISCOVERY_SCOPE_MISMATCH/);
});
