import { createHash, generateKeyPairSync, sign as signMessage, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION,
  canonicalProviderGoalBindingAttestationRequestBytes,
  digestProviderGoalReadback,
  type ProviderGoalBindingAttestationRequest,
} from "@planloop/shared-contracts";
import { adoptGenericProviderGoal, adoptProviderGoal, FROZEN_SUBJECT_HASH_CANDIDATE_DIGEST, LIFECYCLE_RESOLVER_OBJECTIVE } from "../src/lifecycleResolverService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
  goalVersionId: "44444444-4444-4444-8444-444444444444",
  bindingId: "55555555-5555-4555-8555-555555555555",
  sessionId: "66666666-6666-4666-8666-666666666666",
  deviceId: "77777777-7777-4777-8777-777777777777",
  membershipId: "88888888-8888-4888-8888-888888888888",
  repositoryId: "99999999-9999-4999-8999-999999999999",
  locationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  actorUserId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};

const candidateDigest = FROZEN_SUBJECT_HASH_CANDIDATE_DIGEST;
const providerGoalId = "codex-goal-fresh-20260821";
const providerThreadId = "codex-thread-fresh-20260821";

function fixture() {
  const now = Date.now();
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const observedAt = new Date(now - 1_500).toISOString();
  const issuedAt = new Date(now - 1_000).toISOString();
  const providerReadback = {
    providerGoalId,
    providerThreadId,
    objective: LIFECYCLE_RESOLVER_OBJECTIVE,
    observedState: "ACTIVE" as const,
    observedAt,
    providerEvidenceDigest: "",
  };
  providerReadback.providerEvidenceDigest = digestProviderGoalReadback({ ...providerReadback, providerEvidenceDigest: undefined } as any);
  const unsigned = {
    attestationRequestVersion: PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION,
    workspaceId: ids.workspaceId,
    sessionId: ids.sessionId,
    deviceId: ids.deviceId,
    requestId: randomUUID(),
    issuedAt,
    nonce: "resolver-proof-20260821",
    httpMethod: "POST" as const,
    requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
    providerReadback,
  };
  const providerAttestationRequest: ProviderGoalBindingAttestationRequest = {
    ...unsigned,
    deviceKeySignature: signMessage(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsigned)), privateKey).toString("base64url"),
  };

  const organization = { id: ids.organizationId, active: true };
  const workspace = { id: ids.workspaceId, organizationId: ids.organizationId, active: true };
  const membership = { id: ids.membershipId, userId: ids.actorUserId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_admin" };
  const device = { id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(now + 60_000), publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
  const repository = { id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop", defaultBranch: "main" };
  const location = { id: ids.locationId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, deviceId: ids.deviceId, repositoryId: ids.repositoryId, locationRevision: 1, canonicalRepoPathHash: createHash("sha256").update("repo-path").digest("hex"), observedAt: new Date(now - 2_000) };
  const session: any = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId, membershipId: ids.membershipId, repositoryId: ids.repositoryId, activeGoalRef: "planloop-goal-legacy-ref", currentGoalRepoBindingId: ids.bindingId, currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId, authorityRevision: 1, status: "ACTIVE" };
  const goal: any = { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: null, planloopGoalRef: "planloop-goal-legacy-ref", status: "ACTIVE", runtimeDisposition: null };
  const goalVersion: any = { id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "ACTIVE", contractDigest: createHash("sha256").update("contract").digest("hex"), contractPayload: { objective: LIFECYCLE_RESOLVER_OBJECTIVE } };
  const binding: any = { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: goal.planloopGoalRef, repositoryId: ids.repositoryId, canonicalRemoteIdentity: repository.normalizedRemoteIdentity, branch: repository.defaultBranch, inheritedHead: "37cb6629aa145e2c6db2024852279d87a572c102", inheritedStatusDigest: createHash("sha256").update("status").digest("hex"), authorityRevision: 1, boundAt: new Date(now - 2_000), boundByUserId: ids.actorUserId };
  const genesisGuard: any = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryId: ids.repositoryId, operationId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", requestDigest: createHash("sha256").update("genesis-request").digest("hex") };
  const genesisBootstrap: any = { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", guardId: genesisGuard.id, operationId: genesisGuard.operationId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryId: ids.repositoryId, sessionId: ids.sessionId, sessionActiveGoalRef: goal.planloopGoalRef, deviceId: ids.deviceId, membershipId: ids.membershipId, actorUserId: ids.actorUserId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, goalContractDigest: goalVersion.contractDigest, goalRepoBindingId: ids.bindingId, authorityRevision: 1, canonicalRemoteIdentity: repository.normalizedRemoteIdentity, branch: repository.defaultBranch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, providerGoalId: null, providerThreadId: null, providerThreadBindingId: null, providerAttestationId: null, providerEvidenceDigest: null, status: "ACTIVE", createdAt: new Date(now - 1_900) };
  const genesisAuditEvent: any = { id: "ffffffff-ffff-4fff-8fff-ffffffffffff", genesisId: genesisBootstrap.id, guardId: genesisGuard.id, operationId: genesisGuard.operationId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, action: "GENESIS_ADMITTED", requestDigest: genesisGuard.requestDigest, payloadDigest: createHash("sha256").update("genesis-payload").digest("hex"), auditDigest: createHash("sha256").update("genesis-audit").digest("hex") };
  const assignment: any = { membershipId: ids.membershipId, repositoryId: ids.repositoryId, workspaceId: ids.workspaceId };
  const state: any = { organization, workspace, membership, device, repository, location, session, goal, goalVersion, binding, bindings: [binding], readonlyCapabilities: [{ id: "cap-fixture", sessionId: ids.sessionId, revokedAt: null }], assignment, genesisGuard, genesisBootstrap, genesisAuditEvent, threads: [], attestations: [], nonces: [], audits: [], queries: [], failAttestationCreate: false };

  const tx: any = {
    $queryRaw: async (strings: TemplateStringsArray) => { state.queries.push(strings[0]); return []; },
    organization: { findUnique: async () => state.organization },
    workspace: { findUnique: async () => state.workspace },
    membership: { findUnique: async () => state.membership, findFirst: async () => state.membership },
    device: { findUnique: async () => state.device },
    logicalRepository: { findUnique: async () => state.repository },
    membershipRepositoryAssignment: { findUnique: async () => state.assignment },
    deviceRepositoryLocation: { findUnique: async () => state.location },
    controlSession: { findUnique: async () => state.session, update: async ({ data }: any) => { Object.assign(state.session, data); return state.session; } },
    goal: {
      findUnique: async ({ where }: any) => where.planloopGoalRef ? (state.goal.planloopGoalRef === where.planloopGoalRef ? state.goal : null) : where.codexGoalId ? (state.goal.codexGoalId === where.codexGoalId ? state.goal : null) : state.goal.id === where.id ? state.goal : null,
      update: async ({ data }: any) => { Object.assign(state.goal, data); return state.goal; },
    },
    goalVersion: { findUnique: async () => state.goalVersion },
    goalRepoBinding: {
      findFirst: async () => state.binding,
      findUnique: async ({ where }: any) => state.bindings.find((row: any) => row.id === where.id) ?? null,
      create: async ({ data }: any) => { const row = { ...data }; state.bindings.push(row); state.binding = row; return row; },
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
    genesisBootstrap: { findFirst: async () => state.genesisBootstrap },
    genesisGuard: { findUnique: async () => state.genesisGuard },
    genesisAuditEvent: { findUnique: async () => state.genesisAuditEvent },
    providerThreadBinding: {
      findFirst: async () => state.threads[0] ?? null,
      findMany: async () => [...state.threads],
      create: async ({ data }: any) => { state.threads.push(data); return data; },
    },
    providerGoalBindingAttestation: {
      findFirst: async () => state.attestations[0] ?? null,
      findUnique: async ({ where }: any) => state.attestations.find((row: any) => row.goalRepoBindingId === where.goalRepoBindingId_providerEvidenceDigest?.goalRepoBindingId && row.providerEvidenceDigest === where.goalRepoBindingId_providerEvidenceDigest?.providerEvidenceDigest) ?? null,
      create: async ({ data }: any) => { if (state.failAttestationCreate) throw new Error("fixture attestation failure"); state.attestations.push({ ...data, createdAt: new Date() }); return state.attestations.at(-1); },
    },
    providerGoalBindingAttestationNonce: {
      findFirst: async () => null,
      create: async ({ data }: any) => { state.nonces.push(data); return data; },
    },
    auditEvent: {
      create: async ({ data }: any) => { state.audits.push(data); return data; },
      findFirst: async ({ where }: any = {}) => state.audits.find((audit: any) => audit.action === where.action) ?? null,
    },
  };
  const prisma: any = {
    state,
    $transaction: async (callback: any) => {
      const snapshot = JSON.parse(JSON.stringify({ goal: state.goal, session: state.session, bindings: state.bindings, binding: state.binding, readonlyCapabilities: state.readonlyCapabilities, threads: state.threads, attestations: state.attestations, nonces: state.nonces, audits: state.audits }));
      try { return await callback(tx); } catch (error) {
        Object.assign(state.goal, snapshot.goal); Object.assign(state.session, snapshot.session);
        state.bindings.splice(0, state.bindings.length, ...snapshot.bindings);
        state.binding = state.bindings.find((row: any) => row.id === snapshot.binding.id) ?? state.bindings[0];
        state.readonlyCapabilities.splice(0, state.readonlyCapabilities.length, ...snapshot.readonlyCapabilities);
        for (const key of ["threads", "attestations", "nonces", "audits"]) { state[key].splice(0, state[key].length, ...snapshot[key]); }
        throw error;
      }
    },
  };
  const input = {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    planloopGoalRef: goal.planloopGoalRef,
    providerGoalId,
    providerThreadId,
    sessionId: ids.sessionId,
    deviceId: ids.deviceId,
    membershipId: ids.membershipId,
    repositoryId: ids.repositoryId,
    expectedAuthorityRevision: 1,
    canonicalRemoteIdentity: repository.normalizedRemoteIdentity,
    branch: repository.defaultBranch,
    inheritedHead: binding.inheritedHead,
    inheritedStatusDigest: binding.inheritedStatusDigest,
    continuationCandidateDigest: candidateDigest,
    providerAttestationRequest,
  };
  return { prisma, state, input, privateKey };
}

describe("Lifecycle resolver provider adoption", () => {
  it("atomically adopts a fresh provider Goal and attests the complete authority chain", async () => {
    const { prisma, state, input } = fixture();
    const result = await adoptProviderGoal(prisma, ids.actorUserId, input);
    expect(result.classification).toBe("PROVIDER_GOAL_ADOPTED");
    expect(state.goal.codexGoalId).toBe(providerGoalId);
    expect(state.goal.planloopGoalRef).toBeNull();
    expect(state.session.activeGoalRef).toBe(providerGoalId);
    expect(state.session.authorityRevision).toBe(2);
    expect(state.binding.legacyActiveGoalRef).toBe(providerGoalId);
    expect(state.binding.authorityRevision).toBe(2);
    expect(state.threads).toHaveLength(1);
    expect(state.attestations).toHaveLength(1);
    expect(result.continuationCandidateDigest).toBe(candidateDigest);
    const replay = await adoptProviderGoal(prisma, ids.actorUserId, input);
    expect(replay.goalId).toBe(result.goalId);
    expect(replay.goalRepoBindingId).toBe(result.goalRepoBindingId);
    expect(state.threads).toHaveLength(1);
    expect(state.attestations).toHaveLength(1);
  });

  it("rolls back the adoption when provider attestation creation fails", async () => {
    const { prisma, state, input } = fixture();
    state.failAttestationCreate = true;
    await expect(adoptProviderGoal(prisma, ids.actorUserId, input)).rejects.toThrow(/fixture attestation failure/);
    expect(state.goal.codexGoalId).toBeNull();
    expect(state.goal.planloopGoalRef).toBe("planloop-goal-legacy-ref");
    expect(state.session.authorityRevision).toBe(1);
    expect(state.binding.authorityRevision).toBe(1);
    expect(state.bindings).toHaveLength(1);
    expect(state.readonlyCapabilities[0].revokedAt).toBeNull();
    expect(state.threads).toHaveLength(0);
    expect(state.attestations).toHaveLength(0);
    expect(state.audits).toHaveLength(0);
  });

  it("rejects a provider identity that is already attached to another Goal", async () => {
    const { prisma, state, input } = fixture();
    state.goal.codexGoalId = "different-provider-goal";
    await expect(adoptProviderGoal(prisma, ids.actorUserId, input)).rejects.toMatchObject({ code: "PROVIDER_GOAL_ID_CONFLICT" });
    expect(state.session.authorityRevision).toBe(1);
    expect(state.threads).toHaveLength(0);
  });

  it("rejects a replacement continuation candidate before changing lifecycle state", async () => {
    const { prisma, state, input } = fixture();
    await expect(adoptProviderGoal(prisma, ids.actorUserId, { ...input, continuationCandidateDigest: createHash("sha256").update("replacement").digest("hex") })).rejects.toMatchObject({ code: "FROZEN_CANDIDATE_MISMATCH" });
    expect(state.goal.codexGoalId).toBeNull();
    expect(state.session.authorityRevision).toBe(1);
    expect(state.threads).toHaveLength(0);
  });

  it("rejects a replay that reuses an evidence digest with altered provider metadata", async () => {
    const { prisma, state, input } = fixture();
    await adoptProviderGoal(prisma, ids.actorUserId, input);
    const alteredRequest = {
      ...input,
      providerAttestationRequest: {
        ...(input.providerAttestationRequest as any),
        providerReadback: {
          ...((input.providerAttestationRequest as any).providerReadback),
          objective: "altered objective",
        },
      },
    };
    await expect(adoptProviderGoal(prisma, ids.actorUserId, alteredRequest as any)).rejects.toMatchObject({ code: "GOAL_OBJECTIVE_MISMATCH" });
    expect(state.threads).toHaveLength(1);
    expect(state.attestations).toHaveLength(1);
  });

  it("rejects an unrelated provider objective before changing lifecycle state", async () => {
    const { prisma, state, input } = fixture();
    const alteredReadback = {
      ...((input.providerAttestationRequest as any).providerReadback),
      objective: "UNRELATED_OBJECTIVE",
      providerEvidenceDigest: "",
    };
    alteredReadback.providerEvidenceDigest = digestProviderGoalReadback({ ...alteredReadback, providerEvidenceDigest: undefined } as any);
    const alteredRequest = {
      ...input,
      providerAttestationRequest: {
        ...(input.providerAttestationRequest as any),
        providerReadback: alteredReadback,
      },
    };
    await expect(adoptProviderGoal(prisma, ids.actorUserId, alteredRequest as any)).rejects.toMatchObject({ code: "GOAL_OBJECTIVE_MISMATCH" });
    expect(state.goal.codexGoalId).toBeNull();
    expect(state.session.authorityRevision).toBe(1);
  });

  it("rejects a GoalVersion contract with an unrelated objective", async () => {
    const { prisma, state, input } = fixture();
    state.goalVersion.contractPayload = { objective: "UNRELATED_OBJECTIVE" };
    await expect(adoptProviderGoal(prisma, ids.actorUserId, input)).rejects.toMatchObject({ code: "GOAL_OBJECTIVE_MISMATCH" });
    expect(state.goal.codexGoalId).toBeNull();
    expect(state.session.authorityRevision).toBe(1);
  });

  it("uses the provider attestation GoalRepoBinding-before-Goal lock order", async () => {
    const { prisma, state, input } = fixture();
    await adoptProviderGoal(prisma, ids.actorUserId, input);
    const bindingIndex = state.queries.findIndex((query: string) => query.includes('"GoalRepoBinding"'));
    const goalIndex = state.queries.findIndex((query: string) => query.includes('FROM "Goal"'));
    expect(bindingIndex).toBeGreaterThanOrEqual(0);
    expect(goalIndex).toBeGreaterThanOrEqual(0);
    expect(bindingIndex).toBeLessThan(goalIndex);
  });
});

describe("Generic provider Goal adoption", () => {
  function genericInput() {
    const { prisma, state, input, privateKey } = fixture();
    const genericObjective = "PLANLOOP_GENERIC_TEST_OBJECTIVE";
    state.goalVersion.contractPayload = { objective: genericObjective };
    const unsignedRequest = {
      ...(input.providerAttestationRequest as any),
      providerReadback: {
        ...((input.providerAttestationRequest as any).providerReadback),
        objective: genericObjective,
        providerEvidenceDigest: "",
      },
    };
    unsignedRequest.providerReadback.providerEvidenceDigest = digestProviderGoalReadback({ ...unsignedRequest.providerReadback, providerEvidenceDigest: undefined } as any);
    const { deviceKeySignature: _signature, ...unsignedForSigning } = unsignedRequest;
    input.providerAttestationRequest = {
      ...unsignedRequest,
      deviceKeySignature: signMessage(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsignedForSigning)), privateKey).toString("base64url"),
    };
    return {
      prisma,
      state,
      privateKey,
      input: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        goalId: state.goal.id,
        goalVersionId: state.goalVersion.id,
        goalVersion: state.goalVersion.version,
        goalRepoBindingId: state.binding.id,
        providerGoalId: input.providerGoalId,
        providerThreadId: input.providerThreadId,
        sessionId: input.sessionId,
        deviceId: input.deviceId,
        membershipId: input.membershipId,
        repositoryId: input.repositoryId,
        expectedAuthorityRevision: input.expectedAuthorityRevision,
        canonicalRemoteIdentity: input.canonicalRemoteIdentity,
        branch: input.branch,
        inheritedHead: input.inheritedHead,
        inheritedStatusDigest: input.inheritedStatusDigest,
        goalContractDigest: state.goalVersion.contractDigest,
        providerAttestationRequest: input.providerAttestationRequest,
      },
    };
  }

  it("adopts an existing Genesis placeholder without lifecycle candidate assumptions", async () => {
    const { prisma, state, input } = genericInput();
    const predecessor = { ...state.binding };
    const result = await adoptGenericProviderGoal(prisma, ids.actorUserId, input);
    expect(result.classification).toBe("PROVIDER_GOAL_GENERIC_ADOPTED");
    expect(state.goal.codexGoalId).toBe(input.providerGoalId);
    expect(state.goal.planloopGoalRef).toBeNull();
    expect(state.session.activeGoalRef).toBe(input.providerGoalId);
    expect(state.session.authorityRevision).toBe(2);
    expect(state.bindings).toHaveLength(2);
    expect(state.bindings[0]).toEqual(predecessor);
    expect(state.binding.legacyActiveGoalRef).toBe(input.providerGoalId);
    expect(state.binding.authorityRevision).toBe(2);
    expect(state.session.currentGoalRepoBindingId).toBe(state.binding.id);
    expect(state.readonlyCapabilities[0].revokedAt).toEqual(expect.any(Date));
    expect(state.threads).toHaveLength(1);
    expect(state.attestations).toHaveLength(1);
    const replay = await adoptGenericProviderGoal(prisma, ids.actorUserId, input);
    expect(replay.goalId).toBe(result.goalId);
    expect(state.threads).toHaveLength(1);
    expect(state.attestations).toHaveLength(1);
  });

  it("requires the active GoalVersion objective and rejects a stale inherited baseline", async () => {
    const first = genericInput();
    const alteredObjective = {
      ...first.input,
      providerAttestationRequest: {
        ...(first.input.providerAttestationRequest as any),
        providerReadback: {
          ...((first.input.providerAttestationRequest as any).providerReadback),
          objective: "UNRELATED_OBJECTIVE",
        },
      },
    };
    await expect(adoptGenericProviderGoal(first.prisma, ids.actorUserId, alteredObjective as any)).rejects.toMatchObject({ code: "GOAL_OBJECTIVE_MISMATCH" });
    expect(first.state.goal.codexGoalId).toBeNull();
    const second = genericInput();
    await expect(adoptGenericProviderGoal(second.prisma, ids.actorUserId, { ...second.input, inheritedHead: "different-head" })).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
    expect(second.state.goal.codexGoalId).toBeNull();
  });

  it("rolls back every adoption mutation when attestation creation fails", async () => {
    const { prisma, state, input } = genericInput();
    state.failAttestationCreate = true;
    await expect(adoptGenericProviderGoal(prisma, ids.actorUserId, input)).rejects.toThrow(/fixture attestation failure/);
    expect(state.goal.codexGoalId).toBeNull();
    expect(state.goal.planloopGoalRef).toBe("planloop-goal-legacy-ref");
    expect(state.session.authorityRevision).toBe(1);
    expect(state.binding.authorityRevision).toBe(1);
    expect(state.bindings).toHaveLength(1);
    expect(state.readonlyCapabilities[0].revokedAt).toBeNull();
    expect(state.threads).toHaveLength(0);
    expect(state.attestations).toHaveLength(0);
    expect(state.audits).toHaveLength(0);
  });

  it("rejects an ACTIVE placeholder that has no authoritative Genesis provenance", async () => {
    const { prisma, state, input } = genericInput();
    state.genesisBootstrap = null;
    await expect(adoptGenericProviderGoal(prisma, ids.actorUserId, input)).rejects.toMatchObject({ code: "GENESIS_PROVENANCE_REQUIRED" });
    expect(state.goal.codexGoalId).toBeNull();
    expect(state.session.authorityRevision).toBe(1);
    expect(state.binding.authorityRevision).toBe(1);
  });

  it("fails closed when the active session or desktop lease is no longer usable", async () => {
    const inactiveSession = genericInput();
    inactiveSession.state.session.status = "CLOSED";
    await expect(adoptGenericProviderGoal(inactiveSession.prisma, ids.actorUserId, inactiveSession.input)).rejects.toMatchObject({ code: "SESSION_NOT_ACTIVE" });

    const expiredLease = genericInput();
    expiredLease.state.device.desktopLeaseExpiresAt = new Date(Date.now() - 1_000);
    await expect(adoptGenericProviderGoal(expiredLease.prisma, ids.actorUserId, expiredLease.input)).rejects.toMatchObject({ code: "DESKTOP_LEASE_REQUIRED" });
  });

  it("rejects provider thread collisions and repository identity mismatches", async () => {
    const collision = genericInput();
    collision.state.threads.push({ id: randomUUID(), goalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", providerGoalId: "other-provider-goal", providerThreadId: collision.input.providerThreadId, reusable: true, terminalDisposition: null, terminalAt: null });
    await expect(adoptGenericProviderGoal(collision.prisma, ids.actorUserId, collision.input)).rejects.toMatchObject({ code: "PROVIDER_THREAD_ID_CONFLICT" });
    expect(collision.state.goal.codexGoalId).toBeNull();

    const wrongRepository = genericInput();
    await expect(adoptGenericProviderGoal(wrongRepository.prisma, ids.actorUserId, { ...wrongRepository.input, canonicalRemoteIdentity: "https://github.com/example/other" })).rejects.toMatchObject({ code: "REPOSITORY_AUTHORITY_INVALID" });
    expect(wrongRepository.state.goal.codexGoalId).toBeNull();
  });

  it("rejects an invalid device signature before committing provider adoption", async () => {
    const { prisma, state, input } = genericInput();
    const signature = (input.providerAttestationRequest as any).deviceKeySignature;
    input.providerAttestationRequest = { ...(input.providerAttestationRequest as any), deviceKeySignature: `${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}` };
    await expect(adoptGenericProviderGoal(prisma, ids.actorUserId, input)).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    expect(state.goal.codexGoalId).toBeNull();
    expect(state.session.authorityRevision).toBe(1);
    expect(state.threads).toHaveLength(0);
    expect(state.attestations).toHaveLength(0);
  });

  it("rejects stale authority revisions and missing repository assignments", async () => {
    const stale = genericInput();
    await expect(adoptGenericProviderGoal(stale.prisma, ids.actorUserId, { ...stale.input, expectedAuthorityRevision: 2 })).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
    expect(stale.state.goal.codexGoalId).toBeNull();

    const unassigned = genericInput();
    unassigned.state.assignment = null;
    await expect(adoptGenericProviderGoal(unassigned.prisma, ids.actorUserId, unassigned.input)).rejects.toMatchObject({ code: "REPOSITORY_ASSIGNMENT_REQUIRED" });
    expect(unassigned.state.goal.codexGoalId).toBeNull();
  });

  it("rejects a provider observation outside the freshness/binding window", async () => {
    const { prisma, state, input, privateKey } = genericInput();
    const readback = (input.providerAttestationRequest as any).providerReadback;
    const staleReadback = { ...readback, observedAt: new Date(Date.now() - 10 * 60_000).toISOString(), providerEvidenceDigest: "" };
    staleReadback.providerEvidenceDigest = digestProviderGoalReadback({ ...staleReadback, providerEvidenceDigest: undefined } as any);
    const unsignedRequest = { ...(input.providerAttestationRequest as any), providerReadback: staleReadback };
    const { deviceKeySignature: _signature, ...unsignedForSigning } = unsignedRequest;
    input.providerAttestationRequest = {
      ...unsignedRequest,
      deviceKeySignature: signMessage(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(unsignedForSigning)), privateKey).toString("base64url"),
    };
    await expect(adoptGenericProviderGoal(prisma, ids.actorUserId, input)).rejects.toMatchObject({ code: "PROVIDER_OBSERVATION_INVALID" });
    expect(state.goal.codexGoalId).toBeNull();
  });
});
