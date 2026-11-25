import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { canonicalProviderGoalBindingAttestationRequestBytes, digestProviderGoalReadback, PROVIDER_GOAL_BINDING_ATTESTATION_PATH, type ProviderGoalBindingAttestationRequest } from "@planloop/shared-contracts";
import { admitGenesis } from "../src/genesisService.js";
import { attestProviderGoalBinding } from "../src/providerGoalBindingAttestationService.js";
import { recordDeviceRepositoryLocationRevision } from "../src/deviceRepositoryLocationRevisionPersistence.js";
import { upsertRepositoryRegistry } from "../src/repositoryRegistryPersistence.js";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

async function setup() {
  const client = prisma!;
  const fixture = await createPrismaFixture(client);
  const repositoryId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  const providerGoalId = `genesis-goal-${goalId}`;
  const providerThreadId = `genesis-thread-${goalId}`;
  const keys = generateKeyPairSync("ed25519");
  await client.device.create({ data: { id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, publicKeyPem: keys.publicKey.export({ type: "spki", format: "pem" }).toString(), publicKeyHash: sha256(deviceId), membershipId: fixture.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 120_000) } });
  await client.logicalRepository.create({ data: { id: repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: `genesis-${repositoryId}`, displayName: "Genesis Repository", normalizedRemoteIdentity: "https://example.test/genesis", defaultBranch: "main", status: "ACTIVE" } });
  await client.membershipRepositoryAssignment.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
  const locationObservedAt = new Date(Date.now() - 1_000);
  const locationId = randomUUID();
  const locationDigest = sha256("genesis-path");
  const location = await client.deviceRepositoryLocation.create({ data: { id: locationId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId, repositoryId, canonicalRepoPathHash: locationDigest, observedAt: locationObservedAt } });
  await recordDeviceRepositoryLocationRevision(client, location);
  await client.controlSession.create({ data: { id: sessionId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, activeGoalRef: providerGoalId, authorityRevision: 1, status: "ACTIVE" } });
  await client.goal.create({ data: { id: goalId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, codexGoalId: providerGoalId, status: "ACTIVE", createdByUserId: fixture.userId } });
  const version = await createGoalVersion(client, { goalId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, version: 1, contractSchemaVersion: 1, contractPayload: { objective: "genesis", acceptanceCriteria: [{ criterionId: "one", description: "one", required: true, verification: { verifierId: "v", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} } });
  await transitionGoalVersion(client, { goalVersionId: version.id, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, toStatus: "ACTIVE", changeReason: "genesis", diffDigest: sha256("genesis-version"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
  const binding = await bindGoalRepository(client, fixture.userId, { workspaceId: fixture.workspaceId, sessionId, goalId, goalVersionId: version.id, expectedAuthorityRevision: 1, repositoryId, canonicalRemoteIdentity: "https://example.test/genesis", branch: "main", inheritedHead: sha256("head"), inheritedStatusDigest: sha256("status") });
  // The attestation boundary rejects observations older than the current
  // GoalRepoBinding. Wait for the local clock to pass the persisted binding
  // timestamp so the fixture is valid even when PostgreSQL is a few ms ahead.
  const boundAtMs = new Date(binding.boundAt).getTime();
  let now = Date.now();
  while (now <= boundAtMs + 2) {
    await new Promise(resolve => setTimeout(resolve, 5));
    now = Date.now();
  }
  const observedAt = new Date(Math.max(boundAtMs + 1, now - 10));
  const providerReadback = { providerGoalId, providerThreadId, objective: "genesis", observedState: "ACTIVE" as const, observedAt: observedAt.toISOString() };
  const unsigned = { attestationRequestVersion: 1 as const, workspaceId: fixture.workspaceId, sessionId, deviceId, requestId: randomUUID(), issuedAt: new Date(now).toISOString(), nonce: "genesis-attestation-1", httpMethod: "POST" as const, requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH, providerReadback: { ...providerReadback, providerEvidenceDigest: digestProviderGoalReadback(providerReadback) } } satisfies Omit<ProviderGoalBindingAttestationRequest, "deviceKeySignature">;
  const attestation = await attestProviderGoalBinding(client, fixture.userId, { ...unsigned, deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned)), keys.privateKey).toString("base64url") });
  const a = attestation.readback.attestation;
  const request = { operationId: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, repositoryId, sessionId, deviceId, membershipId: fixture.membershipId, goalId, goalVersionId: version.id, goalVersion: 1, goalContractDigest: a.goalContractDigest, goalRepoBindingId: binding.bindingId, expectedAuthorityRevision: binding.authorityRevision, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, providerGoalId, providerThreadId, providerThreadBindingId: a.providerThreadBindingId, providerAttestationId: a.attestationId, providerEvidenceDigest: a.providerEvidenceDigest, deviceRepositoryLocationId: locationId, deviceRepositoryLocationRevision: a.deviceRepositoryLocationRevision, deviceRepositoryPathDigest: locationDigest, deviceRepositoryObservedAt: locationObservedAt.toISOString(), proofRequestId: a.proofRequestId, proofNonce: unsigned.nonce, proofIssuedAt: a.proofIssuedAt, deviceProofDigest: a.deviceProofDigest };
  return { fixture, repositoryId, deviceId, goalId, request };
}

describe.skipIf(!databaseUrl)("Prisma Genesis admission durability", () => {
  beforeEach(async () => { prisma = await freshPrismaTestDatabase(databaseUrl!); }, 25_000);
  afterEach(async () => { await prisma?.$disconnect(); prisma = null; });

  it("admits exactly once and returns an exact immutable replay", async () => {
    const state = await setup();
    const first = await admitGenesis(prisma!, state.fixture.userId, state.request);
    const replay = await admitGenesis(prisma!, state.fixture.userId, state.request);
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.genesisId).toBe(first.genesisId);
    expect(replay.goalId).toBe(first.goalId);
    expect(replay.goalVersionId).toBe(first.goalVersionId);
    expect(replay.goalVersion).toBe(first.goalVersion);
    expect(replay.goalRepoBindingId).toBe(first.goalRepoBindingId);
    expect(replay.authorityRevision).toBe(first.authorityRevision);
    // The provider-attested path admits the existing binding. Only
    // zero-to-one Genesis creates a new binding and advances the revision.
    expect(first.authorityRevision).toBe(state.request.expectedAuthorityRevision);
    await expect(prisma!.controlSession.findUniqueOrThrow({
      where: { id: state.request.sessionId },
      select: { authorityRevision: true, currentGoalRepoBindingId: true },
    })).resolves.toEqual({
      authorityRevision: state.request.expectedAuthorityRevision,
      currentGoalRepoBindingId: state.request.goalRepoBindingId,
    });
    await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, branch: "release" })).rejects.toMatchObject({ code: "GENESIS_IDEMPOTENCY_CONFLICT" });
    await expect((prisma! as any).genesisGuard.count({ where: { workspaceId: state.fixture.workspaceId, repositoryId: state.repositoryId } })).resolves.toBe(1);
    await expect((prisma! as any).genesisAuditEvent.count({ where: { genesisId: first.genesisId } })).resolves.toBe(1);
    await expect(prisma!.$executeRaw`UPDATE "GenesisAuditEvent" SET "action" = 'GENESIS_ADMITTED' WHERE "genesisId" = ${first.genesisId}::uuid`).rejects.toThrow(/immutable/);
    await expect(prisma!.$executeRaw`DELETE FROM "GenesisAuditEvent" WHERE "genesisId" = ${first.genesisId}::uuid`).rejects.toThrow(/immutable/);
  });

  it("rebinds the current location while retaining the exact Genesis and attestation snapshots", async () => {
    const state = await setup();
    const genesis = await admitGenesis(prisma!, state.fixture.userId, state.request);
    const workspace = await prisma!.workspace.findUnique({ where: { id: state.fixture.workspaceId }, select: { registryRevision: true } });
    expect(workspace).not.toBeNull();

    const reboundPathHash = sha256("genesis-rebound-path");
    const rebound = await upsertRepositoryRegistry(prisma!, {
      organizationId: state.fixture.organizationId,
      workspaceId: state.fixture.workspaceId,
      membershipId: state.fixture.membershipId,
      deviceId: state.deviceId,
      repositoryId: state.repositoryId,
      canonicalAlias: "genesis-repository",
      canonicalRepoPathHash: reboundPathHash,
      canonicalRemoteIdentity: "https://example.test/genesis",
      defaultBranch: "main",
      expectedRegistryRevision: workspace!.registryRevision,
      expectedLocationRevision: state.request.deviceRepositoryLocationRevision,
      actorUserId: state.fixture.userId,
    });

    const currentLocation = await prisma!.deviceRepositoryLocation.findUnique({
      where: { deviceId_repositoryId: { deviceId: state.deviceId, repositoryId: state.repositoryId } },
    });
    const revisions = await prisma!.deviceRepositoryLocationRevision.findMany({
      where: { deviceRepositoryLocationId: state.request.deviceRepositoryLocationId },
      orderBy: { locationRevision: "asc" },
    });
    const historicalGenesis = await prisma!.genesisBootstrap.findUnique({ where: { id: genesis.genesisId } });
    const historicalAttestation = await prisma!.providerGoalBindingAttestation.findUnique({
      where: { id: state.request.providerAttestationId },
      include: { deviceRepositoryLocation: true },
    });

    expect(rebound.locationRevision).toBe(state.request.deviceRepositoryLocationRevision + 1);
    expect(currentLocation).toMatchObject({ locationRevision: rebound.locationRevision, canonicalRepoPathHash: reboundPathHash });
    expect(revisions).toHaveLength(2);
    expect(revisions[0]).toMatchObject({
      locationRevision: state.request.deviceRepositoryLocationRevision,
      canonicalRepoPathHash: state.request.deviceRepositoryPathDigest,
    });
    expect(revisions[1]).toMatchObject({ locationRevision: rebound.locationRevision, canonicalRepoPathHash: reboundPathHash });
    expect(historicalGenesis).toMatchObject({
      deviceRepositoryLocationRevision: state.request.deviceRepositoryLocationRevision,
      deviceRepositoryPathDigest: state.request.deviceRepositoryPathDigest,
    });
    expect(historicalAttestation?.deviceRepositoryLocation).toMatchObject({
      locationRevision: state.request.deviceRepositoryLocationRevision,
      canonicalRepoPathHash: state.request.deviceRepositoryPathDigest,
    });
    await expect(prisma!.deviceRepositoryLocationRevision.update({
      where: {
        deviceRepositoryLocationId_locationRevision: {
          deviceRepositoryLocationId: state.request.deviceRepositoryLocationId,
          locationRevision: state.request.deviceRepositoryLocationRevision,
        },
      },
      data: { canonicalRepoPathHash: sha256("tampered-genesis-path") },
    })).rejects.toThrow();
  });

  it("captures legacy current-location updates during the Railway pre-deploy overlap", async () => {
    const state = await setup();
    const nextPathHash = sha256("legacy-writer-rebound-path");
    const nextObservedAt = new Date(Date.now() + 1_000);

    // This deliberately performs the old app's write shape: update the
    // mutable current row without calling the new revision persistence helper.
    const [updated] = await prisma!.$queryRaw<Array<{ locationRevision: number; canonicalRepoPathHash: string }>>`
      UPDATE "DeviceRepositoryLocation"
      SET "canonicalRepoPathHash" = ${nextPathHash},
          "observedAt" = ${nextObservedAt},
          "locationRevision" = "locationRevision" + 1
      WHERE "id" = ${state.request.deviceRepositoryLocationId}::uuid
      RETURNING "locationRevision", "canonicalRepoPathHash"
    `;

    const revisions = await prisma!.deviceRepositoryLocationRevision.findMany({
      where: { deviceRepositoryLocationId: state.request.deviceRepositoryLocationId },
      orderBy: { locationRevision: "asc" },
    });
    expect(updated).toMatchObject({ locationRevision: state.request.deviceRepositoryLocationRevision + 1, canonicalRepoPathHash: nextPathHash });
    expect(revisions).toHaveLength(2);
    expect(revisions[1]).toMatchObject({ locationRevision: updated!.locationRevision, canonicalRepoPathHash: nextPathHash, observedAt: nextObservedAt });
    expect(revisions[0]).toMatchObject({ locationRevision: state.request.deviceRepositoryLocationRevision, canonicalRepoPathHash: state.request.deviceRepositoryPathDigest });
  });

  it("serializes concurrent admission into one winner", async () => {
    const state = await setup();
    const results = await Promise.allSettled([admitGenesis(prisma!, state.fixture.userId, state.request), admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID() })]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected").map(result => (result as PromiseRejectedResult).reason.code)).toContain("GENESIS_ALREADY_EXISTS");
  });

  it("rejects unauthorized, wrong-scope, stale-authority, and provider-mismatch requests atomically", async () => {
    const state = await setup();
    await expect(admitGenesis(prisma!, randomUUID(), state.request)).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
    // The session revision guard runs before repository-scope resolution for
    // a repository substitution; either way the request must fail closed.
    await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID(), repositoryId: randomUUID() })).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
    await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID(), expectedAuthorityRevision: state.request.expectedAuthorityRevision + 1 })).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
    await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID(), providerEvidenceDigest: sha256("wrong-evidence") })).rejects.toMatchObject({ code: "PROVIDER_ATTESTATION_INVALID" });
    await expect((prisma! as any).genesisGuard.count({ where: { workspaceId: state.fixture.workspaceId, repositoryId: state.repositoryId } })).resolves.toBe(0);
    await expect((prisma! as any).genesisBootstrap.count({ where: { workspaceId: state.fixture.workspaceId, repositoryId: state.repositoryId } })).resolves.toBe(0);
    await expect((prisma! as any).genesisAuditEvent.count({ where: { workspaceId: state.fixture.workspaceId } })).resolves.toBe(0);
  });
});
