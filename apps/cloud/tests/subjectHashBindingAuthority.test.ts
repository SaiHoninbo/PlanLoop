import { describe, expect, it, vi } from "vitest";
import { PrismaSubjectHashRehashClaimAuthorizer } from "../src/subjectHashProductionAuthority.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";

const operationId = "operation-1";
const organizationId = "org-1";
const workspaceId = "workspace-1";
const actorRef = "actor-1";
const configRevision = "config-1";
const planDigest = "a".repeat(64);
const targetSetDigest = "b".repeat(64);
const capabilityRef = "capability-1";
const request = { operationId, workspaceId, identity: { organizationId, normalizedIssuer: "https://issuer.example", subject: "subject", claims: {} } } as any;
const binding = { operationId, organizationId, workspaceId, actorRef, configRevision, planDigest, targetSetDigest, targetRef: "target-1", targetBindingDigest: "c".repeat(64), targetUserId: "user-1", targetFingerprint: "d".repeat(64), expectedOldHashFingerprint: "e".repeat(64), capabilityRef };

function authority() {
  const auditEvent = { findFirst: vi.fn(async () => ({ resourceType: "SUBJECT_HASH_REHASH", metadata: { status: "CLAIMED", operationId, organizationId, actorRef, configRevision, planDigest, targetSetDigest, capabilityRef, workspaceId } })) };
  return new PrismaSubjectHashRehashClaimAuthorizer({ auditEvent } as any);
}

describe("subject-hash frozen execution binding", () => {
  it.each([
    ["targetRef", ""],
    ["targetBindingDigest", "bad"],
    ["targetFingerprint", "bad"],
    ["expectedOldHashFingerprint", "bad"],
    ["capabilityRef", ""],
  ])("rejects malformed %s before opening a transaction", async (field, value) => {
    const store = new PrismaMembershipStore({} as any, "current-secret-32-bytes-000000000", "previous-secret-32-bytes-0000000", { authorize: vi.fn() });
    await expect(store.rehashSubjectHashForMembershipBound(request, { ...binding, [field]: value })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_BINDING_INVALID" });
  });

  it("rejects legacy unbound writes before any persistence call", async () => {
    await expect(authority().authorize(request)).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
  });

  it.each([
    ["operationId", "other-operation"],
    ["actorRef", "other-actor"],
    ["configRevision", "other-config"],
    ["planDigest", "f".repeat(64)],
    ["targetSetDigest", "f".repeat(64)],
    ["capabilityRef", "other-capability"],
    ["workspaceId", "other-workspace"],
    ["organizationId", "other-organization"],
  ])("rejects a mismatched %s binding", async (field, value) => {
    const invalid = { ...binding, [field]: value };
    await expect(authority().authorize(request, invalid)).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
  });

  it("accepts only the complete claim-bound scope", async () => {
    await expect(authority().authorize(request, binding)).resolves.toBeUndefined();
  });
});
