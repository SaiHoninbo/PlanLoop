import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createNativeHumanAuthProductionWiring } from "../src/server.js";
import { createNativeApiTestRuntime } from "./helpers/nativeApiAuthFixture.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (!new Set(["localhost", "127.0.0.1", "::1", "[::1]"]).has(url.hostname)
      || !decodeURIComponent(url.pathname).startsWith("/planloop_m2c_test_")) {
    throw new Error("TEST_DATABASE_URL must point to a disposable local planloop_m2c_test_* database");
  }
}
const integration = databaseUrl ? describe : describe.skip;
const clients: PrismaClient[] = [];

function client(): PrismaClient {
  if (!databaseUrl) throw new Error("A disposable local TEST_DATABASE_URL is required");
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  clients.push(prisma);
  return prisma;
}

afterAll(async () => {
  await Promise.all(clients.map(prisma => prisma.$disconnect()));
});

integration("native human refresh receipt PostgreSQL persistence", () => {
  it("atomically returns the original encrypted receipt for one duplicate refresh ID", async () => {
    const prisma = client();
    const identity = await createPrismaFixture(prisma);
    const testRuntime = createNativeApiTestRuntime(identity.organizationId);
    const native = createNativeHumanAuthProductionWiring(
      { ...testRuntime.config, organizationId: identity.organizationId },
      null,
      {},
      prisma,
    );
    const revocations = native.humanTokenRevocations!;
    const input = {
      tokenId: randomUUID(),
      grantId: randomUUID(),
      organizationId: identity.organizationId,
      userId: identity.userId,
      requestDigest: "refresh-request-digest-v1",
      receiptCiphertext: "opaque-encrypted-refresh-receipt",
    };

    const outcomes = await Promise.all([
      revocations.consumeRefreshWithReceipt(input),
      revocations.consumeRefreshWithReceipt(input),
    ]);

    expect(outcomes.filter(outcome => outcome.created)).toHaveLength(1);
    expect(outcomes.filter(outcome => !outcome.created)).toHaveLength(1);
    const duplicate = outcomes.find(outcome => !outcome.created);
    expect(duplicate?.receipt).toMatchObject({
      action: "NATIVE_HUMAN_OAUTH_REFRESH_CONSUMED",
      organizationId: identity.organizationId,
      actorUserId: identity.userId,
      resourceType: "OAUTH_REFRESH_GRANT",
      resourceId: input.grantId,
      metadata: {
        schemaVersion: 1,
        requestDigest: input.requestDigest,
        receiptCiphertext: input.receiptCiphertext,
      },
    });

    const differentRequest = await revocations.consumeRefreshWithReceipt({
      ...input,
      requestDigest: "different-refresh-request-digest",
      receiptCiphertext: "another-ciphertext",
    });
    expect(differentRequest.created).toBe(false);
    expect(differentRequest.receipt?.metadata).toMatchObject({
      requestDigest: input.requestDigest,
      receiptCiphertext: input.receiptCiphertext,
    });
  });
});
