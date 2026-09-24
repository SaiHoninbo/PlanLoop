import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { deriveSubjectHash } from "../src/subjectIdentity.js";
import { JwksResolver } from "../src/jwksResolver.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";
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

  it("production_adapter_preview classifies an old-only target without writing", async () => {
    await withFixture(async (fixture) => {
      const previousSecret = "previous-subject-hash-test-secret-32-bytes";
      const oldHash = deriveSubjectHash(fixture.issuer, fixture.subject, previousSecret);
      await db().user.update({ where: { id: fixture.userId }, data: { subjectHash: oldHash } });
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET, previousSecret);
      const currentHash = deriveSubjectHash(fixture.issuer, fixture.subject, TEST_SUBJECT_HASH_SECRET);
      const targetFingerprint = createHash("sha256").update(currentHash, "utf8").digest("hex");

      await expect(store.previewSubjectHashRehashTarget({ operationId: randomUUID(), identity: fixture.identity, workspaceId: fixture.workspaceId }, targetFingerprint)).resolves.toEqual({ status: "OLD_ONLY_PENDING", targetFingerprint });
      await expect(db().user.findUnique({ where: { id: fixture.userId } })).resolves.toMatchObject({ subjectHash: oldHash });
    });
  });

  it("production_adapter_actor_authority requires an active owner or admin membership", async () => {
    await withFixture(async (fixture) => {
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET, "previous-subject-hash-test-secret-32-bytes");
      await expect(store.assertSubjectHashRehashActor({ actorUserId: fixture.userId, actorMembershipId: fixture.membershipId, actorRef: "actor-ref", organizationId: fixture.organizationId, workspaceId: fixture.workspaceId })).resolves.toBeUndefined();
      await db().membership.update({ where: { id_workspaceId: { id: fixture.membershipId, workspaceId: fixture.workspaceId } }, data: { role: "member" } });
      await expect(store.assertSubjectHashRehashActor({ actorUserId: fixture.userId, actorMembershipId: fixture.membershipId, actorRef: "actor-ref", organizationId: fixture.organizationId, workspaceId: fixture.workspaceId })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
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

  it("internal_beta_recovery_rebinds_one_eligible_membership_atomically_and_preserves_the_old_user", async () => {
    await withFixture(async (fixture) => {
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const recoveryIdentity = { ...fixture.identity, subject: `${fixture.subject}-oauth-principal` };
      const before = await db().membership.findUnique({ where: { id_workspaceId: { id: fixture.membershipId, workspaceId: fixture.workspaceId } } });

      const result = await store.claimExistingMembershipForPrincipal(recoveryIdentity, {
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
      });

      expect(result).toMatchObject({
        membershipActive: true,
        role: "workspace_owner",
        membershipId: fixture.membershipId,
      });
      const after = await db().membership.findUnique({ where: { id_workspaceId: { id: fixture.membershipId, workspaceId: fixture.workspaceId } } });
      expect(after).toMatchObject({
        id: before?.id,
        workspaceId: before?.workspaceId,
        role: before?.role,
        status: before?.status,
      });
      expect(after?.userId).not.toBe(fixture.userId);
      await expect(db().user.findUnique({ where: { id: fixture.userId } })).resolves.not.toBeNull();
      await expect(store.resolveMembership(recoveryIdentity, fixture.workspaceId)).resolves.toMatchObject({ membershipActive: true, membershipId: fixture.membershipId, userId: after?.userId });
      expect(await db().auditEvent.count({ where: { organizationId: fixture.organizationId, action: "INTERNAL_BETA_MEMBERSHIP_REBOUND", resourceId: fixture.membershipId } })).toBe(1);
    });
  });

  it("preservation_first_claim_binds only the exact existing membership and is retry-safe", async () => {
    await withFixture(async (fixture) => {
      const repositoryId = randomUUID();
      const operationId = randomUUID();
      await db().logicalRepository.create({
        data: {
          id: repositoryId,
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          logicalKey: `repo-${repositoryId}`,
          displayName: "Preservation-first repository",
        },
      });
      await db().membershipRepositoryAssignment.create({
        data: {
          id: randomUUID(),
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          membershipId: fixture.membershipId,
          repositoryId,
        },
      });

      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const claimIdentity = { ...fixture.identity, subject: `${fixture.subject}-first-human` };
      const request = {
        operationId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        legacyUserId: fixture.userId,
        repositoryId,
      };
      const result = await store.claimExistingMembershipForFirstUser(claimIdentity, request);
      expect(result).toMatchObject({ membershipActive: true, role: "workspace_owner", membershipId: fixture.membershipId });

      const membership = await db().membership.findUnique({ where: { id_workspaceId: { id: fixture.membershipId, workspaceId: fixture.workspaceId } } });
      expect(membership?.userId).not.toBe(fixture.userId);
      await expect(db().user.findUnique({ where: { id: fixture.userId } })).resolves.not.toBeNull();
      expect(await db().auditEvent.count({ where: { organizationId: fixture.organizationId, action: "FIRST_USER_MEMBERSHIP_CLAIMED", resourceId: fixture.membershipId } })).toBe(1);

      await expect(store.claimExistingMembershipForFirstUser(claimIdentity, request)).resolves.toMatchObject({
        membershipActive: true,
        role: "workspace_owner",
        membershipId: fixture.membershipId,
        userId: membership?.userId,
      });
    });
  });

  it("recovery_fails_closed_when_the_old_user_has_another_active_membership", async () => {
    await withFixture(async (fixture) => {
      const extraWorkspaceId = randomUUID();
      const extraMembershipId = randomUUID();
      await db().workspace.create({ data: { id: extraWorkspaceId, organizationId: fixture.organizationId, slug: `extra-${extraWorkspaceId}`, displayName: "Extra Workspace" } });
      await db().membership.create({ data: { id: extraMembershipId, userId: fixture.userId, workspaceId: extraWorkspaceId, role: "workspace_admin", status: "ACTIVE" } });

      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const result = await store.claimExistingMembershipForPrincipal(
        { ...fixture.identity, subject: `${fixture.subject}-blocked-principal` },
        { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId },
      );

      expect(result).toBeNull();
      await expect(db().membership.findUnique({ where: { id_workspaceId: { id: fixture.membershipId, workspaceId: fixture.workspaceId } } })).resolves.toMatchObject({ userId: fixture.userId });
      await db().membership.delete({ where: { id_workspaceId: { id: extraMembershipId, workspaceId: extraWorkspaceId } } });
      await db().workspace.delete({ where: { id: extraWorkspaceId } });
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

  it("reads only the config-fixed owner and compares the validated identity without exposing hashes", async () => {
    await withFixture(async (fixture) => {
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const expectedDigest = createHash("sha256").update(deriveSubjectHash(fixture.issuer, fixture.subject, TEST_SUBJECT_HASH_SECRET), "utf8").digest("hex");

      await expect(store.readOwnerSubjectRebindTarget({ targetUserId: fixture.userId, targetWorkspaceId: fixture.workspaceId, identity: fixture.identity })).resolves.toEqual({
        targetUserId: fixture.userId,
        currentSubjectHashDigest: expectedDigest,
        currentIdentityMatchesStoredSubjectHash: true,
        currentIdentityHashAssignedToDifferentUser: false,
      });
      await expect(db().membership.count({ where: { id: fixture.membershipId } })).resolves.toBe(1);
    });
  });

  it("distinguishes an unassigned current principal from a principal assigned to another user", async () => {
    await withFixture(async (fixture) => {
      const store = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const unassignedIdentity = { ...fixture.identity, subject: `${fixture.subject}-unassigned` };
      await expect(store.readOwnerSubjectRebindTarget({ targetUserId: fixture.userId, targetWorkspaceId: fixture.workspaceId, identity: unassignedIdentity })).resolves.toMatchObject({
        targetUserId: fixture.userId,
        currentIdentityMatchesStoredSubjectHash: false,
        currentIdentityHashAssignedToDifferentUser: false,
      });

      const otherUserId = randomUUID();
      const otherHash = deriveSubjectHash(fixture.issuer, `${fixture.subject}-collision`, TEST_SUBJECT_HASH_SECRET);
      await db().user.create({ data: { id: otherUserId, subjectHash: otherHash } });
      try {
        const collisionIdentity = { ...fixture.identity, subject: `${fixture.subject}-collision` };
        await expect(store.readOwnerSubjectRebindTarget({ targetUserId: fixture.userId, targetWorkspaceId: fixture.workspaceId, identity: collisionIdentity })).resolves.toMatchObject({
          targetUserId: fixture.userId,
          currentIdentityMatchesStoredSubjectHash: false,
          currentIdentityHashAssignedToDifferentUser: true,
        });
      } finally {
        await db().user.delete({ where: { id: otherUserId } });
      }
    });
  });
});
