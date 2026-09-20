import { describe, expect, it, vi } from "vitest";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";
import { deriveSubjectHash } from "../src/subjectIdentity.js";

const organizationId = "00000000-0000-4000-8000-000000000101";
const workspaceId = "00000000-0000-4000-8000-000000000102";
const userId = "00000000-0000-4000-8000-000000000103";
const membershipId = "00000000-0000-4000-8000-000000000104";
const subjectHashSecret = "native-membership-subject-hash-secret-with-32-bytes";

function nativeIdentity(overrides: Record<string, unknown> = {}) {
  return {
    subject: `planloop-native-user:${userId}`,
    normalizedIssuer: "https://planloop.example",
    organizationId,
    providerBindingId: "planloop-native-human",
    tenantClaimValue: null,
    claims: {
      pl_identity_authority: "PLANLOOP_NATIVE",
      pl_org: organizationId,
      pl_user: userId,
      pl_membership: membershipId,
    },
    ...overrides,
  } as any;
}

function prismaForNative(result: unknown) {
  return {
    user: { findMany: vi.fn() },
    membership: { findFirst: vi.fn(async () => result) },
  } as any;
}

describe("PrismaMembershipStore native principal resolution", () => {
  it("resolves a real active Native User + Membership by exact durable IDs", async () => {
    const prisma = prismaForNative({ id: membershipId, role: "workspace_owner", userId });
    const store = new PrismaMembershipStore(prisma, subjectHashSecret);

    await expect(store.resolveMembership(nativeIdentity(), workspaceId)).resolves.toEqual({
      membershipActive: true,
      role: "workspace_owner",
      membershipId,
      userId,
    });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(prisma.membership.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: membershipId, userId, workspaceId }),
    }));
  });

  it.each([
    ["wrong user", { claims: { ...nativeIdentity().claims, pl_user: "00000000-0000-4000-8000-000000000105" }, subject: "planloop-native-user:00000000-0000-4000-8000-000000000105" }],
    ["wrong membership", { claims: { ...nativeIdentity().claims, pl_membership: "00000000-0000-4000-8000-000000000106" } }],
    ["wrong organization", { claims: { ...nativeIdentity().claims, pl_org: "00000000-0000-4000-8000-000000000107" } }],
    ["native subject mismatch", { subject: "planloop-native-user:00000000-0000-4000-8000-000000000108" }],
  ])("fails closed on %s", async (_label, overrides) => {
    const prisma = prismaForNative(null);
    const store = new PrismaMembershipStore(prisma, subjectHashSecret);
    await expect(store.resolveMembership(nativeIdentity(overrides), workspaceId)).resolves.toMatchObject({ membershipActive: false, membershipId: null });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it("fails closed when the native membership is inactive or the user is inactive", async () => {
    const prisma = prismaForNative(null);
    const store = new PrismaMembershipStore(prisma, subjectHashSecret);
    await expect(store.resolveMembership(nativeIdentity(), workspaceId)).resolves.toMatchObject({ membershipActive: false, userId });
    expect(prisma.membership.findFirst.mock.calls[0]?.[0].where.status).toBe("ACTIVE");
    expect(prisma.membership.findFirst.mock.calls[0]?.[0].where.user).toEqual({ active: true });
  });

  it("keeps legacy subject-hash resolution unchanged for non-Native identities", async () => {
    const subject = "legacy-subject";
    const issuer = "https://legacy.example";
    const hash = deriveSubjectHash(issuer, subject, subjectHashSecret);
    const prisma = {
      user: { findMany: vi.fn(async () => [{ id: userId, subjectHash: hash }]) },
      membership: { findFirst: vi.fn(async () => ({ id: membershipId, role: "member", userId })) },
    } as any;
    const store = new PrismaMembershipStore(prisma, subjectHashSecret);
    await expect(store.resolveMembership({
      subject,
      normalizedIssuer: issuer,
      organizationId,
      providerBindingId: "legacy-provider",
      tenantClaimValue: null,
      claims: {},
    }, workspaceId)).resolves.toMatchObject({ membershipActive: true, membershipId, userId });
    expect(prisma.user.findMany).toHaveBeenCalledOnce();
  });
});
