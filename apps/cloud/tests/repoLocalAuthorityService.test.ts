import { describe, expect, it } from "vitest";
import { declareRepositoryForDevice } from "../src/repoLocalAuthorityService.js";

const base = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  membershipId: "00000000-0000-4000-8000-000000000003",
  deviceId: "00000000-0000-4000-8000-000000000004",
  actorUserId: "00000000-0000-4000-8000-000000000005",
  logicalKey: "planloop",
  displayName: "PlanLoop",
  canonicalAlias: "planloop",
  normalizedRemoteIdentity: "https://github.com/example/planloop.git",
  defaultBranch: "main",
  canonicalRepoPathHash: "a".repeat(64),
};

describe("repo-local authority service", () => {
  it("rejects invalid local identity before opening a transaction", async () => {
    const prisma = { $transaction: async () => { throw new Error("transaction should not be opened"); } } as never;
    await expect(declareRepositoryForDevice(prisma, { ...base, canonicalAlias: "../escape" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_ALIAS" });
    await expect(declareRepositoryForDevice(prisma, { ...base, normalizedRemoteIdentity: "file:///secret" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_REMOTE" });
    await expect(declareRepositoryForDevice(prisma, { ...base, canonicalRepoPathHash: "not-a-digest" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_LOCATION" });
  });
});
