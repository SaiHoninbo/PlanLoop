import { describe, expect, it, vi } from "vitest";
import { PrismaNativeHumanAuthIdentityStore, PrismaNativeHumanAuthStore } from "../src/stores/prismaNativeHumanAuthStore.js";

type Row = Record<string, any>;

function fakePrisma() {
  const rows = new Map<string, Row>();
  const transaction = {
    findUnique: async ({ where }: any) => {
      if (where.id) return rows.get(where.id) ?? null;
      if (where.authorizationCodeHash) return [...rows.values()].find(row => row.authorizationCodeHash === where.authorizationCodeHash) ?? null;
      return null;
    },
    create: async ({ data }: any) => {
      const row = { ...data };
      rows.set(row.id, row);
      return row;
    },
    count: async ({ where }: any) => [...rows.values()].filter(row =>
      row.organizationId === where.organizationId
      && row.createdAt >= where.createdAt.gte
      && row.createdAt <= where.createdAt.lte
      && (where.subjectHash === undefined || row.subjectHash === where.subjectHash)
      && (where.rateSourceKeyHash === undefined || row.rateSourceKeyHash === where.rateSourceKeyHash),
    ).length,
    update: async ({ where, data }: any) => {
      const row = rows.get(where.id);
      if (!row) throw new Error("missing row");
      for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === "object" && "increment" in value) row[key] += (value as any).increment;
        else row[key] = value;
      }
      return row;
    },
  };
  const prisma: any = {
    humanAuthChallenge: transaction,
    user: { findUnique: vi.fn(async () => ({ id: "user-1" })) },
    $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback({ humanAuthChallenge: transaction })),
  };
  return { prisma, rows };
}

const base = {
  id: "tx-1",
  organizationId: "org-1",
  stateHash: "state-digest",
  audience: "planloop",
  codeChallenge: "challenge",
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_000_600_000,
  maxAttempts: 2,
};

describe("Prisma native Human Auth store", () => {
  it("persists the complete state machine and uses a serializable transaction for admission", async () => {
    const { prisma } = fakePrisma();
    const store = new PrismaNativeHumanAuthStore(prisma);
    const created = await store.createTransaction(base);
    expect(created.status).toBe("EMAIL_PENDING");
    const attached = await store.attachChallengeWithRateLimit({
      id: base.id,
      stateHash: base.stateHash,
      subjectHash: "A".repeat(43),
      rateSourceKeyHash: "B".repeat(43),
      challengeHash: "C".repeat(43),
      challengeExpiresAt: 1_700_000_300_000,
      now: 1_700_000_001_000,
      windowMs: 900_000,
      subjectLimit: 3,
      sourceLimit: 20,
    });
    expect(attached).toMatchObject({ status: "CHALLENGE_PENDING", subjectHash: "A".repeat(43), rateSourceKeyHash: "B".repeat(43) });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));

    const authorized = await store.consumeChallenge({ id: base.id, stateHash: base.stateHash, challengeHash: "C".repeat(43), authorizationCodeHash: "D".repeat(43), authorizationCodeExpiresAt: 1_700_000_400_000, now: 1_700_000_002_000 });
    expect(authorized.status).toBe("AUTHORIZED");
    const consumed = await store.consumeAuthorizationCode({ authorizationCodeHash: "D".repeat(43), stateHash: base.stateHash, clientId: "planloop-desktop", redirectUri: "com.planloop.desktop://oauth/callback", codeChallenge: "challenge", now: 1_700_000_003_000 });
    expect(consumed.status).toBe("CONSUMED");
  });

  it("commits failed verification attempts before returning the domain error", async () => {
    const { prisma } = fakePrisma();
    const store = new PrismaNativeHumanAuthStore(prisma);
    await store.createTransaction(base);
    await store.attachChallengeWithRateLimit({ id: base.id, stateHash: base.stateHash, subjectHash: "A".repeat(43), rateSourceKeyHash: "B".repeat(43), challengeHash: "C".repeat(43), challengeExpiresAt: 1_700_000_300_000, now: 1_700_000_001_000, windowMs: 900_000, subjectLimit: 3, sourceLimit: 20 });
    await expect(store.consumeChallenge({ id: base.id, stateHash: base.stateHash, challengeHash: "Z".repeat(43), now: 1_700_000_002_000 })).rejects.toMatchObject({ code: "HUMAN_AUTH_CODE_INVALID" });
    expect((await store.readTransaction(base.id))?.attemptCount).toBe(1);
  });

  it("resolves only the canonical existing User subject hash", async () => {
    const { prisma } = fakePrisma();
    const store = new PrismaNativeHumanAuthIdentityStore(prisma);
    await expect(store.resolveUserBySubjectHash({ organizationId: "org-1", subjectHash: "subject-digest" })).resolves.toEqual({ userId: "user-1" });
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { subjectHash: "subject-digest" }, select: { id: true } });
  });
});
