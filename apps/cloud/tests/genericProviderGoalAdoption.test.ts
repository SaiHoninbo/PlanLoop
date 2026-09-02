import { createHash, generateKeyPairSync, randomUUID, sign as signMessage } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION,
  canonicalProviderGoalBindingAttestationRequestBytes,
  digestProviderGoalReadback,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { adoptGenericProviderGoal } from "../src/lifecycleResolverService.js";
import { admitGenesis, canonicalGenesisDeviceProofBytes, type GenesisAdmissionRequest } from "../src/genesisService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  sessionId: "33333333-3333-4333-8333-333333333333",
  deviceId: "44444444-4444-4444-8444-444444444444",
  membershipId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
};

function app(withPersistence = false) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    ...(withPersistence ? { goalBindingPrisma: {} as any } : {}),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", membershipId: ids.membershipId, userId: "77777777-7777-4777-8777-777777777777" }),
  });
}

const validBody = {
  organizationId: ids.organizationId,
  workspaceId: ids.workspaceId,
  goalId: "11111111-1111-4111-8111-111111111111",
  goalVersionId: "22222222-2222-4222-8222-222222222222",
  goalVersion: 1,
  goalRepoBindingId: "33333333-3333-4333-8333-333333333333",
  providerGoalId: "codex-goal-p0-security",
  providerThreadId: "codex-thread-p0-security",
  sessionId: ids.sessionId,
  deviceId: ids.deviceId,
  membershipId: ids.membershipId,
  repositoryId: ids.repositoryId,
  expectedAuthorityRevision: 1,
  canonicalRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git",
  branch: "main",
  inheritedHead: "74e0abb8873ef55ce1eddb22ac2fa252191d0bcd",
  inheritedStatusDigest: "e3b0c44298fc1c149baf4c8996fb92427ae41e4649b934ca495991b7852b855",
  goalContractDigest: "a".repeat(64),
  providerAttestationRequest: {
    attestationRequestVersion: 1,
    workspaceId: ids.workspaceId,
    sessionId: ids.sessionId,
    deviceId: ids.deviceId,
    requestId: "88888888-8888-4888-8888-888888888888",
    issuedAt: "2026-09-02T00:00:00.000Z",
    nonce: "provider-proof-p0",
    httpMethod: "POST",
    requestPath: "/v1/provider-goal-binding-attestations",
    providerReadback: null,
    deviceKeySignature: "A".repeat(86),
  },
};

describe("Generic provider Goal adoption HTTP boundary", () => {
  it("rejects unknown fields before authentication or persistence", async () => {
    const server = app(true);
    const response = await server.inject({
      method: "POST",
      url: "/v1/provider-goals/adoption",
      payload: { ...validBody, continuationCandidateDigest: "a".repeat(64) },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("fails closed when generic adoption persistence is unavailable", async () => {
    const server = app();
    const response = await server.inject({
      method: "POST",
      url: "/v1/provider-goals/adoption",
      payload: validBody,
      headers: { authorization: "Bearer missing" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });
});

const chainIds = {
  organizationId: "81111111-1111-4111-8111-111111111111",
  workspaceId: "82222222-2222-4222-8222-222222222222",
  sessionId: "83333333-3333-4333-8333-333333333333",
  deviceId: "84444444-4444-4444-8444-444444444444",
  membershipId: "85555555-5555-4555-8555-555555555555",
  repositoryId: "86666666-6666-4666-8666-666666666666",
  locationId: "87777777-7777-4777-8777-777777777777",
  actorUserId: "88888888-8888-4888-8888-888888888888",
};

const chainSha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

function chainedGenesisFixture() {
  const now = Date.now();
  const observedAt = new Date(now - 1_500).toISOString();
  const proofIssuedAt = new Date(now - 1_000).toISOString();
  const inheritedHead = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const inheritedStatusDigest = chainSha256("genesis-status");
  const deviceRepositoryPathDigest = chainSha256("genesis-path");
  const goalRef = "planloop-goal-p0-security-chain";
  const objective = "PLANLOOP_P0_SECURITY_BOOTSTRAP_V1";
  const goalContractPayload = {
    objective,
    acceptanceCriteria: [{
      criterionId: "criterion-bootstrap-chain",
      description: "bootstrap chain is bound",
      required: true,
      verification: {
        verifierId: "chain-verifier",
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
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const unsignedGenesis: GenesisAdmissionRequest = {
    operationId: randomUUID(),
    organizationId: chainIds.organizationId,
    workspaceId: chainIds.workspaceId,
    repositoryId: chainIds.repositoryId,
    sessionId: chainIds.sessionId,
    deviceId: chainIds.deviceId,
    membershipId: chainIds.membershipId,
    goalRef,
    goalContractPayload,
    goalContractSchemaVersion: 1,
    expectedAuthorityRevision: 1,
    canonicalRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git",
    branch: "main",
    inheritedHead,
    inheritedStatusDigest,
    deviceRepositoryLocationId: chainIds.locationId,
    deviceRepositoryLocationRevision: 1,
    deviceRepositoryPathDigest,
    deviceRepositoryObservedAt: observedAt,
    proofRequestId: randomUUID(),
    proofNonce: "genesis-chain-proof",
    proofIssuedAt,
    deviceProofDigest: "",
    deviceKeySignature: "",
  };
  const proofBytes = canonicalGenesisDeviceProofBytes(unsignedGenesis);
  const genesisInput: GenesisAdmissionRequest = {
    ...unsignedGenesis,
    deviceProofDigest: chainSha256(Buffer.from(proofBytes).toString("utf8")),
    deviceKeySignature: signMessage(null, Buffer.from(proofBytes), privateKey).toString("base64url"),
  };

  const providerGoalId = "codex-goal-p0-security-chain";
  const providerThreadId = "codex-thread-p0-security-chain";
  const providerReadback = {
    providerGoalId,
    providerThreadId,
    objective,
    observedState: "ACTIVE" as const,
    observedAt,
    providerEvidenceDigest: digestProviderGoalReadback({
      providerGoalId,
      providerThreadId,
      objective,
      observedState: "ACTIVE",
      observedAt,
    }),
  };
  const unsignedAttestation = {
    attestationRequestVersion: PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION,
    workspaceId: chainIds.workspaceId,
    sessionId: chainIds.sessionId,
    deviceId: chainIds.deviceId,
    requestId: randomUUID(),
    issuedAt: proofIssuedAt,
    nonce: "provider-chain-proof",
    httpMethod: "POST" as const,
    requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
    providerReadback,
  };
  const providerAttestationRequest = {
    ...unsignedAttestation,
    deviceKeySignature: signMessage(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsignedAttestation)), privateKey).toString("base64url"),
  };

  const state: any = {
    organization: { id: chainIds.organizationId, active: true },
    workspace: { id: chainIds.workspaceId, organizationId: chainIds.organizationId, active: true },
    membership: { id: chainIds.membershipId, userId: chainIds.actorUserId, workspaceId: chainIds.workspaceId, status: "ACTIVE", role: "workspace_admin" },
    session: { id: chainIds.sessionId, organizationId: chainIds.organizationId, workspaceId: chainIds.workspaceId, deviceId: chainIds.deviceId, membershipId: chainIds.membershipId, repositoryId: chainIds.repositoryId, activeGoalRef: null, currentGoalRepoBindingId: null, currentGoalRepoBindingOrganizationId: null, currentGoalRepoBindingWorkspaceId: null, authorityRevision: 1, status: "ACTIVE" },
    device: { id: chainIds.deviceId, organizationId: chainIds.organizationId, workspaceId: chainIds.workspaceId, membershipId: chainIds.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(now + 60_000), publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString() },
    repository: { id: chainIds.repositoryId, organizationId: chainIds.organizationId, workspaceId: chainIds.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: genesisInput.canonicalRemoteIdentity, defaultBranch: genesisInput.branch },
    assignment: { membershipId: chainIds.membershipId, repositoryId: chainIds.repositoryId, workspaceId: chainIds.workspaceId },
    location: { id: chainIds.locationId, organizationId: chainIds.organizationId, workspaceId: chainIds.workspaceId, membershipId: chainIds.membershipId, deviceId: chainIds.deviceId, repositoryId: chainIds.repositoryId, locationRevision: 1, canonicalRepoPathHash: deviceRepositoryPathDigest, observedAt: new Date(observedAt) },
    goal: null,
    goalVersion: null,
    binding: null,
    bindings: [],
    readonlyCapabilities: [{ id: "cap-chain", sessionId: chainIds.sessionId, revokedAt: null }],
    threads: [],
    attestations: [],
    nonces: [],
    audits: [],
    genesisGuards: [],
    genesisBootstraps: [],
    genesisAudits: [],
  };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => state.organization },
    workspace: { findUnique: async () => state.workspace },
    membership: {
      findUnique: async () => state.membership,
      findFirst: async () => state.membership,
    },
    controlSession: {
      findUnique: async () => state.session,
      update: async ({ data }: any) => { Object.assign(state.session, data); return state.session; },
    },
    device: { findUnique: async () => state.device },
    logicalRepository: { findUnique: async () => state.repository },
    membershipRepositoryAssignment: { findUnique: async () => state.assignment },
    deviceRepositoryLocation: { findUnique: async () => state.location },
    goal: {
      findUnique: async ({ where }: any) => {
        if (where.planloopGoalRef !== undefined) return state.goal?.planloopGoalRef === where.planloopGoalRef ? state.goal : null;
        if (where.codexGoalId !== undefined) return state.goal?.codexGoalId === where.codexGoalId ? state.goal : null;
        return state.goal?.id === where.id ? state.goal : null;
      },
      create: async ({ data }: any) => { state.goal = data; return state.goal; },
      update: async ({ data }: any) => { Object.assign(state.goal, data); return state.goal; },
    },
    goalVersion: {
      findUnique: async () => state.goalVersion,
      create: async ({ data }: any) => { state.goalVersion = data; return state.goalVersion; },
    },
    goalRepoBinding: {
      findUnique: async ({ where }: any) => state.bindings.find((row: any) => row.id === where.id) ?? null,
      findFirst: async () => state.binding,
      // Prisma supplies the binding timestamp at creation. Keep the fixture's
      // signed observation after that timestamp so the real attestation
      // freshness invariant is exercised rather than bypassed by a missing
      // boundAt value.
      create: async ({ data }: any) => {
        const row = { ...data, boundAt: data.boundAt ?? new Date(now - 2_000) };
        state.bindings.push(row);
        state.binding = row;
        return row;
      },
      update: async ({ data }: any) => { Object.assign(state.binding, data); return state.binding; },
    },
    readonlyCapability: {
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const capability of state.readonlyCapabilities) {
          if (capability.sessionId === where.sessionId && capability.revokedAt === null && data.revokedAt) {
            capability.revokedAt = data.revokedAt;
            count += 1;
          }
        }
        return { count };
      },
    },
    providerThreadBinding: {
      findUnique: async ({ where }: any) => state.threads.find((thread: any) => thread.id === where.id) ?? null,
      findFirst: async ({ where }: any) => state.threads.find((thread: any) => (where?.OR ?? []).some((candidate: any) => (candidate.providerGoalId && thread.providerGoalId === candidate.providerGoalId) || (candidate.providerThreadId && thread.providerThreadId === candidate.providerThreadId))) ?? null,
      findMany: async () => [...state.threads],
      create: async ({ data }: any) => { state.threads.push(data); return data; },
    },
    providerGoalBindingAttestation: {
      findFirst: async () => state.attestations.at(-1) ?? null,
      findUnique: async ({ where }: any) => state.attestations.find((row: any) => row.goalRepoBindingId === where.goalRepoBindingId_providerEvidenceDigest?.goalRepoBindingId && row.providerEvidenceDigest === where.goalRepoBindingId_providerEvidenceDigest?.providerEvidenceDigest) ?? null,
      create: async ({ data }: any) => { const row = { ...data, createdAt: data.createdAt ?? new Date() }; state.attestations.push(row); return row; },
    },
    providerGoalBindingAttestationNonce: {
      findFirst: async ({ where }: any) => state.nonces.find((row: any) => row.deviceId === where.deviceId && (where.OR ?? []).some((candidate: any) => row.nonce === candidate.nonce || row.requestId === candidate.requestId)) ?? null,
      create: async ({ data }: any) => { state.nonces.push(data); return data; },
    },
    auditEvent: {
      findFirst: async ({ where }: any = {}) => state.audits.find((audit: any) => !where.action || audit.action === where.action) ?? null,
      create: async ({ data }: any) => { state.audits.push(data); return data; },
    },
    genesisGuard: {
      findFirst: async () => state.genesisGuards[0] ?? null,
      findUnique: async ({ where }: any) => state.genesisGuards.find((row: any) => (where.operationId && row.operationId === where.operationId) || (where.id && row.id === where.id)) ?? null,
      create: async ({ data }: any) => { state.genesisGuards.push(data); return data; },
    },
    genesisBootstrap: {
      findFirst: async () => state.genesisBootstraps[0] ?? null,
      findUnique: async ({ where }: any) => state.genesisBootstraps.find((row: any) => row.guardId === where.guardId || row.id === where.id) ?? null,
      create: async ({ data }: any) => { const row = { ...data, createdAt: data.createdAt ?? new Date() }; state.genesisBootstraps.push(row); return row; },
    },
    genesisAuditEvent: {
      findUnique: async ({ where }: any) => state.genesisAudits.find((row: any) => row.genesisId === where.genesisId) ?? null,
      create: async ({ data }: any) => { state.genesisAudits.push(data); return data; },
    },
  };
  const prisma: any = {
    $transaction: async (callback: any) => callback(tx),
  };

  const adoptionInput = {
    organizationId: chainIds.organizationId,
    workspaceId: chainIds.workspaceId,
    goalId: "",
    goalVersionId: "",
    goalVersion: 1,
    goalRepoBindingId: "",
    providerGoalId,
    providerThreadId,
    sessionId: chainIds.sessionId,
    deviceId: chainIds.deviceId,
    membershipId: chainIds.membershipId,
    repositoryId: chainIds.repositoryId,
    expectedAuthorityRevision: 2,
    canonicalRemoteIdentity: genesisInput.canonicalRemoteIdentity,
    branch: genesisInput.branch,
    inheritedHead,
    inheritedStatusDigest,
    goalContractDigest: "",
    providerAttestationRequest,
  };
  return { prisma, state, genesisInput, adoptionInput, actorUserId: chainIds.actorUserId };
}

describe("Genesis to generic provider Goal adoption chain", () => {
  it("preserves the Genesis placeholder chain and atomically hands it to the provider Goal", async () => {
    const { prisma, state, genesisInput, adoptionInput, actorUserId } = chainedGenesisFixture();
    const genesis = await admitGenesis(prisma, actorUserId, genesisInput);

    expect(genesis.created).toBe(true);
    expect(state.goal).toMatchObject({ codexGoalId: null, planloopGoalRef: genesisInput.goalRef, status: "ACTIVE" });
    expect(state.goalVersion).toMatchObject({ goalId: state.goal.id, version: 1, status: "ACTIVE", contractPayload: genesisInput.goalContractPayload });
    expect(state.binding).toMatchObject({ id: expect.any(String), goalId: state.goal.id, goalVersionId: state.goalVersion.id, authorityRevision: 2, legacyActiveGoalRef: genesisInput.goalRef });
    expect(state.session).toMatchObject({ activeGoalRef: genesisInput.goalRef, currentGoalRepoBindingId: state.binding.id, authorityRevision: 2 });
    const originalGoalId = state.goal.id;
    const originalBindingId = state.binding.id;
    const originalBindingSnapshot = { ...state.binding };

    const adoptionRequest = {
      ...adoptionInput,
      goalId: state.goal.id,
      goalVersionId: state.goalVersion.id,
      goalVersion: state.goalVersion.version,
      goalRepoBindingId: state.binding.id,
      goalContractDigest: state.goalVersion.contractDigest,
    };
    const adopted = await adoptGenericProviderGoal(prisma, actorUserId, adoptionRequest);

    expect(adopted.classification).toBe("PROVIDER_GOAL_GENERIC_ADOPTED");
    expect(adopted.attestation.attestation.objective).toBe((genesisInput.goalContractPayload as { objective: string }).objective);
    expect(state.goal.id).toBe(originalGoalId);
    expect(state.bindings).toHaveLength(2);
    expect(state.bindings[0]).toEqual(originalBindingSnapshot);
    expect(state.binding.id).not.toBe(originalBindingId);
    expect(state.goal.codexGoalId).toBe(adoptionInput.providerGoalId);
    expect(state.goal.planloopGoalRef).toBeNull();
    expect(state.binding.authorityRevision).toBe(3);
    expect(state.binding.legacyActiveGoalRef).toBe(adoptionInput.providerGoalId);
    expect(state.session.activeGoalRef).toBe(adoptionInput.providerGoalId);
    expect(state.session.currentGoalRepoBindingId).toBe(state.binding.id);
    expect(state.session.authorityRevision).toBe(3);
    expect(state.binding.inheritedHead).toBe(adoptionInput.inheritedHead);
    expect(state.binding.inheritedStatusDigest).toBe(adoptionInput.inheritedStatusDigest);
    expect(state.threads).toHaveLength(1);
    expect(state.attestations).toHaveLength(1);
    expect(state.attestations[0].goalRepoBindingId).toBe(state.binding.id);
    expect(state.attestations[0].providerGoalId).toBe(adoptionInput.providerGoalId);
    expect(state.readonlyCapabilities[0].revokedAt).toEqual(expect.any(Date));

    const replay = await adoptGenericProviderGoal(prisma, actorUserId, adoptionRequest);
    expect(replay.goalId).toBe(originalGoalId);
    expect(state.threads).toHaveLength(1);
    expect(state.attestations).toHaveLength(1);
  });
});
