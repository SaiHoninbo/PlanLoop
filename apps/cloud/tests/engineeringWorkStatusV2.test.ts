import { createHash, generateKeyPairSync, randomUUID, sign as signBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalEngineeringWorkStatusObservationV2Bytes,
  canonicalGoalVersionBytes,
  engineeringIntentDigest,
  type GoalContractPayload,
} from "@planloop/shared-contracts";
import { readAuthoritativeEngineeringWorkStatus } from "../src/engineeringWorkStatusService.js";
import { InMemoryAuthoritySnapshotStore } from "../src/authoritySnapshotService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { createEngineeringIntent } from "../src/engineeringIntentService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  actorUserId: "33333333-3333-4333-8333-333333333333",
  sessionId: "44444444-4444-4444-8444-444444444444",
  deviceId: "55555555-5555-4555-8555-555555555555",
  goalId: "66666666-6666-4666-8666-666666666666",
  goalVersionId: "77777777-7777-4777-8777-777777777777",
  bindingId: "88888888-8888-4888-8888-888888888888",
  repositoryId: "99999999-9999-4999-8999-999999999999",
  membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

function intentPayload() {
  return {
    kind: "planloop.engineering-intent",
    version: 1,
    intentId: "intent-v2-worktree",
    state: "INTENT_DRAFT",
    originalHumanIntentReference: "human-request-v2-worktree",
    problem: "A signed current worktree observation is required.",
    desiredOutcome: "Cloud can distinguish repository and worktree identity.",
    currentReality: "V1 proves repository facts only.",
    targetCapability: "V2 current worktree proof.",
    engineeringDelta: "Add an explicitly discriminated signed observation.",
    nonGoals: ["execution"],
    acceptance: [],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-v2-worktree", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  };
}

function intentPrisma() {
  const payload = intentPayload();
  const state: any = { head: null, revision: null };
  const tx: any = {
    organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) },
    engineeringIntent: {
      findUnique: async () => state.head,
      create: async ({ data }: any) => { state.head = data; return data; },
      update: async ({ data }: any) => { Object.assign(state.head, data); return state.head; },
    },
    engineeringIntentRevision: {
      findUnique: async () => state.revision,
      create: async ({ data }: any) => { state.revision = data; return data; },
    },
    engineeringProposalDecision: { findFirst: async () => null },
    goal: { findUnique: async () => null },
    auditEvent: { findUnique: async () => null },
  };
  return { $transaction: async (work: (value: any) => unknown) => work(tx) } as any;
}

function goalBindingPrisma(goalPayload: GoalContractPayload, binding: any, session: any, goalStatus = "ACTIVE") {
  const digest = createHash("sha256").update(canonicalGoalVersionBytes(goalPayload, 1)).digest("hex");
  const tx: any = {
    controlSession: { findUnique: async () => ({ ...session, currentGoalRepoBinding: binding }) },
    organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) },
    logicalRepository: { findUnique: async () => ({ id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: binding.branch }) },
    goal: { findUnique: async () => ({ id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: binding.legacyActiveGoalRef, status: goalStatus, runtimeDisposition: null }) },
    goalVersion: { findUnique: async () => ({ id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "ACTIVE", contractPayload: goalPayload, contractDigest: digest, contractSchemaVersion: 1 }) },
    goalLifecycleDisposition: { findUnique: async () => null },
    membership: { findUnique: async () => ({ id: ids.membershipId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
    device: { findUnique: async () => ({ id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE" }) },
    goalRepoBinding: { findUnique: async () => binding },
  };
  return { $transaction: async (work: (value: any) => unknown) => work(tx) } as any;
}

function v2Proof(privateKey: any, overrides: Record<string, unknown> = {}) {
  const requestId = `v2-${randomUUID()}`;
  const nonce = `nonce-${randomUUID()}`;
  const issuedAt = new Date().toISOString();
  const payload: any = {
    proofVersion: "V2",
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    sessionId: ids.sessionId,
    deviceId: ids.deviceId,
    intentId: "intent-v2-worktree",
    repositoryId: ids.repositoryId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    goalRepoBindingId: ids.bindingId,
    currentBranch: "main",
    currentHead: "a".repeat(40),
    currentStatusDigest: "b".repeat(64),
    worktreeIdentity: { pathDigest: "c".repeat(64), device: "42", inode: "9001", locationRevision: 7 },
    requestId,
    nonce,
    issuedAt,
    ...overrides,
  };
  const signature = signBytes(null, Buffer.from(canonicalEngineeringWorkStatusObservationV2Bytes(payload)), privateKey).toString("base64url");
  return {
    ...payload,
    worktreePathDigest: payload.worktreeIdentity.pathDigest,
    worktreeDevice: payload.worktreeIdentity.device,
    worktreeInode: payload.worktreeIdentity.inode,
    worktreeLocationRevision: payload.worktreeIdentity.locationRevision,
    observationRequestId: requestId,
    observationNonce: nonce,
    observationIssuedAt: issuedAt,
    observationDeviceKeySignature: signature,
  };
}

describe("signed CURRENT worktree observation V2", () => {
  it("proves a complete coherent V2 worktree while preserving the no-authorization boundary", async () => {
    const intent = intentPrisma();
    const payload = intentPayload();
    await createEngineeringIntent(intent, ids.actorUserId, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    await devices.saveDevice({ id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), status: "ACTIVE", lastHeartbeatAt: null });
    const session: any = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId, membershipId: ids.membershipId, repositoryId: ids.repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: ids.bindingId, currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId, authorityRevision: 1, status: "ACTIVE", createdByUserId: ids.actorUserId, closedAt: null, projectRef: "intent-v2-worktree" };
    const binding: any = { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: ids.repositoryId, canonicalRemoteIdentity: "https://example.com/planloop.git", branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 1, boundAt: new Date("2026-09-10T00:00:00.000Z") };
    const controlPlane: any = { getSession: async () => session };
    const proof = v2Proof(privateKey);
    const readback = await readAuthoritativeEngineeringWorkStatus({ ...proof, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, intentId: "intent-v2-worktree", deviceId: ids.deviceId }, { engineeringIntentPrisma: intent, goalBindingPrisma: goalBindingPrisma({ objective: "worktree", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} }, binding, session), controlPlaneStore: controlPlane, deviceStore: devices, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices) });
    expect(readback.localObservationAttestation.status).toBe("ATTESTED");
    expect(readback.localObservation.worktreeIdentity).toBe("PROVEN");
    expect(readback.localObservation.goalWorktreeBinding).toBe("PROVEN");
    expect(readback.reconciliation.decision).toBe("PM_DECISION_REQUIRED");
    expect(readback.executionAuthority).toBe(false);
    expect(readback.automaticContinuation).toBe(false);
    for (const status of ["CLOSED_PASS", "CLOSED_PASS_WITH_DECLARED_LIMITS", "CLOSED_NOT_ACHIEVED", "CANCELLED"] as const) {
      const terminalReadback = await readAuthoritativeEngineeringWorkStatus(
        { organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, intentId: "intent-v2-worktree", deviceId: ids.deviceId },
        { engineeringIntentPrisma: intent, goalBindingPrisma: goalBindingPrisma({ objective: "worktree", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} }, binding, session, status), controlPlaneStore: controlPlane, deviceStore: devices, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices) },
      );
      expect(terminalReadback.goal.terminal).toBe(true);
    }
  });

  it("rejects a proof with an altered worktree field and does not downgrade it to V1", async () => {
    const intent = intentPrisma();
    const payload = intentPayload();
    await createEngineeringIntent(intent, ids.actorUserId, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    await devices.saveDevice({ id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), status: "ACTIVE", lastHeartbeatAt: null });
    const session: any = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId, membershipId: ids.membershipId, repositoryId: ids.repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: ids.bindingId, currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId, authorityRevision: 1, status: "ACTIVE", createdByUserId: ids.actorUserId, closedAt: null, projectRef: "intent-v2-worktree" };
    const binding: any = { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: ids.repositoryId, canonicalRemoteIdentity: "https://example.com/planloop.git", branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 1, boundAt: new Date("2026-09-10T00:00:00.000Z") };
    const controlPlane: any = { getSession: async () => session };
    const proof = v2Proof(privateKey);
    proof.worktreePathDigest = "d".repeat(64);
    await expect(readAuthoritativeEngineeringWorkStatus({ ...proof, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, intentId: "intent-v2-worktree", deviceId: ids.deviceId }, { engineeringIntentPrisma: intent, goalBindingPrisma: goalBindingPrisma({ objective: "worktree", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} }, binding, session), controlPlaneStore: controlPlane, deviceStore: devices, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices) })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    const inodeTampered = v2Proof(privateKey);
    inodeTampered.worktreeInode = "9002";
    await expect(readAuthoritativeEngineeringWorkStatus({ ...inodeTampered, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, intentId: "intent-v2-worktree", deviceId: ids.deviceId }, { engineeringIntentPrisma: intent, goalBindingPrisma: goalBindingPrisma({ objective: "worktree", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} }, binding, session), controlPlaneStore: controlPlane, deviceStore: devices, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices) })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    const revisionTampered = v2Proof(privateKey);
    revisionTampered.worktreeLocationRevision = 8;
    await expect(readAuthoritativeEngineeringWorkStatus({ ...revisionTampered, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, intentId: "intent-v2-worktree", deviceId: ids.deviceId }, { engineeringIntentPrisma: intent, goalBindingPrisma: goalBindingPrisma({ objective: "worktree", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} }, binding, session), controlPlaneStore: controlPlane, deviceStore: devices, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices) })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
    await expect(readAuthoritativeEngineeringWorkStatus({ organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, intentId: "intent-v2-worktree", deviceId: ids.deviceId, proofVersion: "V2", repositoryId: ids.repositoryId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalRepoBindingId: ids.bindingId }, { engineeringIntentPrisma: intent, goalBindingPrisma: goalBindingPrisma({ objective: "worktree", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} }, binding, session), controlPlaneStore: controlPlane, deviceStore: devices, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices) })).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
  });
});
