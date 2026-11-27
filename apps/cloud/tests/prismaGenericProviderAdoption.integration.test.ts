import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  canonicalProviderGoalBindingAttestationRequestBytes,
  digestProviderGoalReadback,
  PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  type ProviderGoalBindingAttestationRequest,
} from "@planloop/shared-contracts";
import { admitGenesis, canonicalGenesisDeviceProofBytes, type GenesisAdmissionRequest } from "../src/genesisService.js";
import { recordDeviceRepositoryLocationRevision } from "../src/deviceRepositoryLocationRevisionPersistence.js";
import { adoptGenericProviderGoal } from "../src/lifecycleResolverService.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe.skipIf(!databaseUrl)("Prisma generic provider adoption successor binding", () => {
  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("preserves the Genesis predecessor and atomically creates exactly one provider successor", async () => {
    prisma ??= new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    const fixture = await createPrismaFixture(prisma);
    const repositoryId = randomUUID();
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const locationId = randomUUID();
    const goalRef = `planloop-generic-successor-${randomUUID()}`;
    const providerGoalId = `codex-generic-successor-${randomUUID()}`;
    const providerThreadId = `codex-thread-successor-${randomUUID()}`;
    const keys = generateKeyPairSync("ed25519");
    const canonicalRemoteIdentity = "https://example.test/append-only";
    const inheritedHead = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const inheritedStatusDigest = sha256("append-only-status");
    const locationDigest = sha256("append-only-location");
    const objective = "PLANLOOP_GENERIC_SUCCESSOR_INTEGRATION_V1";
    const contractPayload = {
      objective,
      acceptanceCriteria: [{
        criterionId: "successor-binding",
        description: "the provider successor is bound without rewriting Genesis history",
        required: true,
        verification: {
          verifierId: "integration-verifier",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: {},
          expectedResult: { status: "PASS" },
          freeFormCommand: false,
        },
      }],
      constraints: ["one repository"],
      nonGoals: ["production rollout"],
      stopConditions: ["authority mismatch"],
      verificationPolicy: { independentVerifier: true },
    };
    const now = Date.now();
    const locationObservedAt = new Date(now - 4_000);
    await prisma.device.create({
      data: {
        id: deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        publicKeyPem: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
        publicKeyHash: sha256(deviceId),
        membershipId: fixture.membershipId,
        status: "ACTIVE",
        desktopLeaseExpiresAt: new Date(now + 120_000),
      },
    });
    await prisma.logicalRepository.create({
      data: {
        id: repositoryId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        logicalKey: `append-only-${repositoryId}`,
        displayName: "Append-only successor repository",
        normalizedRemoteIdentity: canonicalRemoteIdentity,
        defaultBranch: "main",
        status: "ACTIVE",
      },
    });
    await prisma.membershipRepositoryAssignment.create({
      data: {
        id: randomUUID(),
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        repositoryId,
      },
    });
    const location = await prisma.deviceRepositoryLocation.create({
      data: {
        id: locationId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        deviceId,
        repositoryId,
        canonicalRepoPathHash: locationDigest,
        observedAt: locationObservedAt,
      },
    });
    await recordDeviceRepositoryLocationRevision(prisma, location);
    await prisma.controlSession.create({
      data: {
        id: sessionId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        deviceId,
        membershipId: fixture.membershipId,
        repositoryId,
        activeGoalRef: null,
        currentGoalRepoBindingId: null,
        authorityRevision: 1,
        status: "ACTIVE",
        createdByUserId: fixture.userId,
      },
    });

    const proofIssuedAt = new Date(now - 500).toISOString();
    const unsignedGenesis: GenesisAdmissionRequest = {
      operationId: randomUUID(),
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      repositoryId,
      sessionId,
      deviceId,
      membershipId: fixture.membershipId,
      goalRef,
      goalContractPayload: contractPayload,
      goalContractSchemaVersion: 1,
      expectedAuthorityRevision: 1,
      canonicalRemoteIdentity,
      branch: "main",
      inheritedHead,
      inheritedStatusDigest,
      deviceRepositoryLocationId: locationId,
      deviceRepositoryLocationRevision: 1,
      deviceRepositoryPathDigest: locationDigest,
      deviceRepositoryObservedAt: locationObservedAt.toISOString(),
      proofRequestId: randomUUID(),
      proofNonce: `genesis-${randomUUID()}`,
      proofIssuedAt,
      deviceProofDigest: "",
      deviceKeySignature: "",
    };
    const genesisProofBytes = canonicalGenesisDeviceProofBytes(unsignedGenesis);
    const genesisRequest: GenesisAdmissionRequest = {
      ...unsignedGenesis,
      deviceProofDigest: sha256(Buffer.from(genesisProofBytes).toString("utf8")),
      deviceKeySignature: sign(null, Buffer.from(genesisProofBytes), keys.privateKey).toString("base64url"),
    };
    await admitGenesis(prisma, fixture.userId, genesisRequest);

    const goal = await prisma.goal.findUnique({ where: { planloopGoalRef: goalRef } });
    expect(goal).not.toBeNull();
    const goalVersion = await prisma.goalVersion.findUnique({ where: { goalId_version: { goalId: goal!.id, version: 1 } } });
    const predecessor = await prisma.goalRepoBinding.findFirst({ where: { goalId: goal!.id, authorityRevision: 2 }, orderBy: [{ boundAt: "asc" }, { id: "asc" }] });
    expect(goalVersion).not.toBeNull();
    expect(predecessor).not.toBeNull();

    await prisma.readonlyCapability.create({
      data: {
        id: randomUUID(),
        sessionId,
        workspaceId: fixture.workspaceId,
        deviceId,
        membershipId: fixture.membershipId,
        repositoryId,
        activeGoalRef: goalRef,
        authorityRevision: 2,
        tokenHash: sha256(`capability-${randomUUID()}`),
        scope: ["read"],
        expiresAt: new Date(Date.now() + 120_000),
      },
    });

    const predecessorBoundAt = new Date(predecessor!.boundAt).getTime();
    let observedNow = Date.now();
    while (observedNow <= predecessorBoundAt + 100) {
      await new Promise(resolve => setTimeout(resolve, 10));
      observedNow = Date.now();
    }
    const providerObservedAt = new Date(observedNow - 50);
    const providerReadback = {
      providerGoalId,
      providerThreadId,
      objective,
      observedState: "ACTIVE" as const,
      observedAt: providerObservedAt.toISOString(),
      providerEvidenceDigest: "",
    };
    providerReadback.providerEvidenceDigest = digestProviderGoalReadback(providerReadback);
    const unsignedAttestation = {
      attestationRequestVersion: 1 as const,
      workspaceId: fixture.workspaceId,
      sessionId,
      deviceId,
      requestId: randomUUID(),
      issuedAt: new Date(observedNow - 10).toISOString(),
      nonce: `provider-${randomUUID()}`,
      httpMethod: "POST" as const,
      requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
      providerReadback,
    } satisfies Omit<ProviderGoalBindingAttestationRequest, "deviceKeySignature">;
    const providerAttestationRequest: ProviderGoalBindingAttestationRequest = {
      ...unsignedAttestation,
      deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsignedAttestation)), keys.privateKey).toString("base64url"),
    };
    const adoptionInput = {
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      goalId: goal!.id,
      goalVersionId: goalVersion!.id,
      goalVersion: 1,
      goalRepoBindingId: predecessor!.id,
      providerGoalId,
      providerThreadId,
      sessionId,
      deviceId,
      membershipId: fixture.membershipId,
      repositoryId,
      expectedAuthorityRevision: 2,
      canonicalRemoteIdentity,
      branch: "main",
      inheritedHead,
      inheritedStatusDigest,
      goalContractDigest: goalVersion!.contractDigest,
      providerAttestationRequest,
    };

    try {
      const adopted = await adoptGenericProviderGoal(prisma, fixture.userId, adoptionInput);
      expect(adopted.classification).toBe("PROVIDER_GOAL_GENERIC_ADOPTED");
      expect(adopted.predecessorGoalRepoBindingId).toBe(predecessor!.id);
      const bindings = await prisma.goalRepoBinding.findMany({ where: { goalId: goal!.id }, orderBy: [{ boundAt: "asc" }, { id: "asc" }] });
      expect(bindings).toHaveLength(2);
      expect(bindings[0].id).toBe(predecessor!.id);
      expect(bindings[0]).toMatchObject({ legacyActiveGoalRef: goalRef, authorityRevision: 2 });
      const successor = bindings.find(binding => binding.id === adopted.goalRepoBindingId);
      expect(successor).toBeDefined();
      expect(successor!.id).not.toBe(predecessor!.id);
      expect(successor).toMatchObject({ legacyActiveGoalRef: providerGoalId, authorityRevision: 3 });

      const genesis = await prisma.genesisBootstrap.findFirst({ where: { goalId: goal!.id } });
      expect(genesis).toMatchObject({ goalRepoBindingId: predecessor!.id, authorityRevision: 2 });
      const session = await prisma.controlSession.findUnique({ where: { id: sessionId } });
      expect(session).toMatchObject({ currentGoalRepoBindingId: successor!.id, activeGoalRef: providerGoalId, authorityRevision: 3 });
      const attestation = await prisma.providerGoalBindingAttestation.findUnique({ where: { id: adopted.attestation.attestation.attestationId } });
      expect(attestation).toMatchObject({ goalRepoBindingId: successor!.id, authorityRevision: 3, providerGoalId, providerThreadId });
      const capability = await prisma.readonlyCapability.findFirst({ where: { sessionId } });
      expect(capability?.revokedAt).not.toBeNull();

      const countsBeforeReplay = await Promise.all([
        prisma.goalRepoBinding.count({ where: { goalId: goal!.id } }),
        prisma.providerThreadBinding.count({ where: { goalId: goal!.id } }),
        prisma.providerGoalBindingAttestation.count({ where: { goalId: goal!.id } }),
        prisma.providerGoalBindingAttestationNonce.count({ where: { sessionId } }),
        prisma.auditEvent.count({ where: { organizationId: fixture.organizationId, action: "PROVIDER_GOAL_GENERIC_ADOPTED" } }),
      ]);
      const replay = await adoptGenericProviderGoal(prisma, fixture.userId, adoptionInput);
      expect(replay.goalRepoBindingId).toBe(successor!.id);
      expect(replay.attestation.attestation.attestationId).toBe(adopted.attestation.attestation.attestationId);
      const countsAfterReplay = await Promise.all([
        prisma.goalRepoBinding.count({ where: { goalId: goal!.id } }),
        prisma.providerThreadBinding.count({ where: { goalId: goal!.id } }),
        prisma.providerGoalBindingAttestation.count({ where: { goalId: goal!.id } }),
        prisma.providerGoalBindingAttestationNonce.count({ where: { sessionId } }),
        prisma.auditEvent.count({ where: { organizationId: fixture.organizationId, action: "PROVIDER_GOAL_GENERIC_ADOPTED" } }),
      ]);
      expect(countsAfterReplay).toEqual(countsBeforeReplay);

      const indexRows = await prisma.$queryRawUnsafe<Array<{ indexname: string }>>(`SELECT indexname FROM pg_indexes WHERE tablename = 'GoalRepoBinding'`);
      expect(indexRows.map(row => row.indexname)).not.toContain("GoalRepoBinding_goalVersionId_key");
      expect(indexRows.map(row => row.indexname)).toContain("GoalRepoBinding_attestation_identity_key");
      const constraintRows = await prisma.$queryRawUnsafe<Array<{ conname: string; confupdtype: string; confdeltype: string }>>(`SELECT conname, confupdtype, confdeltype FROM pg_constraint WHERE conname IN ('GenesisBootstrap_binding_snapshot_fkey', 'ProviderGoalBindingAttestation_binding_snapshot_fkey') ORDER BY conname`);
      expect(constraintRows).toEqual([
        { conname: "GenesisBootstrap_binding_snapshot_fkey", confupdtype: "r", confdeltype: "r" },
        { conname: "ProviderGoalBindingAttestation_binding_snapshot_fkey", confupdtype: "r", confdeltype: "r" },
      ]);
    } finally {
      // Genesis audit/bootstrap rows are deliberately immutable to ordinary
      // DELETE. The harness provisions a fresh disposable database for this
      // integration file and drops that database after the run; attempting a
      // broad table truncate here would risk unrelated fixtures.
      await prisma.$disconnect();
      prisma = null;
    }
  });
});
