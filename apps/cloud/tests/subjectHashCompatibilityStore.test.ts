import { describe, expect, it, vi } from "vitest";
import { deriveSubjectHash } from "../src/subjectIdentity.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";

const currentSecret = "test-current-subject-hash-secret-0001";
const previousSecret = "test-previous-subject-hash-secret-0001";
const identity = { normalizedIssuer: "https://idp.example", subject: "subject-1", organizationId: "org-1", providerBindingId: "provider-1", tenantClaimValue: null, claims: {} } as const;

function makePrisma(users: Array<{ id: string; subjectHash: string }>) {
  const state = { users: users.map((u) => ({ ...u })) };
  const user = {
    findMany: vi.fn(async ({ where }: any) => state.users.filter((u) => where.subjectHash.in.includes(u.subjectHash))),
    findUnique: vi.fn(async ({ where }: any) => state.users.find((u) => where.id ? u.id === where.id : u.subjectHash === where.subjectHash) ?? null),
    updateMany: vi.fn(async ({ where, data }: any) => { const u = state.users.find((x) => x.id === where.id && x.subjectHash === where.subjectHash); if (!u) return { count: 0 }; u.subjectHash = data.subjectHash; return { count: 1 }; }),
  };
  const membership = { findFirst: vi.fn(async ({ where }: any) => where.userId === state.users[0]?.id && where.workspaceId === "workspace-1" ? { id: "membership-1", userId: where.userId, role: "workspace_owner" } : null) };
  const prisma: any = { user, membership };
  prisma.$transaction = vi.fn(async (cb: any) => cb(prisma));
  return { prisma, state, user, membership };
}

describe("subject hash compatibility store", () => {
  it("resolves old-only without writing", async () => {
    const old = deriveSubjectHash(identity.normalizedIssuer, identity.subject, previousSecret);
    const { prisma, state } = makePrisma([{ id: "user-1", subjectHash: old }]);
    const store = new PrismaMembershipStore(prisma, currentSecret, previousSecret);
    await expect(store.resolveMembership(identity, "workspace-1")).resolves.toMatchObject({ membershipActive: true, userId: "user-1" });
    expect(state.users[0]?.subjectHash).toBe(old);
  });

  it("fails closed for different-user and same-user dual matches", async () => {
    const current = deriveSubjectHash(identity.normalizedIssuer, identity.subject, currentSecret);
    const old = deriveSubjectHash(identity.normalizedIssuer, identity.subject, previousSecret);
    const different = makePrisma([{ id: "new", subjectHash: current }, { id: "old", subjectHash: old }]);
    const store = new PrismaMembershipStore(different.prisma, currentSecret, previousSecret);
    await expect(store.resolveMembership(identity, "workspace-1")).resolves.toMatchObject({ membershipActive: false, userId: null });
    expect(different.membership.findFirst).not.toHaveBeenCalled();
    const same = makePrisma([{ id: "same", subjectHash: current }, { id: "same", subjectHash: old }]);
    const authorizer = { authorize: vi.fn() };
    const rehash = new PrismaMembershipStore(same.prisma, currentSecret, previousSecret, authorizer);
    await expect(rehash.rehashSubjectHashForMembership({ operationId: "dual", identity, workspaceId: "workspace-1" })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AMBIGUOUS" });
  });

  it("rehashes old-only exactly once with explicit authorization", async () => {
    const old = deriveSubjectHash(identity.normalizedIssuer, identity.subject, previousSecret);
    const current = deriveSubjectHash(identity.normalizedIssuer, identity.subject, currentSecret);
    const { prisma, state, user } = makePrisma([{ id: "user-1", subjectHash: old }]);
    const authorizer = { authorize: vi.fn() };
    const store = new PrismaMembershipStore(prisma, currentSecret, previousSecret, authorizer);
    const request = { operationId: "rehash", identity, workspaceId: "workspace-1" };
    await expect(store.rehashSubjectHashForMembership(request)).resolves.toEqual({ status: "OLD_ONLY_REHASHED", userId: "user-1" });
    await expect(store.rehashSubjectHashForMembership(request)).resolves.toEqual({ status: "NEW_ONLY", userId: "user-1" });
    expect(state.users[0]?.subjectHash).toBe(current);
    expect(user.updateMany).toHaveBeenCalledTimes(1);
  });

  it("rejects collision and CAS race without writing", async () => {
    const old = deriveSubjectHash(identity.normalizedIssuer, identity.subject, previousSecret);
    const current = deriveSubjectHash(identity.normalizedIssuer, identity.subject, currentSecret);
    const collision = makePrisma([{ id: "old", subjectHash: old }]);
    collision.user.findUnique.mockResolvedValue({ id: "other", subjectHash: current });
    const store = new PrismaMembershipStore(collision.prisma, currentSecret, previousSecret, { authorize: vi.fn() });
    await expect(store.rehashSubjectHashForMembership({ operationId: "collision", identity, workspaceId: "workspace-1" })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_COLLISION" });
    expect(collision.user.updateMany).not.toHaveBeenCalled();
    const race = makePrisma([{ id: "old", subjectHash: old }]);
    race.user.updateMany.mockResolvedValue({ count: 0 });
    const raceStore = new PrismaMembershipStore(race.prisma, currentSecret, previousSecret, { authorize: vi.fn() });
    await expect(raceStore.rehashSubjectHashForMembership({ operationId: "cas", identity, workspaceId: "workspace-1" })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_CAS_FAILED" });
  });

  it("requires an explicit authorizer and active authority", async () => {
    const old = deriveSubjectHash(identity.normalizedIssuer, identity.subject, previousSecret);
    const disabled = makePrisma([{ id: "user-1", subjectHash: old }]);
    await expect(new PrismaMembershipStore(disabled.prisma, currentSecret, previousSecret).rehashSubjectHashForMembership({ operationId: "disabled", identity, workspaceId: "workspace-1" })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_REHASH_DISABLED" });
    const unresolved = makePrisma([{ id: "user-1", subjectHash: old }]);
    unresolved.membership.findFirst.mockResolvedValue(null);
    const store = new PrismaMembershipStore(unresolved.prisma, currentSecret, previousSecret, { authorize: vi.fn() });
    await expect(store.rehashSubjectHashForMembership({ operationId: "authority", identity, workspaceId: "workspace-1" })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
    expect(unresolved.user.updateMany).not.toHaveBeenCalled();
  });

  it("resolves a native bearer by exact User and Membership IDs without deriving subjectHash", async () => {
    const userId = "00000000-0000-4000-8000-000000000601";
    const membershipId = "00000000-0000-4000-8000-000000000602";
    const prisma: any = {
      user: { findMany: vi.fn(), findUnique: vi.fn() },
      membership: {
        findFirst: vi.fn(async ({ where }: any) =>
          where.id === membershipId && where.userId === userId && where.workspaceId === "workspace-native"
            ? { id: membershipId, userId, role: "workspace_owner" }
            : null,
        ),
      },
    };
    const store = new PrismaMembershipStore(prisma, currentSecret);
    const nativeIdentity = {
      normalizedIssuer: "https://planloop.foodiebro.tech",
      subject: "planloop-native-user:" + userId,
      organizationId: "00000000-0000-4000-8000-000000000603",
      providerBindingId: "planloop-native-human",
      tenantClaimValue: null,
      claims: {
        pl_org: "00000000-0000-4000-8000-000000000603",
        pl_identity_authority: "PLANLOOP_NATIVE",
        pl_user: userId,
        pl_membership: membershipId,
      },
    };
    await expect(store.resolveMembership(nativeIdentity, "workspace-native")).resolves.toEqual({
      membershipActive: true,
      role: "workspace_owner",
      membershipId,
      userId,
    });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});
