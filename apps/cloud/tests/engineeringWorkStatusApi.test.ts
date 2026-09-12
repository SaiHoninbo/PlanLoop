import { createHash, createSecretKey, generateKeyPairSync, randomUUID, sign as signBytes } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { canonicalEngineeringWorkStatusObservationBytes, canonicalEngineeringWorkStatusObservationBytesWithLegacyRealitySlots, canonicalGoalVersionBytes, engineeringIntentDigest, type GoalContractPayload } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryAuthoritySnapshotStore } from "../src/authoritySnapshotService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { createEngineeringIntent } from "../src/engineeringIntentService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const sessionId = "44444444-4444-4444-8444-444444444444";
const deviceId = "55555555-5555-4555-8555-555555555555";
const secret = createSecretKey(Buffer.from("engineering-work-status-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "provider-engineering-work-status",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

async function token(): Promise<string> {
  return new SignJWT({ sub: actorUserId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function persistence() {
  const state: any = { heads: new Map<string, any>(), revisions: new Map<string, any>(), decisions: new Map<string, any>(), audits: [] as any[], goals: new Map<string, any>() };
  const tx: any = {
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    engineeringIntent: { findUnique: async ({ where }: any) => state.heads.get(where.id) ?? null, create: async ({ data }: any) => { state.heads.set(data.id, { ...data }); return data; }, update: async ({ where, data }: any) => Object.assign(state.heads.get(where.id), data) },
    engineeringIntentRevision: { findUnique: async ({ where }: any) => state.revisions.get(`${where.intentId_revisionNumber.intentId}:${where.intentId_revisionNumber.revisionNumber}`) ?? null, create: async ({ data }: any) => { state.revisions.set(`${data.intentId}:${data.revisionNumber}`, { ...data }); return data; } },
    engineeringProposalDecision: { findFirst: async ({ where }: any) => [...state.decisions.values()].find((row: any) => row.intentId === where.intentId && row.intentRevision === where.intentRevision) ?? null },
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    auditEvent: { findUnique: async ({ where }: any) => state.audits.find((row: any) => row.id === where.id) ?? null },
  };
  return { state, $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

function draftPayload() {
  return {
    kind: "planloop.engineering-intent",
    version: 1,
    intentId: "intent-work-status-1",
    state: "INTENT_DRAFT",
    originalHumanIntentReference: "human-request-work-status-1",
    problem: "A Desktop session needs authoritative work status.",
    desiredOutcome: "The Desktop can safely display Cloud composition.",
    currentReality: "Only bounded readback facts are available.",
    targetCapability: "Authoritative engineering work status.",
    engineeringDelta: "Compose existing authority and evidence readbacks.",
    nonGoals: ["execution"],
    acceptance: [],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-work-status-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  };
}

function observationProof(input: {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  intentId: string;
  currentBranch: string;
  currentHead: string;
  currentStatusDigest: string;
  issuedAt?: string;
  observationId?: string;
  observationObservedAt?: string;
  observationCoherence?: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
  worktreeIdentityDigest?: string;
  filesystemDeviceId?: string;
  filesystemInode?: string;
  legacyRealitySlots?: boolean;
}) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const requestId = `observation-${randomUUID()}`;
  const nonce = `nonce-${randomUUID()}`;
  const issuedAt = input.issuedAt ?? new Date().toISOString();
  const payload = { ...input, requestId, nonce, issuedAt };
  const signatureBytes = input.legacyRealitySlots
    ? canonicalEngineeringWorkStatusObservationBytesWithLegacyRealitySlots(payload)
    : canonicalEngineeringWorkStatusObservationBytes(payload);
  const signature = signBytes(null, Buffer.from(signatureBytes), privateKey).toString("base64url");
  return {
    device: {
      id: input.deviceId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      status: "ACTIVE" as const,
      membershipId: null,
      lastHeartbeatAt: null,
    },
    query: { ...payload, observationRequestId: requestId, observationNonce: nonce, observationIssuedAt: issuedAt, observationDeviceKeySignature: signature },
  };
}

describe("Engineering Work Status read-only API", () => {
  it("composes authoritative Intent facts and fails closed when binding facts are absent", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: {
        getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }),
      } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({
      method: "GET",
      url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1&deviceId=${deviceId}&currentHead=${"a".repeat(40)}&currentStatusDigest=${"b".repeat(64)}&currentBranch=main`,
      headers: { authorization: `Bearer ${await token()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      contractVersion: 1,
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      goal: { intentId: "intent-work-status-1", intentRevision: 1, frozenScopeDigest: null },
      reconciliation: { decision: "PM_DECISION_REQUIRED" },
      localObservationAttestation: { status: "NOT_PROVEN" },
      evidence: { applicability: "NOT_PROVEN" },
      evidenceCeiling: { level: "PARTIAL_REPO_EVIDENCE" },
      executionAuthority: false,
      automaticContinuation: false,
    });
    expect(response.json().provenance).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "repository.currentHead", source: "DESKTOP_READONLY_OBSERVATION" }),
      expect.objectContaining({ field: "repository.currentStatusDigest", source: "DESKTOP_READONLY_OBSERVATION" }),
    ]));
    await app.close();
  });

  it("rejects a device binding that does not match the Cloud session", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1&deviceId=66666666-6666-4666-8666-666666666666`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "SESSION_BINDING_MISMATCH" });
    await app.close();
  });

  it("accepts an exact active-device observation proof but keeps the ceiling partial without a repository binding", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = {
      getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }),
      getRepository: async () => null,
    } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64) });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: controlPlane,
      authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ freshness: "PARTIAL", localObservationAttestation: { status: "ATTESTED", requestId: proof.query.observationRequestId }, evidenceCeiling: { level: "PARTIAL_REPO_EVIDENCE" } });
    expect(response.json().provenance).toEqual(expect.arrayContaining([expect.objectContaining({ field: "repository.currentHead", source: "DESKTOP_ATTESTED_OBSERVATION" })]));
    await app.close();
  });

  it("keeps the claim ceiling partial until the Goal-bound worktree identity is proven", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const goalId = "66666666-6666-4666-8666-666666666666";
    const goalVersionId = "77777777-7777-4777-8777-777777777777";
    const bindingId = "88888888-8888-4888-8888-888888888888";
    const repositoryId = "99999999-9999-4999-8999-999999999999";
    const goalPayload: GoalContractPayload = { objective: "work-status", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const goalContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalPayload, 1)).digest("hex");
    const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 1, boundAt: new Date("2026-09-10T00:00:00.000Z") };
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null, projectRef: "intent-work-status-1", currentGoalRepoBinding: binding };
    const tx = {
      controlSession: { findUnique: async () => session },
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
      logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) },
      goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null }) },
      goalVersion: { findUnique: async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractPayload: goalPayload, contractDigest: goalContractDigest, contractSchemaVersion: 1 }) },
      goalLifecycleDisposition: { findUnique: async () => null },
      membership: { findUnique: async () => ({ id: session.membershipId, workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
      device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId: session.membershipId, status: "ACTIVE" }) },
    };
    const goalBindingPrisma = { $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => session } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: binding.inheritedHead, currentStatusDigest: binding.inheritedStatusDigest, observationId: "c".repeat(64), observationObservedAt: new Date().toISOString(), observationCoherence: "COHERENT", worktreeIdentityDigest: "d".repeat(64) });
    await devices.saveDevice({ ...proof.device, membershipId: session.membershipId });
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, goalBindingPrisma, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: session.membershipId, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature, observationId: proof.query.observationId!, observationObservedAt: proof.query.observationObservedAt!, observationCoherence: proof.query.observationCoherence!, worktreeIdentityDigest: proof.query.worktreeIdentityDigest! }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ freshness: "FRESH", localObservationAttestation: { status: "ATTESTED" }, repositoryReality: { observationId: proof.query.observationId, observationSource: "DESKTOP_ATTESTED_OBSERVATION", observationCoherence: "PARTIAL", worktreeIdentity: "PROVEN", goalWorktreeBinding: "NOT_PROVEN", localVsTrackingRef: "NOT_PROVEN", localVsLiveRemote: "NOT_PROVEN" }, evidenceCeiling: { level: "PARTIAL_REPO_EVIDENCE" }, executionAuthority: false, automaticContinuation: false });
    expect(response.json().provenance).toEqual(expect.arrayContaining([expect.objectContaining({ field: "repository.binding", source: "CLOUD_CONTROL_PLANE" }), expect.objectContaining({ field: "repository.currentHead", source: "DESKTOP_ATTESTED_OBSERVATION" })]));
    const tampered = new URLSearchParams(query);
    tampered.set("observationId", "e".repeat(64));
    const tamperedResponse = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${tampered.toString()}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(tamperedResponse.statusCode).toBe(401);
    expect(tamperedResponse.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    const tamperedDevice = new URLSearchParams(query);
    tamperedDevice.set("filesystemDeviceId", "disk-2");
    const tamperedDeviceResponse = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${tamperedDevice.toString()}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(tamperedDeviceResponse.statusCode).toBe(401);
    expect(tamperedDeviceResponse.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    await app.close();
  });

  it("proves the Goal worktree only for the current attested repository-location revision", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const goalId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const goalVersionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const bindingId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const repositoryId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const providerThreadBindingId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const locationId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const goalPayload: GoalContractPayload = { objective: "work-status", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const goalContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalPayload, 1)).digest("hex");
    const locationObservedAt = new Date(Date.now() - 1_000);
    const pathDigest = "d".repeat(64);
    const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal-current", repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 1, boundAt: new Date("2026-09-10T00:00:00.000Z") };
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", repositoryId, activeGoalRef: "provider-goal-current", currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null, projectRef: "intent-work-status-1", currentGoalRepoBinding: binding };
    const providerThread = { id: providerThreadBindingId, organizationId, workspaceId, goalId, providerGoalId: "provider-goal-current", providerThreadId: "provider-thread-current", reusable: true, terminalDisposition: null, terminalAt: null };
    const attestation = { id: "11111111-1111-4111-8111-111111111111", providerThreadBindingId, organizationId, workspaceId, goalId, goalRepoBindingId: bindingId, repositoryId, sessionId, providerGoalId: providerThread.providerGoalId, providerThreadId: providerThread.providerThreadId, observedState: "ACTIVE", observedAt: locationObservedAt, expiresAt: new Date(Date.now() + 60_000), objective: "current work", deviceRepositoryLocationId: locationId, deviceRepositoryLocationRevision: 1, deviceRepositoryPathDigest: pathDigest, deviceRepositoryObservedAt: locationObservedAt };
    const location: any = { id: locationId, organizationId, workspaceId, membershipId: session.membershipId, deviceId, repositoryId, canonicalRepoPathHash: pathDigest, locationRevision: 1, observedAt: locationObservedAt };
    const tx = {
      controlSession: { findUnique: async () => session },
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
      logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) },
      goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: binding.legacyActiveGoalRef, status: "ACTIVE", runtimeDisposition: null }) },
      goalVersion: { findUnique: async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractPayload: goalPayload, contractDigest: goalContractDigest, contractSchemaVersion: 1 }) },
      goalLifecycleDisposition: { findUnique: async () => null },
      membership: { findUnique: async () => ({ id: session.membershipId, workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
      device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId: session.membershipId, status: "ACTIVE" }) },
      providerThreadBinding: { findFirst: async () => providerThread },
      providerGoalBindingAttestation: { findFirst: async () => attestation },
      deviceRepositoryLocation: { findUnique: async () => location },
    };
    const goalBindingPrisma = { $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => session, getRepository: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: binding.inheritedHead, currentStatusDigest: binding.inheritedStatusDigest, observationId: "1".repeat(64), observationObservedAt: new Date().toISOString(), observationCoherence: "COHERENT", worktreeIdentityDigest: pathDigest, filesystemDeviceId: "disk-1", filesystemInode: "inode-1" });
    await devices.saveDevice({ ...proof.device, membershipId: session.membershipId });
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, goalBindingPrisma, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: session.membershipId, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature, observationId: proof.query.observationId!, observationObservedAt: proof.query.observationObservedAt!, observationCoherence: proof.query.observationCoherence!, worktreeIdentityDigest: proof.query.worktreeIdentityDigest!, filesystemDeviceId: proof.query.filesystemDeviceId!, filesystemInode: proof.query.filesystemInode! }).toString();
    const exact = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(exact.statusCode).toBe(200);
    expect(exact.json()).toMatchObject({ providerThread: { executionState: "ACTIVE_ATTESTED" }, repositoryReality: { observationCoherence: "COHERENT", worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN" }, evidenceCeiling: { level: "FRESH_REPO_EVIDENCE" }, executionAuthority: false, automaticContinuation: false });

    // A path-only registry update invalidates the older provider attestation;
    // the same signed local observation must not project the stale path.
    location.canonicalRepoPathHash = "e".repeat(64);
    const staleProof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: binding.inheritedHead, currentStatusDigest: binding.inheritedStatusDigest, observationId: "2".repeat(64), observationObservedAt: new Date().toISOString(), observationCoherence: "COHERENT", worktreeIdentityDigest: pathDigest, filesystemDeviceId: "disk-1", filesystemInode: "inode-1" });
    await devices.saveDevice({ ...staleProof.device, membershipId: session.membershipId });
    const staleQuery = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: staleProof.query.currentBranch, currentHead: staleProof.query.currentHead, currentStatusDigest: staleProof.query.currentStatusDigest, observationRequestId: staleProof.query.observationRequestId, observationNonce: staleProof.query.observationNonce, observationIssuedAt: staleProof.query.observationIssuedAt, observationDeviceKeySignature: staleProof.query.observationDeviceKeySignature, observationId: staleProof.query.observationId!, observationObservedAt: staleProof.query.observationObservedAt!, observationCoherence: staleProof.query.observationCoherence!, worktreeIdentityDigest: staleProof.query.worktreeIdentityDigest!, filesystemDeviceId: staleProof.query.filesystemDeviceId!, filesystemInode: staleProof.query.filesystemInode! }).toString();
    const stale = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${staleQuery}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toMatchObject({ providerThread: { executionState: "BOUND_NOT_PROVEN" }, repositoryReality: { goalWorktreeBinding: "NOT_PROVEN" }, localObservation: { goalWorktreeBinding: "NOT_PROVEN" }, evidenceCeiling: { level: "PARTIAL_REPO_EVIDENCE" }, executionAuthority: false, automaticContinuation: false });

    // A subsequent revision advance remains fail-closed even if the path
    // digest is corrected back to the old value.
    location.locationRevision = 2;
    location.canonicalRepoPathHash = pathDigest;
    const staleRevisionProof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: binding.inheritedHead, currentStatusDigest: binding.inheritedStatusDigest, observationId: "3".repeat(64), observationObservedAt: new Date().toISOString(), observationCoherence: "COHERENT", worktreeIdentityDigest: pathDigest, filesystemDeviceId: "disk-1", filesystemInode: "inode-1" });
    await devices.saveDevice({ ...staleRevisionProof.device, membershipId: session.membershipId });
    const staleRevisionQuery = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: staleRevisionProof.query.currentBranch, currentHead: staleRevisionProof.query.currentHead, currentStatusDigest: staleRevisionProof.query.currentStatusDigest, observationRequestId: staleRevisionProof.query.observationRequestId, observationNonce: staleRevisionProof.query.observationNonce, observationIssuedAt: staleRevisionProof.query.observationIssuedAt, observationDeviceKeySignature: staleRevisionProof.query.observationDeviceKeySignature, observationId: staleRevisionProof.query.observationId!, observationObservedAt: staleRevisionProof.query.observationObservedAt!, observationCoherence: staleRevisionProof.query.observationCoherence!, worktreeIdentityDigest: staleRevisionProof.query.worktreeIdentityDigest!, filesystemDeviceId: staleRevisionProof.query.filesystemDeviceId!, filesystemInode: staleRevisionProof.query.filesystemInode! }).toString();
    const staleRevision = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${staleRevisionQuery}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(staleRevision.statusCode).toBe(200);
    expect(staleRevision.json()).toMatchObject({ providerThread: { executionState: "BOUND_NOT_PROVEN" }, repositoryReality: { goalWorktreeBinding: "NOT_PROVEN" }, executionAuthority: false, automaticContinuation: false });
    await app.close();
  });

  it("rejects a replayed observation proof and a signature bound to different repository facts", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }), getRepository: async () => null } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64) });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }) });
    const base = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const wrongKeyProof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest });
    const wrongKeyQuery = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: wrongKeyProof.query.currentBranch, currentHead: wrongKeyProof.query.currentHead, currentStatusDigest: wrongKeyProof.query.currentStatusDigest, observationRequestId: wrongKeyProof.query.observationRequestId, observationNonce: wrongKeyProof.query.observationNonce, observationIssuedAt: wrongKeyProof.query.observationIssuedAt, observationDeviceKeySignature: wrongKeyProof.query.observationDeviceKeySignature }).toString();
    const wrongKey = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${wrongKeyQuery}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(wrongKey.statusCode).toBe(401);
    expect(wrongKey.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    const first = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${base}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(first.statusCode).toBe(200);
    const replay = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${base}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toEqual({ error: "ENGINEERING_WORK_STATUS_PROOF_REPLAY" });

    const changedFacts = new URLSearchParams(base);
    changedFacts.set("currentHead", "c".repeat(40));
    const changed = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${changedFacts.toString()}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(changed.statusCode).toBe(401);
    expect(changed.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    await app.close();
  });

  it("rejects stale observation proofs", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }), getRepository: async () => null } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64), issuedAt: new Date(Date.now() - 6 * 60_000).toISOString() });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "STALE_DEVICE_PROOF" });
    await app.close();
  });

  it("requires the physical filesystem identity pair and ignores unsigned facts", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }) } as any;
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: controlPlane,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const unsigned = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1&deviceId=${deviceId}&filesystemDeviceId=disk-1&filesystemInode=inode-1`, headers: { authorization: `Bearer ${await token()}` } });
    expect(unsigned.statusCode).toBe(200);
    expect(unsigned.json()).toMatchObject({ localObservationAttestation: { status: "NOT_PROVEN" }, repositoryReality: { worktreeIdentity: "NOT_PROVEN", goalWorktreeBinding: "NOT_PROVEN" }, localObservation: { filesystemDeviceId: null, filesystemInode: null } });

    const partial = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1&deviceId=${deviceId}&filesystemDeviceId=disk-1`, headers: { authorization: `Bearer ${await token()}` } });
    expect(partial.statusCode).toBe(401);
    expect(partial.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    await app.close();
  });

  it("accepts the deployed V1 four-null legacy signature layout", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }) } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64), legacyRealitySlots: true });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query.toString()}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ localObservationAttestation: { status: "ATTESTED" }, repositoryReality: { worktreeIdentity: "NOT_PROVEN" } });
    await app.close();
  });

  it("attests both physical identity fields and rejects tampering", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }) } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64), worktreeIdentityDigest: "c".repeat(64), filesystemDeviceId: "disk-1", filesystemInode: "inode-1" });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature, worktreeIdentityDigest: proof.query.worktreeIdentityDigest!, filesystemDeviceId: proof.query.filesystemDeviceId!, filesystemInode: proof.query.filesystemInode! });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query.toString()}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ localObservationAttestation: { status: "ATTESTED" }, repositoryReality: { worktreeIdentity: "PROVEN" }, localObservation: { filesystemDeviceId: "disk-1", filesystemInode: "inode-1" }, executionAuthority: false, automaticContinuation: false });
    const tampered = new URLSearchParams(query);
    tampered.set("filesystemInode", "inode-2");
    const tamperedResponse = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${tampered.toString()}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(tamperedResponse.statusCode).toBe(401);
    expect(tamperedResponse.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    await app.close();
  });

  it("rejects an Intent that does not match the session project binding", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "different-intent", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "INTENT_SESSION_BINDING_MISMATCH" });
    await app.close();
  });

  it("keeps a closed session terminal without treating readback as resumable", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 2, status: "CLOSED", createdByUserId: actorUserId, closedAt: Date.now() }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ goal: { terminal: true }, reconciliation: { decision: "PM_DECISION_REQUIRED", reasons: ["TERMINAL_WORK_IDENTITY"] }, executionAuthority: false, automaticContinuation: false });
    await app.close();
  });
});
