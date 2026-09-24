import { describe, expect, it, vi } from "vitest";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";

const organizationId = "00000000-0000-4000-8000-000000000010";
const providerId = "00000000-0000-4000-8000-000000000011";
const workspaceId = "00000000-0000-4000-8000-000000000012";
const membershipId = "00000000-0000-4000-8000-000000000013";
const legacyUserId = "00000000-0000-4000-8000-000000000014";
const repositoryId = "00000000-0000-4000-8000-000000000015";
const operationId = "00000000-0000-4000-8000-000000000016";
const identity = {
  subject: "provider-subject-must-not-leak",
  normalizedIssuer: "https://idp.example.test",
  organizationId,
  providerBindingId: providerId,
  tenantClaimValue: null,
  claims: {},
};

function transaction(existingSubjectUser: { id: string; active: boolean } | null = null) {
  const tx = {
    workspace: {
      findUnique: vi.fn().mockResolvedValue({ id: workspaceId, organizationId, active: true, organization: { active: true } }),
    },
    organizationIdentityProvider: {
      findUnique: vi.fn().mockResolvedValue({ id: providerId, organizationId, normalizedIssuer: identity.normalizedIssuer, enabled: true }),
    },
    membership: {
      findUnique: vi.fn().mockResolvedValue({ id: membershipId, userId: legacyUserId, workspaceId, role: "workspace_owner", status: "ACTIVE" }),
      count: vi.fn().mockResolvedValue(0),
    },
    logicalRepository: {
      findUnique: vi.fn().mockResolvedValue({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE" }),
    },
    membershipRepositoryAssignment: {
      findUnique: vi.fn().mockResolvedValue({ organizationId, workspaceId, membershipId, repositoryId }),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: Record<string, string> }) => where.subjectHash ? existingSubjectUser : { id: legacyUserId, active: true }),
    },
  };
  return tx;
}

function request() {
  return { operationId, organizationId, workspaceId, membershipId, legacyUserId, repositoryId };
}

describe("preservation-first claim preflight", () => {
  it("projects an eligible exact target without exposing identity or invoking writes", async () => {
    const tx = transaction();
    const prisma = { $transaction: vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)) };
    const store = new PrismaMembershipStore(prisma as any, "subject-hash-secret-with-at-least-32-bytes");

    const result = await store.readFirstUserMembershipClaimPreflight(identity, request());

    expect(result).toMatchObject({
      scope: "FIRST_USER_MEMBERSHIP_CLAIM_PREFLIGHT",
      targetGraphPreconditions: "PASS",
      providerBinding: "PASS",
      membershipPrecondition: "PASS",
      repositoryPrecondition: "PASS",
      legacyUserPrecondition: "PASS",
      currentIdentityConflict: "NO",
      claimAlreadyCompleted: "NO",
      claimPreflightResult: "ELIGIBLE",
      writesPerformed: 0,
    });
    expect(JSON.stringify(result)).not.toContain(identity.subject);
    expect(tx).not.toHaveProperty("user.create");
    expect(tx).not.toHaveProperty("membership.updateMany");
  });

  it("classifies an existing subject assignment as a conflict without mutation", async () => {
    const tx = transaction({ id: "00000000-0000-4000-8000-000000000099", active: true });
    const prisma = { $transaction: vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)) };
    const store = new PrismaMembershipStore(prisma as any, "subject-hash-secret-with-at-least-32-bytes");

    const result = await store.readFirstUserMembershipClaimPreflight(identity, request());

    expect(result.claimPreflightResult).toBe("CONFLICT");
    expect(result.currentIdentityConflict).toBe("YES");
    expect(result.reasonCodes).toContain("CURRENT_IDENTITY_SUBJECT_HASH_CONFLICT");
    expect(result.writesPerformed).toBe(0);
  });
});
