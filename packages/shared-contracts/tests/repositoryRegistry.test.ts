import { describe, expect, it } from "vitest";
import {
  parseRepositoryRegistryProjection,
  repositoryRegistryProjectionDigest,
} from "../src/repositoryRegistry.js";

const baseProjection = {
  projectionVersion: 1 as const,
  workspaceId: "workspace-1",
  deviceId: "device-1",
  membershipId: "membership-1",
  registryRevision: 4,
  issuedAt: "2026-08-09T00:00:00.000Z",
  expiresAt: "2026-08-09T00:05:00.000Z",
  repositories: [{
    logicalRepositoryId: "repository-1",
    canonicalAlias: "planloop",
    synonyms: [],
    displayName: "PlanLoop",
    normalizedRemoteIdentity: "https://github.com/example/planloop",
    defaultBranch: "main",
    location: {
      workspaceId: "workspace-1",
      deviceId: "device-1",
      deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005",
      deviceRepositoryObservedAt: "2026-08-08T23:59:00.000Z",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 2,
    },
  }],
};

describe("repository discovery location projection", () => {
  it("round-trips the persisted location identity and observation timestamp", () => {
    const projectionDigest = repositoryRegistryProjectionDigest(baseProjection);
    const parsed = parseRepositoryRegistryProjection({ ...baseProjection, projectionDigest });
    expect(parsed.repositories[0]?.location.deviceRepositoryLocationId).toBe("00000000-0000-4000-8000-000000000005");
    expect(parsed.repositories[0]?.location.deviceRepositoryObservedAt).toBe("2026-08-08T23:59:00.000Z");
  });

  it("fails closed when either trusted location field is absent", () => {
    const projectionDigest = repositoryRegistryProjectionDigest(baseProjection);
    for (const field of ["deviceRepositoryLocationId", "deviceRepositoryObservedAt"] as const) {
      const location = { ...baseProjection.repositories[0].location };
      delete location[field];
      expect(() => parseRepositoryRegistryProjection({
        ...baseProjection,
        repositories: [{ ...baseProjection.repositories[0], location }],
        projectionDigest,
      })).toThrow();
    }
  });

  it("binds both trusted fields into the projection digest", () => {
    const first = repositoryRegistryProjectionDigest(baseProjection);
    const second = repositoryRegistryProjectionDigest({
      ...baseProjection,
      repositories: [{
        ...baseProjection.repositories[0],
        location: {
          ...baseProjection.repositories[0].location,
          deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
        },
      }],
    });
    expect(second).not.toBe(first);
  });
});
