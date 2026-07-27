import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { deriveSubjectHash } from "../src/subjectIdentity.js";
import { JwksResolver } from "../src/jwksResolver.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";
import { OWNER_SUBJECT_READBACK_ORGANIZATION_SLUG, OWNER_SUBJECT_READBACK_WORKSPACE_SLUG } from "../src/ownerSubjectRebindService.js";
import { PrismaProviderCandidateStore } from "../src/stores/prismaProviderCandidateStore.js";
import { cleanupPrismaFixture, createPrismaFixture, TEST_SUBJECT_HASH_SECRET, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;

function db(): PrismaClient {
  if (!prisma) throw new Error("TEST_DATABASE_URL is required for Prisma integration tests");
  return prisma;
}

async function withFixture<T>(callback: (fixture: PrismaFixture) => Promise<T>): Promise<T> {
  const fixture = await createPrismaFixture(db());
  try {
    return await callback(fixture);
  } finally {
    await cleanupPrismaFixture(db(), fixture);
  }
}

describe.skipIf(!databaseUrl)("Prisma provider and membership integration", () => {
  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("provider_metadata_lookup reads only public OAuth metadata", async () => {
    await withFixture(async (fixture) => {
      const store = new PrismaProviderCandidateStore(db(), new JwksResolver());
      const discovery = await store.findPublicProviders(fixture.organizationSlug);
      expect(discovery).toMatchObject({ organizationId: fixture.organizationId, organizationSlug: fixture.organizationSlug });
      expect(discovery?.providers).toEqual([expect.objectContaining({
        authorizationIssuer: fixture.issuer,
        canonicalAudience: fixture.audience,
        authorizationEndpoint: `${fixture.issuer}/authorize`,
        tokenEndpoint: `${fixture.issuer}/token`,
        clientId: expect.stringContaining("client-"),
        scopes: ["openid", "profile"],
        pkceMethod: "S256",
        redirectUri: "com.planloop.desktop://oauth/callback",
      })]);
    });
  });

  it("provider_candidate_lookup resolves a real row through bounded JWKS", async () => {
    await withFixture(async (fixture) => {
      const jwk = { kty: "oct", alg: "HS256", kid: "integration-key", k: "YjFhLWludGVncmF0aW9uLWtleS0zMi1ieXRlcw" } as const;
      const resolver = new JwksResolver({ fetchImpl: async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }) });
      const store = new PrismaProviderCandidateStore(db(), resolver);
      const candidates = await store.findCandidates({ unverifiedIssuer: fixture.issuer, unverifiedAudiences: [fixture.audience], unverifiedKeyId: jwk.kid });
      expect(candidates).toHaveLength(1);
      expect(candidates[0]).toMatchObject({ organizationId: fixture.organizationId, normalizedIssuer: fixture.issuer, canonicalAudience: fixture.audience });
      expect(candidates[0]?.verificationKey).toBeDefined();
    });
  });

  it("membership_resolution accepts an active membership", async () => {
    await withFixture(async (fixture) => {
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      await expect(store.resolveMembership(fixture.identity, fixture.workspaceId)).resolves.toEqual({ membershipActive: true, role: "workspace_owner", membershipId: fixture.membershipId, userId: fixture.userId });
    });
  });

  it("inactive_membership_rejection fails closed", async () => {
    await withFixture(async (fixture) => {
      await db().membership.update({ where: { userId_workspaceId: { userId: fixture.userId, workspaceId: fixture.workspaceId } }, data: { status: "SUSPENDED" } });
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      await expect(store.resolveMembership(fixture.identity, fixture.workspaceId)).resolves.toMatchObject({ membershipActive: false, role: "" });
    });
  });

  it("workspace_organization_mismatch and issuer separation fail closed", async () => {
    await withFixture(async (fixture) => {
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const wrongIssuer = { ...fixture.identity, normalizedIssuer: "https://wrong-issuer.example" };
      await expect(store.resolveMembership(wrongIssuer, fixture.workspaceId)).resolves.toMatchObject({ membershipActive: false });
      await expect(store.resolveMembership(fixture.identity, "00000000-0000-4000-8000-000000000099")).resolves.toMatchObject({ membershipActive: false });
    });
  });

  it("rebinds exactly one owner hash and rejects a second use of the old digest", async () => {
    await withFixture(async (fixture) => {
      const staleHash = deriveSubjectHash(fixture.issuer, "stale-owner-subject", TEST_SUBJECT_HASH_SECRET);
      await db().user.update({ where: { id: fixture.userId }, data: { subjectHash: staleHash } });
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const operationId = randomUUID();
      const expectedHashDigest = createHash("sha256").update(staleHash, "utf8").digest("hex");

      await expect(store.rebindOwnerSubjectHash({
        operationId,
        targetUserId: fixture.userId,
        targetWorkspaceId: fixture.workspaceId,
        expectedHashDigest,
        identity: fixture.identity,
      })).resolves.toEqual({ updated: 1 });
      await expect(store.resolveMembership(fixture.identity, fixture.workspaceId)).resolves.toMatchObject({ membershipActive: true, role: "workspace_owner", userId: fixture.userId });
      expect(await db().auditEvent.count({ where: { organizationId: fixture.organizationId, action: "OWNER_SUBJECT_HASH_REBOUND", resourceId: fixture.userId } })).toBe(1);
      await expect(store.rebindOwnerSubjectHash({
        operationId,
        targetUserId: fixture.userId,
        targetWorkspaceId: fixture.workspaceId,
        expectedHashDigest,
        identity: fixture.identity,
      })).rejects.toMatchObject({ code: "OWNER_HASH_DIGEST_MISMATCH", httpStatus: 409 });
    });
  });

  it("reads only the fixed owner id and subject hash digest", async () => {
    await withFixture(async (fixture) => {
      await db().organization.update({ where: { id: fixture.organizationId }, data: { slug: OWNER_SUBJECT_READBACK_ORGANIZATION_SLUG } });
      await db().workspace.update({ where: { id: fixture.workspaceId }, data: { slug: OWNER_SUBJECT_READBACK_WORKSPACE_SLUG } });
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const expectedDigest = createHash("sha256").update(deriveSubjectHash(fixture.issuer, fixture.subject, TEST_SUBJECT_HASH_SECRET), "utf8").digest("hex");

      await expect(store.readOwnerSubjectRebindTarget({ identity: fixture.identity })).resolves.toEqual({ targetUserId: fixture.userId, currentSubjectHashDigest: expectedDigest });
      await expect(db().membership.count({ where: { id: fixture.membershipId } })).resolves.toBe(1);
    });
  });
});
