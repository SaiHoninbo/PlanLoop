import { createHash, generateKeyPairSync, sign as signMessage, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION,
  canonicalProviderGoalBindingAttestationRequestBytes,
  digestProviderGoalReadback,
  type ProviderGoalBindingAttestationRequest,
} from "@planloop/shared-contracts";
import { adoptProviderGoal, FROZEN_SUBJECT_HASH_CANDIDATE_DIGEST, LIFECYCLE_RESOLVER_OBJECTIVE } from "../src/lifecycleResolverService.js";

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
  const state: any = { organization, workspace, membership, device, repository, location, session, goal, goalVersion, binding, threads: [], attestations: [], nonces: [], audits: [], queries: [], failAttestationCreate: false };

  const tx: any = {
    $queryRaw: async (strings: TemplateStringsArray) => { state.queries.push(strings[0]); return []; },
    organization: { findUnique: async () => state.organization },
    workspace: { findUnique: async () => state.workspace },
    membership: { findUnique: async () => state.membership, findFirst: async () => state.membership },
    device: { findUnique: async () => state.device },
    logicalRepository: { findUnique: async () => state.repository },
    membershipRepositoryAssignment: { findUnique: async () => ({ membershipId: ids.membershipId, repositoryId: ids.repositoryId, workspaceId: ids.workspaceId }) },
    deviceRepositoryLocation: { findUnique: async () => state.location },
    controlSession: { findUnique: async () => state.session, update: async ({ data }: any) => { Object.assign(state.session, data); return state.session; } },
    goal: {
      findUnique: async ({ where }: any) => where.planloopGoalRef ? (state.goal.planloopGoalRef === where.planloopGoalRef ? state.goal : null) : where.codexGoalId ? (state.goal.codexGoalId === where.codexGoalId ? state.goal : null) : state.goal.id === where.id ? state.goal : null,
      update: async ({ data }: any) => { Object.assign(state.goal, data); return state.goal; },
    },
    goalVersion: { findUnique: async () => state.goalVersion },
    goalRepoBinding: {
      findFirst: async () => state.binding,
      findUnique: async () => state.binding,
      update: async ({ data }: any) => { Object.assign(state.binding, data); return state.binding; },
    },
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
      findFirst: async () => state.audits.find((audit: any) => audit.action === "PROVIDER_GOAL_ADOPTED") ?? null,
    },
  };
  const prisma: any = {
    state,
    $transaction: async (callback: any) => {
      const snapshot = JSON.parse(JSON.stringify({ goal: state.goal, session: state.session, binding: state.binding, threads: state.threads, attestations: state.attestations, nonces: state.nonces, audits: state.audits }));
      try { return await callback(tx); } catch (error) {
        Object.assign(state.goal, snapshot.goal); Object.assign(state.session, snapshot.session); Object.assign(state.binding, snapshot.binding);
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
  return { prisma, state, input };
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
