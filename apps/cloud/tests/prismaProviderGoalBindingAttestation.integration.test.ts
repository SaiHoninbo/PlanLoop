import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { PROVIDER_GOAL_BINDING_ATTESTATION_PATH, canonicalProviderGoalBindingAttestationRequestBytes, digestProviderGoalReadback, type ProviderGoalBindingAttestationRequest } from "@planloop/shared-contracts";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { attestProviderGoalBinding } from "../src/providerGoalBindingAttestationService.js";
import { recordDeviceRepositoryLocationRevision } from "../src/deviceRepositoryLocationRevisionPersistence.js";
import { introspectReadonlyCapability, issueReadonlyCapability } from "../src/controlPlaneService.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

async function setup(bindingTime?: number) {
  const client = prisma!;
  const fixture = await createPrismaFixture(client);
  const repositoryId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  const objective = "Durably attest the current provider Goal binding";
  const providerGoalId = randomUUID();
  const deviceKeys = generateKeyPairSync("ed25519");

  await client.device.create({ data: {
    id: deviceId,
    organizationId: fixture.organizationId,
    workspaceId: fixture.workspaceId,
    publicKeyPem: deviceKeys.publicKey.export({ type: "spki", format: "pem" }).toString(),
    publicKeyHash: sha256(deviceId),
    membershipId: fixture.membershipId,
    status: "ACTIVE",
    desktopLeaseExpiresAt: new Date(Date.now() + 120_000),
  } });
  await client.logicalRepository.create({ data: {
    id: repositoryId,
    organizationId: fixture.organizationId,
    workspaceId: fixture.workspaceId,
    logicalKey: `attestation-${repositoryId}`,
    displayName: "Attestation Repository",
    normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop",
    defaultBranch: "main",
    status: "ACTIVE",
  } });
  await client.repositoryAlias.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, repositoryId, alias: "planloop", normalizedAlias: "planloop", kind: "CANONICAL" } });
  await client.membershipRepositoryAssignment.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
  const location = await client.deviceRepositoryLocation.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, deviceId, repositoryId, canonicalRepoPathHash: sha256(`/tmp/${repositoryId}`), observedAt: new Date() } });
  await recordDeviceRepositoryLocationRevision(client, location);
  await client.controlSession.create({ data: { id: sessionId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, authorityRevision: 1, status: "ACTIVE" } });
  await client.goal.create({ data: { id: goalId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, codexGoalId: providerGoalId, status: "ACTIVE", createdByUserId: fixture.userId } });
  const version = await createGoalVersion(client, { goalId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, version: 1, contractSchemaVersion: 1, contractPayload: { objective, acceptanceCriteria: [{ criterionId: "attestation", description: "provider Goal binding is attested", required: true, verification: { verifierId: "provider-attestation", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} } });
  await transitionGoalVersion(client, { goalVersionId: version.id, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, toStatus: "ACTIVE", changeReason: "activate attestation objective", diffDigest: sha256("activate"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
  // Give the expiry test a historical binding while PostgreSQL keeps its
  // real clock and enforces its ordinary timestamp constraints.
  const bindingClient = bindingTime === undefined ? client : client.$extends({
    query: {
      goalRepoBinding: {
        create({ args, query }) {
          return query({ ...args, data: { ...args.data, boundAt: new Date(bindingTime) } });
        },
      },
    },
  }) as unknown as PrismaClient;
  const binding = await bindGoalRepository(bindingClient, fixture.userId, { workspaceId: fixture.workspaceId, sessionId, goalId, goalVersionId: version.id, expectedAuthorityRevision: 1, repositoryId, canonicalRemoteIdentity: "https://github.com/saihoninbo/planloop", branch: "main", inheritedHead: sha256("head"), inheritedStatusDigest: sha256("status") });
  return { fixture, repositoryId, deviceId, sessionId, goalId, objective, providerGoalId, providerThreadId: `thread-${randomUUID()}`, binding, deviceKeys };
}

function request(state: Awaited<ReturnType<typeof setup>>, now: number, providerReadbackOverride?: null) {
  const providerReadback = {
    providerGoalId: state.providerGoalId,
    providerThreadId: state.providerThreadId,
    objective: state.objective,
    observedState: "ACTIVE" as const,
    observedAt: new Date(now).toISOString(),
  };
  const unsigned = {
    attestationRequestVersion: 1 as const,
    workspaceId: state.fixture.workspaceId,
    sessionId: state.sessionId,
    deviceId: state.deviceId,
    requestId: randomUUID(),
    issuedAt: new Date(now).toISOString(),
    nonce: randomUUID(),
    httpMethod: "POST" as const,
    requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
    providerReadback: providerReadbackOverride === null ? null : { ...providerReadback, providerEvidenceDigest: digestProviderGoalReadback(providerReadback) },
  };
  return signRequest(state, unsigned);
}

function signRequest(state: Awaited<ReturnType<typeof setup>>, unsigned: Omit<ProviderGoalBindingAttestationRequest, "deviceKeySignature">) {
  return { ...unsigned, deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned)), state.deviceKeys.privateKey).toString("base64url") };
}

describe.skipIf(!databaseUrl)("Prisma provider Goal binding attestation durability", () => {
  beforeEach(async () => { prisma = await freshPrismaTestDatabase(databaseUrl!); }, 25_000);
  afterEach(async () => { await prisma?.$disconnect(); prisma = null; });

  it("persists one immutable row, replays idempotently, and degrades without refreshing", async () => {
    const state = await setup();
    const now = Date.now();
    const firstRequest = request(state, now);
    const first = await attestProviderGoalBinding(prisma!, state.fixture.userId, firstRequest, now);
    await expect(attestProviderGoalBinding(prisma!, state.fixture.userId, firstRequest, now + 500)).rejects.toMatchObject({ code: "PROVIDER_EVIDENCE_REPLAY_CONFLICT" });
    const newProof = request(state, now);
    const replay = await attestProviderGoalBinding(prisma!, state.fixture.userId, newProof, now + 500);
    await expect(attestProviderGoalBinding(prisma!, state.fixture.userId, newProof, now + 750)).rejects.toMatchObject({ code: "PROVIDER_EVIDENCE_REPLAY_CONFLICT" });
    const terminalProof = request(state, now + 1_000);
    const { deviceKeySignature: _terminalSignature, ...terminalUnsigned } = terminalProof;
    const forgedTerminal = signRequest(state, {
      ...terminalUnsigned,
      providerReadback: {
        ...firstRequest.providerReadback!,
        observedState: "COMPLETE",
      },
    });
    await expect(attestProviderGoalBinding(prisma!, state.fixture.userId, forgedTerminal, now + 1_000)).rejects.toMatchObject({ code: "PROVIDER_OBSERVATION_INVALID" });
    const degraded = await attestProviderGoalBinding(prisma!, state.fixture.userId, request(state, now + 60_000, null), now + 60_000);
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(degraded.readback.classification).toBe("PROVIDER_READBACK_DEGRADED");
    expect(replay.readback.attestation.attestationId).toBe(first.readback.attestation.attestationId);
    expect(degraded.readback.attestation.expiresAt).toBe(first.readback.attestation.expiresAt);
    const controlPlane = new PrismaControlPlaneStore(prisma!);
    const capability = await issueReadonlyCapability(state.sessionId, { ttlSeconds: 60 }, controlPlane, now + 1_000);
    await expect(introspectReadonlyCapability(capability.token, controlPlane, now + 1_001)).resolves.toMatchObject({
      sessionId: state.sessionId,
      repositoryId: state.repositoryId,
      activeGoalRef: state.providerGoalId,
      authorityRevision: state.binding.authorityRevision,
      canonicalAlias: "planloop",
    });
    await expect(prisma!.providerGoalBindingAttestation.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
    await expect(prisma!.providerGoalBindingAttestationNonce.count({ where: { deviceId: state.deviceId } })).resolves.toBe(2);
    await expect(prisma!.auditEvent.count({ where: { organizationId: state.fixture.organizationId, action: "PROVIDER_GOAL_BINDING_ATTESTED" } })).resolves.toBe(1);
  });

  it("serializes concurrent identical evidence into one logical attestation", async () => {
    const state = await setup();
    const now = Date.now();
    const evidenceA = request(state, now);
    const evidenceB = request(state, now);
    const responses = await Promise.all([
      attestProviderGoalBinding(prisma!, state.fixture.userId, evidenceA, now),
      attestProviderGoalBinding(prisma!, state.fixture.userId, evidenceB, now),
    ]);
    expect(responses.filter(response => response.created)).toHaveLength(1);
    await expect(prisma!.providerGoalBindingAttestation.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
  });

  it("enforces database append-only integrity and exact fixed expiry", async () => {
    const state = await setup();
    const now = Date.now();
    const created = await attestProviderGoalBinding(prisma!, state.fixture.userId, request(state, now), now);
    const id = created.readback.attestation.attestationId;
    await expect(prisma!.$executeRaw`UPDATE "ProviderGoalBindingAttestation" SET "objective" = 'changed' WHERE "id" = ${id}::uuid`).rejects.toThrow(/immutable/i);
    await expect(prisma!.$executeRaw`DELETE FROM "ProviderGoalBindingAttestation" WHERE "id" = ${id}::uuid`).rejects.toThrow(/immutable/i);
    const row = await prisma!.providerGoalBindingAttestation.findUniqueOrThrow({ where: { id } });
    expect(row.expiresAt.getTime() - row.observedAt.getTime()).toBe(10 * 60_000);
    const nonce = await prisma!.providerGoalBindingAttestationNonce.findFirstOrThrow({ where: { attestationId: id } });
    await expect(prisma!.$executeRaw`UPDATE "ProviderGoalBindingAttestationNonce" SET "nonce" = 'changed-nonce' WHERE "id" = ${nonce.id}::uuid`).rejects.toThrow(/immutable/i);
    await expect(prisma!.$executeRaw`DELETE FROM "ProviderGoalBindingAttestationNonce" WHERE "id" = ${nonce.id}::uuid`).rejects.toThrow(/immutable/i);
  });

  it("rejects invalid proof and membership authority without any attestation, nonce, thread, or audit", async () => {
    for (const rejection of ["proof", "membership"] as const) {
      const state = await setup();
      const now = Date.now();
      const evidence = request(state, now);
      if (rejection === "proof") {
        evidence.deviceKeySignature = `${evidence.deviceKeySignature.slice(0, -1)}${evidence.deviceKeySignature.endsWith("A") ? "B" : "A"}`;
        await expect(attestProviderGoalBinding(prisma!, state.fixture.userId, evidence, now)).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
      } else {
        await expect(attestProviderGoalBinding(prisma!, randomUUID(), evidence, now)).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
      }
      await expect(prisma!.providerGoalBindingAttestation.count({ where: { goalId: state.goalId } })).resolves.toBe(0);
      await expect(prisma!.providerGoalBindingAttestationNonce.count({ where: { deviceId: state.deviceId } })).resolves.toBe(0);
      await expect(prisma!.providerThreadBinding.count({ where: { goalId: state.goalId } })).resolves.toBe(0);
      await expect(prisma!.auditEvent.count({ where: { organizationId: state.fixture.organizationId, action: "PROVIDER_GOAL_BINDING_ATTESTED" } })).resolves.toBe(0);
    }
  });

  it("detects repository-location drift on degraded reuse without refreshing authority", async () => {
    const state = await setup();
    const now = Date.now();
    await attestProviderGoalBinding(prisma!, state.fixture.userId, request(state, now), now);
    const changedLocation = await prisma!.deviceRepositoryLocation.update({
      where: { deviceId_repositoryId: { deviceId: state.deviceId, repositoryId: state.repositoryId } },
      data: { locationRevision: { increment: 1 }, canonicalRepoPathHash: sha256("changed-path"), observedAt: new Date(now + 1_000) },
    });
    await recordDeviceRepositoryLocationRevision(prisma!, changedLocation);
    await expect(attestProviderGoalBinding(prisma!, state.fixture.userId, request(state, now + 1_000, null), now + 1_000)).rejects.toMatchObject({ code: "ATTESTATION_STALE" });
    await expect(prisma!.providerGoalBindingAttestation.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
    await expect(prisma!.providerGoalBindingAttestationNonce.count({ where: { deviceId: state.deviceId } })).resolves.toBe(1);
    await expect(prisma!.auditEvent.count({ where: { organizationId: state.fixture.organizationId, action: "PROVIDER_GOAL_BINDING_ATTESTED" } })).resolves.toBe(1);
  });

  it("requires fresh ACTIVE evidence after expiry and restores readonly issuance for the same binding", async () => {
    const now = Date.now() - 11 * 60_000;
    const state = await setup(now);
    const firstRequest = request(state, now);
    const first = await attestProviderGoalBinding(prisma!, state.fixture.userId, firstRequest, now);
    const replayAt = Date.now();
    await prisma!.device.update({ where: { id: state.deviceId }, data: { desktopLeaseExpiresAt: new Date(replayAt + 60_000) } });
    const freshProof = request(state, replayAt);
    const { deviceKeySignature: _signature, providerReadback: _newReadback, ...proofFields } = freshProof;
    const expiredReplay = signRequest(state, { ...proofFields, providerReadback: firstRequest.providerReadback });
    await expect(attestProviderGoalBinding(prisma!, state.fixture.userId, expiredReplay, replayAt)).rejects.toMatchObject({ code: "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED" });
    await expect(prisma!.providerGoalBindingAttestation.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
    await expect(prisma!.providerGoalBindingAttestationNonce.count({ where: { deviceId: state.deviceId } })).resolves.toBe(1);

    const store = new PrismaControlPlaneStore(prisma!);
    await expect(issueReadonlyCapability(state.sessionId, { ttlSeconds: 60 }, store, replayAt))
      .rejects.toMatchObject({ code: "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED" });

    const renewed = await attestProviderGoalBinding(prisma!, state.fixture.userId, freshProof, replayAt);
    expect(renewed.readback.classification).toBe("VALID");
    expect(renewed.readback.attestation).toMatchObject({
      goalId: state.goalId,
      goalRepoBindingId: first.readback.attestation.goalRepoBindingId,
      providerThreadBindingId: first.readback.attestation.providerThreadBindingId,
      authorityRevision: first.readback.attestation.authorityRevision,
    });
    const grant = await issueReadonlyCapability(state.sessionId, { ttlSeconds: 60 }, store, replayAt);
    await expect(introspectReadonlyCapability(grant.token, store, replayAt)).resolves.toMatchObject({
      sessionId: state.sessionId, repositoryId: state.repositoryId,
    });
    await expect(prisma!.providerThreadBinding.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
  });
});
