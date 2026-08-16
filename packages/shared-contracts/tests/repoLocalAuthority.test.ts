import { describe, expect, it } from "vitest";
import { parseRepoLocalAuthorityBinding, repoLocalAuthorityDigest } from "../src/repoLocalAuthority.js";

const binding = {
  authorityVersion: 1,
  authorityKind: "DEVICE_DECLARED_REPOSITORY" as const,
  bindingId: "binding-1",
  workspaceId: "workspace-1",
  membershipId: "membership-1",
  deviceId: "device-1",
  repositoryId: "repository-1",
  canonicalAlias: "planloop",
  locationRevision: 2,
  registryRevision: 4,
  authorityRevision: 7,
  issuedAt: "2026-08-07T00:00:00.000Z",
  expiresAt: "2026-08-07T00:05:00.000Z",
};

describe("repo-local authority contract", () => {
  it("accepts a strict device-bound binding and produces a stable digest", () => {
    const parsed = parseRepoLocalAuthorityBinding(binding);
    expect(parsed).toEqual(binding);
    const { authorityVersion: _version, ...digestInput } = parsed;
    expect(repoLocalAuthorityDigest(digestInput)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects unknown fields and expired bindings", () => {
    expect(() => parseRepoLocalAuthorityBinding({ ...binding, extra: true })).toThrow();
    expect(() => parseRepoLocalAuthorityBinding({ ...binding, expiresAt: "2026-08-06T00:00:00.000Z" })).toThrow();
  });
});
