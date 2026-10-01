import { describe, expect, it, vi } from "vitest";
import { PrismaNativeHumanAuthIdentityStore, PrismaNativeHumanAuthStore } from "../src/stores/prismaNativeHumanAuthStore.js";

const organizationId = "00000000-0000-4000-8000-000000000501";
const userId = "00000000-0000-4000-8000-000000000502";
const membershipId = "00000000-0000-4000-8000-000000000503";

function fakePrisma() {
  const rows = new Map<string, any>();
  const challenge = {
    findFirst: vi.fn(async ({ where }: any) => {
      if (where.transactionHash?.endsWith) return [...rows.values()].find(row => row.transactionHash.endsWith(where.transactionHash.endsWith)) ?? null;
      if (where.transactionHash?.startsWith) return null;
      return null;
    }),
    findUnique: vi.fn(async ({ where }: any) => {
      if (where.id) return rows.get(where.id) ?? null;
      if (where.authorizationCodeHash) return [...rows.values()].find(row => row.authorizationCodeHash === where.authorizationCodeHash) ?? null;
      return null;
    }),
    count: vi.fn(async () => 0),
    create: vi.fn(async ({ data }: any) => {
      const row = { ...data };
      rows.set(row.id, row);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const row = rows.get(where.id);
      if (!row || (where.consumedAt === null && row.consumedAt != null) || (where.attemptCount !== undefined && row.attemptCount !== where.attemptCount)) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    }),
  };
  const tx = { humanAuthChallenge: challenge };
  const prisma: any = {
    humanAuthChallenge: challenge,
    user: {
      findMany: vi.fn(async () => [{
        id: userId,
        emailNormalized: "native@example.test",
        active: true,
        memberships: [{ id: membershipId, workspace: { organizationId } }],
      }]),
      findUnique: vi.fn(async () => ({
        id: userId,
        emailNormalized: "native@example.test",
        active: true,
        memberships: [{ id: membershipId }],
      })),
    },
    $transaction: vi.fn(async (callback: (value: any) => Promise<unknown>) => callback(tx)),
  };
  return { prisma, rows, challenge };
}

const base = {
  id: "00000000-0000-4000-8000-000000000504",
  organizationId,
  transactionDigest: "T".repeat(43),
  sourceDigest: "S".repeat(43),
  nativeUserId: userId,
  nativeMembershipId: membershipId,
  emailNormalized: "native@example.test",
  otpHash: "O".repeat(43),
  codeChallenge: "C".repeat(43),
  stateHash: "H".repeat(43),
  expiresAt: 1_700_000_600_000,
  maxAttempts: 2,
  createdAt: 1_700_000_000_000,
  now: 1_700_000_001_000,
  windowMs: 900_000,
  subjectLimit: 3,
  sourceLimit: 20,
};

describe("Prisma native Human Auth live-schema adapter", () => {
  it("writes the exact native XOR principal into the existing challenge table", async () => {
    const { prisma } = fakePrisma();
    const store = new PrismaNativeHumanAuthStore(prisma);
    const created = await store.createChallengeWithRateLimit(base);
    expect(created).toMatchObject({
      authorityKind: "PLANLOOP_NATIVE",
      identityBindingId: null,
      nativeUserId: userId,
      nativeMembershipId: membershipId,
      emailNormalized: "native@example.test",
      clientId: "planloop-desktop",
      redirectUri: "com.planloop.desktop://oauth/callback",
    });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.humanAuthChallenge.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        authorityKind: "PLANLOOP_NATIVE",
        identityBindingId: null,
        nativeUserId: userId,
        nativeMembershipId: membershipId,
      }),
    }));
  });

  it("persists password recovery using the existing recovery challenge purpose", async () => {
    const { prisma } = fakePrisma();
    const store = new PrismaNativeHumanAuthStore(prisma);
    const created = await store.createChallengeWithRateLimit({
      ...base,
      purpose: "RECOVERY",
      clientId: "planloop-cloud-admin",
      redirectUri: "https://planloop.example/admin/callback",
    });

    expect(created).toMatchObject({
      purpose: "RECOVERY",
      clientId: "planloop-cloud-admin",
      redirectUri: "https://planloop.example/admin/callback",
    });
    expect(prisma.humanAuthChallenge.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        purpose: "RECOVERY",
        clientId: "planloop-cloud-admin",
        redirectUri: "https://planloop.example/admin/callback",
      }),
    }));
  });

  it("records failed OTP attempts before returning the invalid-code error", async () => {
    const { prisma } = fakePrisma();
    const store = new PrismaNativeHumanAuthStore(prisma);
    await store.createChallengeWithRateLimit(base);
    await expect(store.consumeChallenge({
      id: base.id,
      organizationId,
      transactionDigest: base.transactionDigest,
      otpHash: "Z".repeat(43),
      now: base.now + 1,
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_CODE_INVALID" });
    expect(prisma.humanAuthChallenge.updateMany).toHaveBeenCalled();
  });

  it("resolves only active native email principals and never reads subjectHash", async () => {
    const { prisma } = fakePrisma();
    const store = new PrismaNativeHumanAuthIdentityStore(prisma);
    await expect(store.findNativePrincipalsByEmail({ organizationId, emailNormalized: "native@example.test" })).resolves.toEqual([{
      userId,
      membershipId,
      organizationId,
      emailNormalized: "native@example.test",
    }]);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ emailNormalized: "native@example.test", active: true }),
    }));
    expect(JSON.stringify(prisma.user.findMany.mock.calls)).not.toContain("subjectHash");
    await expect(store.findNativePrincipal({ organizationId, userId, membershipId })).resolves.toMatchObject({ userId, membershipId, organizationId });
  });
});
