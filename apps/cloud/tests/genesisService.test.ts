import { createHash, generateKeyPairSync, randomUUID, sign as signMessage } from "node:crypto";
import { describe, expect, it } from "vitest";
import { engineeringIntentDigest, engineeringIntentToGoalContractPayloadV2, parseEngineeringIntent, type EngineeringIntent } from "@planloop/shared-contracts";
import { admitGenesis, canonicalGenesisDeviceProofBytes, canonicalGenesisRequestDigest, type GenesisAdmissionRequest } from "../src/genesisService.js";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function request(): GenesisAdmissionRequest {
  const ids = Array.from({ length: 13 }, () => randomUUID());
  const [operationId, organizationId, workspaceId, repositoryId, sessionId, deviceId, membershipId, goalId, goalVersionId, goalRepoBindingId, providerThreadBindingId, providerAttestationId, deviceRepositoryLocationId] = ids;
  return {
    operationId, organizationId, workspaceId, repositoryId, sessionId, deviceId, membershipId, goalId, goalVersionId, goalVersion: 1,
    goalContractDigest: sha256("contract"), goalRepoBindingId, expectedAuthorityRevision: 2, canonicalRemoteIdentity: "https://example.test/repo",
    branch: "main", inheritedHead: "abc123", inheritedStatusDigest: sha256("status"), providerGoalId: "provider-goal",
    providerThreadId: "provider-thread", providerThreadBindingId, providerAttestationId, providerEvidenceDigest: sha256("evidence"),
    deviceRepositoryLocationId, deviceRepositoryLocationRevision: 1, deviceRepositoryPathDigest: sha256("path"),
    deviceRepositoryObservedAt: "2026-08-17T08:00:00.000Z", proofRequestId: randomUUID(), proofNonce: "genesis-proof-01",
    proofIssuedAt: "2026-08-17T08:00:01.000Z", deviceProofDigest: sha256("proof"),
  };
}

function zeroToOneRequest(): { input: GenesisAdmissionRequest; actorUserId: string; devicePublicKeyPem: string; devicePrivateKey: any } {
  const [organizationId, workspaceId, repositoryId, sessionId, deviceId, membershipId, locationId, actorUserId] = Array.from({ length: 8 }, () => randomUUID());
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const unsigned: GenesisAdmissionRequest = {
    operationId: randomUUID(), organizationId, workspaceId, repositoryId, sessionId, deviceId, membershipId,
    goalRef: `planloop-goal-${randomUUID()}`,
    goalContractPayload: { objective: "Bootstrap the first Goal", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} },
    goalContractSchemaVersion: 1,
    expectedAuthorityRevision: 1, canonicalRemoteIdentity: "https://example.test/repo", branch: "main", inheritedHead: "abc123",
    inheritedStatusDigest: sha256("status"), deviceRepositoryLocationId: locationId, deviceRepositoryLocationRevision: 1,
    deviceRepositoryPathDigest: sha256("path"), deviceRepositoryObservedAt: "2026-08-17T08:00:00.000Z",
    proofRequestId: randomUUID(), proofNonce: "genesis-proof-01", proofIssuedAt: new Date().toISOString(), deviceProofDigest: sha256("placeholder"), deviceKeySignature: "A".repeat(86),
  };
  const proofBytes = canonicalGenesisDeviceProofBytes(unsigned);
  const input: GenesisAdmissionRequest = { ...unsigned, deviceProofDigest: sha256(Buffer.from(proofBytes).toString("utf8")), deviceKeySignature: signMessage(null, Buffer.from(proofBytes), privateKey).toString("base64url") };
  return {
    actorUserId,
    input,
    devicePublicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    devicePrivateKey: privateKey,
  };
}

function resignZeroRequest(input: GenesisAdmissionRequest, privateKey: any): GenesisAdmissionRequest {
  const proofBytes = canonicalGenesisDeviceProofBytes(input);
  return { ...input, deviceProofDigest: sha256(Buffer.from(proofBytes).toString("utf8")), deviceKeySignature: signMessage(null, Buffer.from(proofBytes), privateKey).toString("base64url") };
}

function zeroToOnePrisma(actorUserId: string, input: GenesisAdmissionRequest, devicePublicKeyPem?: string, intent?: EngineeringIntent) {
  const state: any = { goals: [], versions: [], bindings: [], sessionUpdates: [], guards: [], bootstraps: [], audits: [], jobs: [] };
  const intentHead = intent ? { id: intent.intentId, organizationId: input.organizationId, workspaceId: input.workspaceId,
    currentRevision: intent.revisionIdentity.revisionNumber, currentState: intent.state, goalId: null, createdAt: new Date(), updatedAt: new Date() } : null;
  const organization = { id: input.organizationId, active: true };
  const workspace = { id: input.workspaceId, organizationId: input.organizationId, active: true };
  const membership = { id: input.membershipId, workspaceId: input.workspaceId, userId: actorUserId, status: "ACTIVE", role: "workspace_owner" };
  const session = { id: input.sessionId, organizationId: input.organizationId, workspaceId: input.workspaceId, deviceId: input.deviceId, membershipId: input.membershipId, repositoryId: input.repositoryId, projectRef: intent?.intentId, activeGoalRef: null, currentGoalRepoBindingId: null, authorityRevision: input.expectedAuthorityRevision, status: "ACTIVE" };
  const device = { id: input.deviceId, organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.membershipId, publicKeyPem: devicePublicKeyPem, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 60_000) };
  const repository = { id: input.repositoryId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: input.canonicalRemoteIdentity, defaultBranch: input.branch };
  const location = { id: input.deviceRepositoryLocationId, organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.membershipId, deviceId: input.deviceId, repositoryId: input.repositoryId, locationRevision: input.deviceRepositoryLocationRevision, canonicalRepoPathHash: input.deviceRepositoryPathDigest, observedAt: new Date(input.deviceRepositoryObservedAt) };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => organization }, workspace: { findUnique: async () => workspace }, membership: { findUnique: async () => membership },
    controlSession: { findUnique: async () => ({ ...session }), findMany: async () => [{ ...session }], update: async ({ data }: any) => { Object.assign(session, data); state.sessionUpdates.push(data); return { ...session }; } },
    device: { findUnique: async () => device }, logicalRepository: { findUnique: async () => repository },
    membershipRepositoryAssignment: { findUnique: async () => ({ membershipId: input.membershipId, repositoryId: input.repositoryId }) },
    deviceRepositoryLocation: { findUnique: async () => location },
    goal: { findUnique: async ({ where }: any) => state.goals.find((row: any) => row.id === where.id) ?? null, create: async ({ data }: any) => { state.goals.push(data); return data; } },
    goalVersion: { findUnique: async () => null, findFirst: async () => state.versions.at(-1) ?? null, create: async ({ data }: any) => { if (state.failVersionCreate) throw new Error("simulated GoalVersion failure"); state.versions.push(data); return data; } },
    goalRepoBinding: { findUnique: async ({ where }: any) => state.bindings.find((row: any) => row.id === where.id) ?? null, create: async ({ data }: any) => { state.bindings.push(data); return data; } },
    engineeringIntent: {
      findUnique: async ({ where }: any) => intentHead?.id === where.id ? intentHead : null,
      update: async ({ data }: any) => Object.assign(intentHead!, data),
    },
    engineeringIntentRevision: {
      findUnique: async () => intent ? { id: intent.revisionIdentity.revisionId, intentId: intent.intentId,
        organizationId: input.organizationId, workspaceId: input.workspaceId,
        revisionNumber: intent.revisionIdentity.revisionNumber, payload: intent, payloadDigest: engineeringIntentDigest(intent) } : null,
    },
    engineeringExecutionJob: {
      findUnique: async ({ where }: any) => state.jobs.find((row: any) => row.intentId === where.intentId) ?? null,
      create: async ({ data }: any) => { state.jobs.push(data); return data; },
    },
    auditEvent: { create: async ({ data }: any) => data },
    providerThreadBinding: { findUnique: async () => null }, providerGoalBindingAttestation: { findUnique: async () => null }, providerGoalBindingAttestationNonce: { findUnique: async () => null },
    genesisGuard: {
      findFirst: async () => state.guards[0] ?? null, findUnique: async ({ where }: any) => state.guards.find((row: any) => row.operationId === where.operationId) ?? null,
      create: async ({ data }: any) => { state.guards.push(data); return data; },
    },
    genesisBootstrap: {
      findUnique: async ({ where }: any) => state.bootstraps.find((row: any) => row.guardId === where.guardId || row.id === where.id) ?? null,
      create: async ({ data }: any) => { const row = { ...data, createdAt: data.createdAt ?? new Date() }; state.bootstraps.push(row); return row; },
    },
    genesisAuditEvent: {
      findUnique: async ({ where }: any) => state.audits.find((row: any) => row.genesisId === where.genesisId) ?? null,
      create: async ({ data }: any) => { state.audits.push(data); return data; },
    },
  };
  const prisma: any = {
    state,
    $transaction: async (callback: any) => {
      const snapshot = { goals: [...state.goals], versions: [...state.versions], bindings: [...state.bindings], sessionUpdates: [...state.sessionUpdates], guards: [...state.guards], bootstraps: [...state.bootstraps], audits: [...state.audits], jobs: [...state.jobs] };
      const priorSession = { ...session };
      const priorIntent = intentHead ? { ...intentHead } : null;
      try { return await callback(tx); }
      catch (error) {
        for (const [key, rows] of Object.entries(snapshot)) { state[key].splice(0, state[key].length, ...(rows as any[])); }
        Object.assign(session, priorSession);
        if (intentHead && priorIntent) Object.assign(intentHead, priorIntent);
        throw error;
      }
    },
  };
  return prisma;
}

describe("Genesis request contract", () => {
  it("computes a deterministic exact request digest independent of object key order", () => {
    const first = request();
    const reordered = Object.fromEntries(Object.entries(first).reverse()) as GenesisAdmissionRequest;
    expect(canonicalGenesisRequestDigest(first)).toMatch(/^[a-f0-9]{64}$/);
    expect(canonicalGenesisRequestDigest(first)).toBe(canonicalGenesisRequestDigest(reordered));
  });

  it("rejects malformed authority digests before any persistence call", () => {
    const invalid = { ...request(), deviceProofDigest: "not-a-digest" };
    expect(() => canonicalGenesisRequestDigest(invalid)).toThrowError(/digest/i);
  });

  it("rejects unknown direct-service fields before persistence", () => {
    expect(() => canonicalGenesisRequestDigest({ ...request(), unexpected: true } as GenesisAdmissionRequest & { unexpected: boolean })).toThrowError(/unknown Genesis request field/);
  });

  it("creates the first Goal chain from NONE state without preexisting Goal rows", async () => {
    const { input, actorUserId, devicePublicKeyPem } = zeroToOneRequest();
    const prisma = zeroToOnePrisma(actorUserId, input, devicePublicKeyPem);
    const result = await admitGenesis(prisma, actorUserId, input);
    expect(result.created).toBe(true);
    expect(prisma.state.goals).toHaveLength(1);
    expect(prisma.state.versions).toHaveLength(1);
    expect(prisma.state.bindings).toHaveLength(1);
    expect(prisma.state.goals[0].codexGoalId).toBeNull();
    expect(prisma.state.goals[0].planloopGoalRef).toBe(input.goalRef);
    expect(prisma.state.versions[0].status).toBe("ACTIVE");
    expect(prisma.state.sessionUpdates[0].activeGoalRef).toBe(input.goalRef);
    expect(prisma.state.sessionUpdates[0].authorityRevision).toBe(2);
    expect(prisma.state.bootstraps[0].providerGoalId).toBeNull();
    expect(result.goalId).toBe(prisma.state.goals[0].id);
    expect(result.goalVersionId).toBe(prisma.state.versions[0].id);
    expect(result.goalVersion).toBe(1);
    expect(result.goalRepoBindingId).toBe(prisma.state.bindings[0].id);
    expect(result.authorityRevision).toBe(2);
  });

  it("links the current confirmed Intent and queues its single Job atomically", async () => {
    const { input, actorUserId, devicePublicKeyPem, devicePrivateKey } = zeroToOneRequest();
    const intent = parseEngineeringIntent({
      kind: "planloop.engineering-intent", version: 1, intentId: "existing-work", state: "INTENT_READY",
      originalHumanIntentReference: "request-1", problem: "Verify the existing handoff", desiredOutcome: "Complete the scoped work",
      currentReality: "The work was confirmed", targetCapability: "Link the active session to the exact confirmed work",
      engineeringDelta: "Update the declared contract", requestedPaths: ["docs/planloop.md"],
      nonGoals: [], assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
      acceptance: [{ criterionId: "valid-contract", description: "Verify the declared change", required: true,
        verification: { verifierId: "existing-verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }],
      revisionIdentity: { revisionId: "intent-rev-2", revisionNumber: 2, reason: "VERIFICATION_GAP" },
    });
    const contract = engineeringIntentToGoalContractPayloadV2(intent);
    const linked = resignZeroRequest({ ...input, goalRef: intent.intentId, goalContractPayload: contract, goalContractSchemaVersion: 2, linkReadyIntent: true }, devicePrivateKey);
    const stale = zeroToOnePrisma(actorUserId, linked, devicePublicKeyPem, {
      ...intent, revisionIdentity: { ...intent.revisionIdentity, revisionId: "intent-rev-3", revisionNumber: 3 },
    });
    await expect(admitGenesis(stale, actorUserId, linked)).rejects.toMatchObject({ code: "INTENT_REVISION_CONFLICT" });
    expect(stale.state.goals).toHaveLength(0);
    expect(stale.state.jobs).toHaveLength(0);
    expect(stale.state.guards).toHaveLength(0);

    const prisma = zeroToOnePrisma(actorUserId, linked, devicePublicKeyPem, intent);
    const result = await admitGenesis(prisma, actorUserId, linked);
    expect(prisma.state.jobs).toEqual([expect.objectContaining({
      intentId: intent.intentId, intentRevisionId: intent.revisionIdentity.revisionId, goalId: result.goalId,
      goalVersionId: result.goalVersionId, repositoryBindingId: result.goalRepoBindingId, targetDeviceId: input.deviceId, status: "PENDING",
    })]);
    expect((await admitGenesis(prisma, actorUserId, linked)).created).toBe(false);
    expect(prisma.state.jobs).toHaveLength(1);
  });

  it("returns an exact replay and rejects a conflicting replay/duplicate active Genesis", async () => {
    const { input, actorUserId, devicePublicKeyPem, devicePrivateKey } = zeroToOneRequest();
    const prisma = zeroToOnePrisma(actorUserId, input, devicePublicKeyPem);
    const first = await admitGenesis(prisma, actorUserId, input);
    const replay = await admitGenesis(prisma, actorUserId, input);
    expect(replay.created).toBe(false);
    expect(replay.genesisId).toBe(first.genesisId);
    expect(replay.goalId).toBe(first.goalId);
    expect(replay.goalVersionId).toBe(first.goalVersionId);
    expect(replay.goalVersion).toBe(first.goalVersion);
    expect(replay.goalRepoBindingId).toBe(first.goalRepoBindingId);
    expect(replay.authorityRevision).toBe(first.authorityRevision);
    await expect(admitGenesis(prisma, actorUserId, resignZeroRequest({ ...input, goalRef: `${input.goalRef}-conflict` }, devicePrivateKey))).rejects.toThrow(/already exists|conflict|different/i);
    await expect(admitGenesis(prisma, actorUserId, resignZeroRequest({ ...input, operationId: randomUUID() }, devicePrivateKey))).rejects.toThrow(/already exists|conflict|different/i);
  });

  it("returns the persisted post-bind revision for a repository-bound session", async () => {
    const { input, actorUserId, devicePublicKeyPem, devicePrivateKey } = zeroToOneRequest();
    const postBindInput = resignZeroRequest({ ...input, expectedAuthorityRevision: 2 }, devicePrivateKey);
    const prisma = zeroToOnePrisma(actorUserId, postBindInput, devicePublicKeyPem);
    const result = await admitGenesis(prisma, actorUserId, postBindInput);
    expect(result.authorityRevision).toBe(3);
    expect(prisma.state.sessionUpdates[0].authorityRevision).toBe(3);
    expect(result.goalId).toBe(prisma.state.goals[0].id);
    expect(result.goalVersionId).toBe(prisma.state.versions[0].id);
    expect(result.goalRepoBindingId).toBe(prisma.state.bindings[0].id);
  });

  it("leaves no partial chain when the atomic GoalVersion write fails", async () => {
    const { input, actorUserId, devicePublicKeyPem } = zeroToOneRequest();
    const prisma = zeroToOnePrisma(actorUserId, input, devicePublicKeyPem);
    prisma.state.failVersionCreate = true;
    await expect(admitGenesis(prisma, actorUserId, input)).rejects.toThrow();
    expect(prisma.state.goals).toHaveLength(0);
    expect(prisma.state.versions).toHaveLength(0);
    expect(prisma.state.bindings).toHaveLength(0);
  });

  it("fails closed for an unauthorized actor, wrong repository, or provider-attested zero request", async () => {
    const { input, actorUserId, devicePublicKeyPem, devicePrivateKey } = zeroToOneRequest();
    await expect(admitGenesis(zeroToOnePrisma(actorUserId, input, devicePublicKeyPem), randomUUID(), input)).rejects.toThrow(/administrator|authorized/i);
    await expect(admitGenesis(zeroToOnePrisma(actorUserId, input, devicePublicKeyPem), actorUserId, resignZeroRequest({ ...input, repositoryId: randomUUID() }, devicePrivateKey))).rejects.toThrow(/repository|authority/i);
    await expect(admitGenesis(zeroToOnePrisma(actorUserId, input, devicePublicKeyPem), actorUserId, { ...input, deviceKeySignature: "B".repeat(86) })).rejects.toThrow(/device proof|signature/i);
    await expect(admitGenesis(zeroToOnePrisma(actorUserId, input, devicePublicKeyPem), actorUserId, resignZeroRequest({
      ...input, providerGoalId: "provider-goal", providerThreadId: "provider-thread", providerThreadBindingId: randomUUID(), providerAttestationId: randomUUID(), providerEvidenceDigest: sha256("evidence"),
    }, devicePrivateKey))).rejects.toThrow(/provider|unsupported/i);
  });
});
