import { afterAll, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { canonicalProviderGoalBindingAttestationRequestBytes, digestProviderGoalReadback, PROVIDER_GOAL_BINDING_ATTESTATION_PATH, type ProviderGoalBindingAttestationRequest } from "@planloop/shared-contracts";
import { admitGenesis } from "../src/genesisService.js";
import { attestProviderGoalBinding } from "../src/providerGoalBindingAttestationService.js";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { cleanupPrismaFixture, createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

async function setup() {
  prisma ??= new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  const fixture = await createPrismaFixture(prisma);
  const repositoryId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  const providerGoalId = `genesis-goal-${goalId}`;
  const providerThreadId = `genesis-thread-${goalId}`;
  const keys = generateKeyPairSync("ed25519");
  await prisma.device.create({ data: { id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, publicKeyPem: keys.publicKey.export({ type: "spki", format: "pem" }).toString(), publicKeyHash: sha256(deviceId), membershipId: fixture.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 120_000) } });
  await prisma.logicalRepository.create({ data: { id: repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: `genesis-${repositoryId}`, displayName: "Genesis Repository", normalizedRemoteIdentity: "https://example.test/genesis", defaultBranch: "main", status: "ACTIVE" } });
  await prisma.membershipRepositoryAssignment.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
  const locationObservedAt = new Date(Date.now() - 1_000);
  const locationId = randomUUID();
  const locationDigest = sha256("genesis-path");
  await prisma.deviceRepositoryLocation.create({ data: { id: locationId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId, repositoryId, canonicalRepoPathHash: locationDigest, observedAt: locationObservedAt } });
  await prisma.controlSession.create({ data: { id: sessionId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, activeGoalRef: providerGoalId, authorityRevision: 1, status: "ACTIVE" } });
  await prisma.goal.create({ data: { id: goalId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, codexGoalId: providerGoalId, status: "ACTIVE", createdByUserId: fixture.userId } });
  const version = await createGoalVersion(prisma, { goalId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, version: 1, contractSchemaVersion: 1, contractPayload: { objective: "genesis", acceptanceCriteria: [{ criterionId: "one", description: "one", required: true, verification: { verifierId: "v", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} } });
  await transitionGoalVersion(prisma, { goalVersionId: version.id, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, toStatus: "ACTIVE", changeReason: "genesis", diffDigest: sha256("genesis-version"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
  const binding = await bindGoalRepository(prisma, fixture.userId, { workspaceId: fixture.workspaceId, sessionId, goalId, goalVersionId: version.id, expectedAuthorityRevision: 1, repositoryId, canonicalRemoteIdentity: "https://example.test/genesis", branch: "main", inheritedHead: sha256("head"), inheritedStatusDigest: sha256("status") });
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
  const attestation = await attestProviderGoalBinding(prisma, fixture.userId, { ...unsigned, deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned)), keys.privateKey).toString("base64url") });
  const a = attestation.readback.attestation;
  const request = { operationId: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, repositoryId, sessionId, deviceId, membershipId: fixture.membershipId, goalId, goalVersionId: version.id, goalVersion: 1, goalContractDigest: a.goalContractDigest, goalRepoBindingId: binding.bindingId, expectedAuthorityRevision: binding.authorityRevision, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, providerGoalId, providerThreadId, providerThreadBindingId: a.providerThreadBindingId, providerAttestationId: a.attestationId, providerEvidenceDigest: a.providerEvidenceDigest, deviceRepositoryLocationId: locationId, deviceRepositoryLocationRevision: a.deviceRepositoryLocationRevision, deviceRepositoryPathDigest: locationDigest, deviceRepositoryObservedAt: locationObservedAt.toISOString(), proofRequestId: a.proofRequestId, proofNonce: unsigned.nonce, proofIssuedAt: a.proofIssuedAt, deviceProofDigest: a.deviceProofDigest };
  return { fixture, repositoryId, deviceId, goalId, request };
}

async function cleanup(state: Awaited<ReturnType<typeof setup>>) {
  await prisma!.$executeRawUnsafe('TRUNCATE TABLE "GenesisAuditEvent", "GenesisBootstrap", "GenesisGuard", "ProviderGoalBindingAttestationNonce", "ProviderGoalBindingAttestation"');
  await prisma!.providerThreadBinding.deleteMany({ where: { organizationId: state.fixture.organizationId } });
  await cleanupPrismaFixture(prisma!, state.fixture);
}

describe.skipIf(!databaseUrl)("Prisma Genesis admission durability", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("admits exactly once and returns an exact immutable replay", async () => {
    const state = await setup();
    try {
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
      expect(first.authorityRevision).toBe(state.request.expectedAuthorityRevision + 1);
      await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, branch: "release" })).rejects.toMatchObject({ code: "GENESIS_IDEMPOTENCY_CONFLICT" });
      await expect((prisma! as any).genesisGuard.count({ where: { workspaceId: state.fixture.workspaceId, repositoryId: state.repositoryId } })).resolves.toBe(1);
      await expect((prisma! as any).genesisAuditEvent.count({ where: { genesisId: first.genesisId } })).resolves.toBe(1);
      await expect(prisma!.$executeRaw`UPDATE "GenesisAuditEvent" SET "action" = 'GENESIS_ADMITTED' WHERE "genesisId" = ${first.genesisId}::uuid`).rejects.toThrow(/immutable/);
      await expect(prisma!.$executeRaw`DELETE FROM "GenesisAuditEvent" WHERE "genesisId" = ${first.genesisId}::uuid`).rejects.toThrow(/immutable/);
    } finally { await cleanup(state); }
  });

  it("serializes concurrent admission into one winner", async () => {
    const state = await setup();
    try {
      const results = await Promise.allSettled([admitGenesis(prisma!, state.fixture.userId, state.request), admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID() })]);
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter(result => result.status === "rejected").map(result => (result as PromiseRejectedResult).reason.code)).toContain("GENESIS_ALREADY_EXISTS");
    } finally { await cleanup(state); }
  });

  it("rejects unauthorized, wrong-scope, stale-authority, and provider-mismatch requests atomically", async () => {
    const state = await setup();
    try {
      await expect(admitGenesis(prisma!, randomUUID(), state.request)).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
      // The session revision guard runs before repository-scope resolution for
      // a repository substitution; either way the request must fail closed.
      await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID(), repositoryId: randomUUID() })).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
      await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID(), expectedAuthorityRevision: state.request.expectedAuthorityRevision + 1 })).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
      await expect(admitGenesis(prisma!, state.fixture.userId, { ...state.request, operationId: randomUUID(), providerEvidenceDigest: sha256("wrong-evidence") })).rejects.toMatchObject({ code: "PROVIDER_ATTESTATION_INVALID" });
      await expect((prisma! as any).genesisGuard.count({ where: { workspaceId: state.fixture.workspaceId, repositoryId: state.repositoryId } })).resolves.toBe(0);
      await expect((prisma! as any).genesisBootstrap.count({ where: { workspaceId: state.fixture.workspaceId, repositoryId: state.repositoryId } })).resolves.toBe(0);
      await expect((prisma! as any).genesisAuditEvent.count({ where: { workspaceId: state.fixture.workspaceId } })).resolves.toBe(0);
    } finally { await cleanup(state); }
  });
});
