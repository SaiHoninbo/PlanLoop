import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, createProvenDonorProfileV1, engineeringIntentDigest, engineeringIntentToGoalContractPayload, engineeringIntentToGoalContractPayloadV2, GOAL_CONTRACT_SCHEMA_VERSION_V2, parseEngineeringIntentV2, projectProvenDonorTargetSemanticCandidateIdentitiesV1, type EngineeringIntent } from "@planloop/shared-contracts";
import { CODEX_USAGE_STATUS_DONOR_CORE_V1 } from "../../../packages/shared-contracts/tests/fixtures/codexUsageStatusProvenDonorProfileV1.js";
import {
  appendEngineeringIntentRevision,
  createEngineeringIntent,
  linkEngineeringIntentGoal,
  recordEngineeringProposalDecision,
  projectPmBootstrap,
  readEngineeringIntent,
} from "../src/engineeringIntentService.js";

const organizationId = randomUUID();
const workspaceId = randomUUID();
const actorUserId = randomUUID();
const actorMembershipId = randomUUID();

const criterion = {
  criterionId: "criterion-1",
  description: "Cloud persistence is deterministic.",
  required: true,
  verification: {
    verifierId: "planloop.verifier",
    verifierVersion: "1",
    verifierPolicyVersion: "1",
    typedParameters: { mode: "bounded" },
    expectedResult: { outcome: "PASS" },
    freeFormCommand: false as const,
  },
};

function payload(overrides: Partial<EngineeringIntent> = {}): EngineeringIntent {
  return {
    kind: "planloop.engineering-intent",
    version: 1,
    intentId: "intent-cloud-1",
    state: "INTENT_DRAFT",
    originalHumanIntentReference: "human-request-1",
    problem: "The PM needs durable intent state.",
    desiredOutcome: "A Cloud authoritative intent head exists.",
    currentReality: "The contract is currently local-only.",
    targetCapability: "Cloud persistence and PM bootstrap.",
    engineeringDelta: "Add an append-only intent revision ledger.",
    requestedPaths: ["apps/desktop-macos/Sources/PlanLoopDesktop/Stores/DesktopStore.swift"],
    nonGoals: ["execution"],
    acceptance: [criterion],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    ...overrides,
  };
}

function store() {
  const state: any = { heads: new Map<string, any>(), revisions: new Map<string, any>(), decisions: new Map<string, any>(), audits: [] as any[], goals: new Map<string, any>(), goalVersions: new Map<string, any>(), controlSessions: [] as any[], goalRepoBindings: new Map<string, any>(), devices: new Map<string, any>(), executionJobs: new Map<string, any>() };
  const tx: any = {
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    engineeringIntent: {
      findUnique: async ({ where }: any) => state.heads.get(where.id) ?? null,
      create: async ({ data }: any) => { state.heads.set(data.id, { ...data }); return data; },
      update: async ({ where, data }: any) => { const row = state.heads.get(where.id); Object.assign(row, data); return row; },
    },
    engineeringIntentRevision: {
      findUnique: async ({ where }: any) => state.revisions.get(`${where.intentId_revisionNumber.intentId}:${where.intentId_revisionNumber.revisionNumber}`) ?? null,
      create: async ({ data }: any) => { const row = { ...data }; state.revisions.set(`${row.intentId}:${row.revisionNumber}`, row); return row; },
    },
    engineeringProposalDecision: {
      create: async ({ data }: any) => { const row = { ...data }; state.decisions.set(row.id, row); return row; },
      findFirst: async ({ where }: any) => [...state.decisions.values()].find((row: any) => Object.entries(where).filter(([key]) => key !== "intentRevision").every(([key, value]) => row[key] === value) && row.intentRevision === where.intentRevision) ?? null,
    },
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    goalVersion: { findFirst: async ({ where }: any) => [...state.goalVersions.values()].find((version: any) => version.goalId === where.goalId && version.organizationId === where.organizationId && version.workspaceId === where.workspaceId && version.status === where.status) ?? null },
    controlSession: { findMany: async ({ where }: any) => state.controlSessions.filter((session: any) => session.organizationId === where.organizationId && session.workspaceId === where.workspaceId && session.membershipId === where.membershipId && session.projectRef === where.projectRef && session.status === where.status && session.currentGoalRepoBindingId !== null) },
    device: { findUnique: async ({ where }: any) => state.devices.get(where.id) ?? null },
    goalRepoBinding: { findUnique: async ({ where }: any) => state.goalRepoBindings.get(where.id) ?? null },
    engineeringExecutionJob: {
      findUnique: async ({ where }: any) => state.executionJobs.get(where.intentId) ?? null,
      create: async ({ data }: any) => { const row = { ...data, createdAt: new Date(), claimedAt: null, startedAt: null, terminalAt: null, updatedAt: new Date() }; state.executionJobs.set(data.intentId, row); return row; },
    },
    auditEvent: { findUnique: async ({ where }: any) => state.audits.find((row: any) => row.id === where.id) ?? null, create: async ({ data }: any) => { state.audits.push(data); return data; } },
  };
  return { state, $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

function seedExecutionTarget(prisma: any, intentId: string, goalId: string, goalVersionId: string): void {
  const sessionId = randomUUID();
  const repositoryBindingId = randomUUID();
  const session = {
    id: sessionId,
    organizationId,
    workspaceId,
    membershipId: actorMembershipId,
    projectRef: intentId,
    status: "ACTIVE",
    deviceId: randomUUID(),
    repositoryId: randomUUID(),
    authorityRevision: 1,
    currentGoalRepoBindingId: repositoryBindingId,
  };
  prisma.state.controlSessions.push(session);
  prisma.state.devices.set(session.deviceId, {
    id: session.deviceId,
    organizationId,
    workspaceId,
    membershipId: actorMembershipId,
    status: "ACTIVE",
  });
  prisma.state.goalRepoBindings.set(repositoryBindingId, {
    id: repositoryBindingId,
    organizationId,
    workspaceId,
    sessionId,
    goalId,
    goalVersionId,
    repositoryId: session.repositoryId,
    authorityRevision: session.authorityRevision,
  });
}

describe("Engineering Intent Cloud persistence", () => {
  it("creates revision one, appends a revision, and projects PM bootstrap", async () => {
    const prisma = store();
    const first = payload();
    const created = await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: first, payloadDigest: engineeringIntentDigest(first) });
    expect(created.authority).toBe("CLOUD_AUTHORITATIVE");
    expect(created.intent.revision).toBe(1);
    const second = payload({ state: "NEEDS_ENGINEERING_READBACK", engineeringQuestions: [{ questionId: "question-1", question: "Which boundary owns the readback?" }], revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    const appended = await appendEngineeringIntentRevision(prisma, actorUserId, { intentId: first.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: second, payloadDigest: engineeringIntentDigest(second) });
    expect(appended.intent.revision).toBe(2);
    expect(appended.intent.state).toBe("NEEDS_ENGINEERING_READBACK");
    const bootstrap = projectPmBootstrap(appended);
    expect(bootstrap.baton.owner).toBe("CODEX_READONLY");
    expect(bootstrap.nextAction).toBe("REQUEST_ENGINEERING_READBACK");
    expect(bootstrap.authority.executionAuthorized).toBe(false);
  });

  it("persists V2 semantics and re-derives the exact linked GoalVersion digest on readback", async () => {
    const prisma = store();
    const readyV2 = parseEngineeringIntentV2({
      ...payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-v2-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } }),
      version: 2,
      semanticRequirements: [
        { semanticId: "intent-v2.invariant", statement: "Required semantics remain in the Goal contract.", semanticClass: "INVARIANT", closureBlocking: true },
        { semanticId: "intent-v2.note", statement: "The PM may retain this informative note.", semanticClass: "ASSUMPTION", closureBlocking: false },
      ],
    });
    const created = await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: readyV2, payloadDigest: engineeringIntentDigest(readyV2) });
    expect(created.intent.payload).toEqual(readyV2);
    expect(prisma.state.revisions.get(`${readyV2.intentId}:1`).payload.version).toBe(2);
    const goalId = randomUUID();
    prisma.state.goals.set(goalId, { id: goalId, organizationId, workspaceId });
    const contract = engineeringIntentToGoalContractPayloadV2(readyV2);
    expect(contract.invariants).toContain("Required semantics remain in the Goal contract.");
    expect(contract.assumptions).toContain("The PM may retain this informative note.");
    prisma.state.goalVersions.set("goal-version-v2-intent", {
      id: "goal-version-v2-intent", goalId, organizationId, workspaceId, status: "ACTIVE", version: 1,
      contractPayload: contract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(contract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex"),
      contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
    });
    seedExecutionTarget(prisma, readyV2.intentId, goalId, "goal-version-v2-intent");
    const linked = await linkEngineeringIntentGoal(prisma, actorUserId, { intentId: readyV2.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId });
    expect(linked.goal).toMatchObject({ linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION" });
    expect(linked.intent.payload).toEqual(readyV2);
    const readback = await readEngineeringIntent(prisma, readyV2.intentId, organizationId, workspaceId);
    expect(projectPmBootstrap(readback).intent.payload).toEqual(readyV2);
    expect(readback.goal).toMatchObject({
      linkedGoalId: goalId,
      activeGoalVersion: {
        goalVersionId: "goal-version-v2-intent",
        version: 1,
        status: "ACTIVE",
        contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
      },
    });
    expect(readback.goal.activeGoalVersion?.contractDigest).toBe(prisma.state.goalVersions.get("goal-version-v2-intent").contractDigest);
  });

  it("appends an additive V1-to-V2 Intent revision through the same JSON ledger", async () => {
    const prisma = store();
    const first = payload();
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: first, payloadDigest: engineeringIntentDigest(first) });
    const provenDonorProfile = createProvenDonorProfileV1(CODEX_USAGE_STATUS_DONOR_CORE_V1);
    const candidateIds = projectProvenDonorTargetSemanticCandidateIdentitiesV1(provenDonorProfile).candidateIds;
    expect(candidateIds).toHaveLength(2);
    const [acceptedCandidateId, rejectedCandidateId] = candidateIds;
    expect(acceptedCandidateId).toBeDefined();
    expect(rejectedCandidateId).toBeDefined();
    const profileDigest = provenDonorProfile.profileDigest;
    const revisionDraft = parseEngineeringIntentV2({
      ...payload({ revisionIdentity: { revisionId: "revision-2-v2-upgrade", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } }),
      version: 2,
      state: "INTENT_READY",
      semanticRequirements: [{ semanticId: "existing.target-note", statement: "Existing target semantics remain in force.", semanticClass: "ASSUMPTION", closureBlocking: false }],
    });
    const appended = await appendEngineeringIntentRevision(prisma, actorUserId, {
      intentId: first.intentId, organizationId, workspaceId, expectedCurrentRevision: 1,
      payload: revisionDraft, payloadDigest: engineeringIntentDigest(revisionDraft),
      provenDonorAdmission: {
        profile: provenDonorProfile,
        decisions: [
          {
            candidateId: acceptedCandidateId,
            profileDigest,
            decision: "ACCEPT",
            targetSemanticId: "revision.v2-semantic",
            finalStatement: "The target PM explicitly accepts this PlanLoop semantic.",
            semanticClass: "INVARIANT",
            closureBlocking: true,
          },
          { candidateId: rejectedCandidateId, profileDigest, decision: "REJECT" },
        ],
      },
    });
    const upgraded = parseEngineeringIntentV2(appended.intent.payload);
    expect(appended.intent.revision).toBe(2);
    expect(upgraded.semanticRequirements.map(item => item.semanticId)).toEqual(["existing.target-note", "revision.v2-semantic"]);
    expect(upgraded.provenDonorAdmissions?.map(item => item.decision)).toEqual(["ACCEPT", "REJECT"]);
    expect(upgraded.provenDonorAdmissions?.every(item => item.profileDigest === profileDigest)).toBe(true);
    expect(prisma.state.revisions.get(`${first.intentId}:2`).payload.version).toBe(2);
    expect((await readEngineeringIntent(prisma, first.intentId, organizationId, workspaceId)).intent.payload).toEqual(upgraded);
    const goalContract = engineeringIntentToGoalContractPayloadV2(upgraded);
    expect(goalContract.invariants).toContain("The target PM explicitly accepts this PlanLoop semantic.");
    expect((goalContract.invariants ?? []).some(statement => provenDonorProfile.semanticProvenance.some(candidate => candidate.statement === statement))).toBe(false);
    expect(JSON.stringify(goalContract)).not.toContain("provenDonorAdmissions");
    expect(JSON.stringify(goalContract)).not.toContain(profileDigest);
  });

  it("rejects direct donor admission payloads that bypass the validated profile-and-decisions context", async () => {
    const prisma = store();
    const first = payload();
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: first, payloadDigest: engineeringIntentDigest(first) });
    const profileDigest = "f".repeat(64);
    const bypass = parseEngineeringIntentV2({
      ...first,
      version: 2,
      revisionIdentity: { revisionId: "revision-2-bypass", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
      semanticRequirements: [{ semanticId: "target.fake", statement: "An unvalidated donor admission must not be stored.", semanticClass: "INVARIANT", closureBlocking: true }],
      provenDonorAdmissions: [{
        candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_FOCUS_VISIBILITY",
        profileDigest,
        decision: "ACCEPT",
        targetSemanticId: "target.fake",
        finalStatement: "An unvalidated donor admission must not be stored.",
        semanticClass: "INVARIANT",
        closureBlocking: true,
      }],
    });
    const initialBypass = parseEngineeringIntentV2({
      ...bypass,
      intentId: "intent-create-bypass",
      revisionIdentity: { revisionId: "revision-create-bypass", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    });
    await expect(createEngineeringIntent(prisma, actorUserId, {
      organizationId, workspaceId, payload: initialBypass, payloadDigest: engineeringIntentDigest(initialBypass),
    })).rejects.toThrow(/against an existing Intent revision/i);
    expect(prisma.state.heads.has(initialBypass.intentId)).toBe(false);
    await expect(appendEngineeringIntentRevision(prisma, actorUserId, {
      intentId: first.intentId, organizationId, workspaceId, expectedCurrentRevision: 1,
      payload: bypass, payloadDigest: engineeringIntentDigest(bypass),
    })).rejects.toThrow(/validated donor profile and explicit ACCEPT\/REJECT request context/i);
    expect(prisma.state.revisions.has(`${first.intentId}:2`)).toBe(false);
  });

  it("rejects stale writers, invalid digests, and detects stored corruption", async () => {
    const prisma = store();
    const first = payload();
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: first, payloadDigest: engineeringIntentDigest(first) });
    const second = payload({ revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    await expect(appendEngineeringIntentRevision(prisma, actorUserId, { intentId: first.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: second, payloadDigest: "0".repeat(64) })).rejects.toThrow(/digest/i);
    await appendEngineeringIntentRevision(prisma, actorUserId, { intentId: first.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: second, payloadDigest: engineeringIntentDigest(second) });
    const third = payload({ revisionIdentity: { revisionId: "revision-3", revisionNumber: 3, reason: "VERIFICATION_GAP" } });
    await expect(appendEngineeringIntentRevision(prisma, actorUserId, { intentId: first.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: third, payloadDigest: engineeringIntentDigest(third) })).rejects.toThrow(/stale|conflict/i);
    const current = prisma.state.revisions.get(`${first.intentId}:2`);
    current.payloadDigest = createHash("sha256").update("tampered").digest("hex");
    await expect(readEngineeringIntent(prisma, first.intentId, organizationId, workspaceId)).rejects.toThrow(/integrity|corrupt|digest/i);
  });

  it("links only a ready Intent, is idempotent for the same Goal, and rejects contradictions", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const goalId = randomUUID();
    prisma.state.goals.set(goalId, { id: goalId, organizationId, workspaceId });
    const contract = engineeringIntentToGoalContractPayloadV2(ready);
    prisma.state.goalVersions.set("goal-version-1", {
      id: "goal-version-1", goalId, organizationId, workspaceId, status: "ACTIVE", version: 1,
      contractPayload: contract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(contract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex"),
      contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
    });
    seedExecutionTarget(prisma, ready.intentId, goalId, "goal-version-1");
    const linked = await linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId });
    expect(linked.goal).toMatchObject({ linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION" });
    expect(prisma.state.executionJobs.get(ready.intentId)).toMatchObject({ intentId: ready.intentId, targetDeviceId: expect.any(String), executionRunId: null, status: "PENDING" });
    const auditCount = prisma.state.audits.length;
    const relinked = await linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId });
    expect(relinked.goal.linkedGoalId).toBe(goalId);
    expect(prisma.state.audits.length).toBe(auditCount);
    const contradictoryGoalId = randomUUID();
    prisma.state.goals.set(contradictoryGoalId, { id: contradictoryGoalId, organizationId, workspaceId });
    await expect(linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId: contradictoryGoalId })).rejects.toThrow(/different Goal/i);
  });

  it("requires an exact active GoalVersion V2 for a new Intent-to-Goal linkage", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-v1-only", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const goalId = randomUUID();
    prisma.state.goals.set(goalId, { id: goalId, organizationId, workspaceId });
    const legacyContract = engineeringIntentToGoalContractPayload(ready);
    prisma.state.goalVersions.set("legacy-goal-version", {
      id: "legacy-goal-version", goalId, organizationId, workspaceId, status: "ACTIVE", version: 1,
      contractPayload: legacyContract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(legacyContract, 1)).digest("hex"),
      contractSchemaVersion: 1,
    });
    await expect(linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId })).rejects.toThrow(/GoalVersion V2/i);
  });

  it("preserves an already-linked legacy V1 Goal as an idempotent readback", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-legacy", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const goalId = randomUUID();
    prisma.state.goals.set(goalId, { id: goalId, organizationId, workspaceId });
    prisma.state.heads.get(ready.intentId).goalId = goalId;
    const legacyContract = engineeringIntentToGoalContractPayload(ready);
    prisma.state.goalVersions.set("legacy-linked-goal-version", {
      id: "legacy-linked-goal-version", goalId, organizationId, workspaceId, status: "ACTIVE", version: 1,
      contractPayload: legacyContract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(legacyContract, 1)).digest("hex"),
      contractSchemaVersion: 1,
    });
    seedExecutionTarget(prisma, ready.intentId, goalId, "legacy-linked-goal-version");
    const linked = await linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId });
    expect(linked.goal).toMatchObject({ linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION" });
    expect(prisma.state.audits.filter((event: any) => event.action === "ENGINEERING_INTENT_GOAL_LINKED")).toHaveLength(0);
  });

  it("rejects a V2 GoalVersion whose contract bytes do not match the ready Intent revision", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-v2-mismatch", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const goalId = randomUUID();
    prisma.state.goals.set(goalId, { id: goalId, organizationId, workspaceId });
    const mismatchedContract = engineeringIntentToGoalContractPayloadV2({ ...ready, desiredOutcome: "A different outcome." });
    prisma.state.goalVersions.set("mismatched-v2-goal-version", {
      id: "mismatched-v2-goal-version", goalId, organizationId, workspaceId, status: "ACTIVE", version: 1,
      contractPayload: mismatchedContract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(mismatchedContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex"),
      contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
    });
    await expect(linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId })).rejects.toThrow(/does not match/i);
  });

  it("requires and persists a qualifying decision before a ready Intent can change", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const next = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    prisma.state.audits.push({ id: "valid-new-evidence", organizationId, resourceId: ready.intentId, action: "ENGINEERING_EVIDENCE_RECORDED" });
    await expect(appendEngineeringIntentRevision(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: next, payloadDigest: engineeringIntentDigest(next) })).rejects.toThrow(/proposal decision/i);
    const appended = await appendEngineeringIntentRevision(prisma, actorUserId, {
      intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: next, payloadDigest: engineeringIntentDigest(next),
      proposalDecision: {
        baseRevision: 1, frozenScopeDigest: engineeringIntentDigest(ready), incomingSemanticIdentityDigest: "b".repeat(64), requestedDisposition: "REQUIRED_CHANGE",
        promotionBasis: "NEW_EVIDENCE", evidenceReferences: ["valid-new-evidence"], materiality: "MATERIAL",
      },
    });
    expect(appended.intent.revision).toBe(2);
    expect(appended.proposalDecision).toMatchObject({ disposition: "PROMOTE_REQUIRED_CHANGE", intentRevision: 2, proposalDigest: engineeringIntentDigest(next) });
    expect(prisma.state.decisions.size).toBe(1);
    expect(prisma.state.audits.some((event: any) => event.action === "ENGINEERING_PROPOSAL_DECISION_RECORDED")).toBe(true);
  });

  it("does not require a proposal decision for first-time draft admission to INTENT_READY", async () => {
    const prisma = store();
    const draft = payload();
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: draft, payloadDigest: engineeringIntentDigest(draft) });
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    const admitted = await appendEngineeringIntentRevision(prisma, actorUserId, { intentId: draft.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    expect(admitted.intent.state).toBe("INTENT_READY");
    expect(admitted.intent.frozenScopeDigest).toBe(engineeringIntentDigest(ready));
  });

  it("durably records non-promoting dispositions without allowing a revision", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const next = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    const nextDigest = engineeringIntentDigest(next);
    const decision = await recordEngineeringProposalDecision(prisma, actorUserId, {
      intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, proposalDigest: nextDigest,
      proposalDecision: { baseRevision: 1, frozenScopeDigest: engineeringIntentDigest(ready), incomingSemanticIdentityDigest: engineeringIntentDigest(ready) },
    });
    expect(decision.disposition).toBe("ECHO_NO_CHANGE");
    await expect(appendEngineeringIntentRevision(prisma, actorUserId, {
      intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: next, payloadDigest: nextDigest,
      proposalDecision: { baseRevision: 1, frozenScopeDigest: engineeringIntentDigest(ready), incomingSemanticIdentityDigest: engineeringIntentDigest(ready) },
    })).rejects.toThrow(/cannot authorize/i);
    expect(prisma.state.decisions.size).toBe(1);
    expect(prisma.state.heads.get(ready.intentId).currentRevision).toBe(1);
  });

  it("rejects stale decision replay and allows a new-evidence decision context", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const next = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    const scope = engineeringIntentDigest(ready);
    prisma.state.audits.push({ id: "valid-re-evaluation", organizationId, resourceId: ready.intentId, action: "ENGINEERING_EVIDENCE_RECORDED" });
    const first = await recordEngineeringProposalDecision(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, proposalDigest: engineeringIntentDigest(next), proposalDecision: { baseRevision: 1, frozenScopeDigest: scope, incomingSemanticIdentityDigest: "d".repeat(64) } });
    expect(first.disposition).toBe("KEEP_AS_DISCOVERY");
    const promoted = await recordEngineeringProposalDecision(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, proposalDigest: engineeringIntentDigest(next), proposalDecision: { baseRevision: 1, frozenScopeDigest: scope, incomingSemanticIdentityDigest: "e".repeat(64), promotionBasis: "NEW_EVIDENCE", evidenceReferences: ["valid-re-evaluation"], materiality: "MATERIAL" } });
    expect(promoted.disposition).toBe("PROMOTE_REQUIRED_CHANGE");
    expect(prisma.state.decisions.size).toBe(2);
    await appendEngineeringIntentRevision(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: next, payloadDigest: engineeringIntentDigest(next), proposalDecision: { baseRevision: 1, frozenScopeDigest: scope, incomingSemanticIdentityDigest: "e".repeat(64), promotionBasis: "NEW_EVIDENCE", evidenceReferences: ["valid-re-evaluation"], materiality: "MATERIAL" } });
    const third = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready-3", revisionNumber: 3, reason: "PM_INTENT_RESOLUTION_ERROR" } });
    await expect(appendEngineeringIntentRevision(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 2, payload: third, payloadDigest: engineeringIntentDigest(third), proposalDecision: { baseRevision: 1, frozenScopeDigest: scope, incomingSemanticIdentityDigest: "e".repeat(64), promotionBasis: "NEW_EVIDENCE", evidenceReferences: ["valid-re-evaluation"], materiality: "MATERIAL" } })).rejects.toThrow(/stale|current Intent revision/i);
  });

  it("rejects fabricated and cross-scope evidence references", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const base = { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, proposalDigest: "f".repeat(64) };
    const decision = { baseRevision: 1, frozenScopeDigest: engineeringIntentDigest(ready), incomingSemanticIdentityDigest: "e".repeat(64), promotionBasis: "NEW_EVIDENCE" as const, evidenceReferences: ["fabricated"], materiality: "MATERIAL" as const };
    await expect(recordEngineeringProposalDecision(prisma, actorUserId, { ...base, proposalDecision: decision })).rejects.toThrow(/evidence/i);
    prisma.state.audits.push({ id: "wrong-scope", organizationId: randomUUID(), resourceId: ready.intentId });
    await expect(recordEngineeringProposalDecision(prisma, actorUserId, { ...base, proposalDecision: { ...decision, evidenceReferences: ["wrong-scope"] } })).rejects.toThrow(/evidence/i);
  });

  it("requires the trusted event classification to match promotionBasis", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: engineeringIntentDigest(ready) });
    const scope = engineeringIntentDigest(ready);
    const events = [
      ["new", "ENGINEERING_EVIDENCE_RECORDED", "NEW_EVIDENCE"],
      ["gap", "ENGINEERING_ACCEPTANCE_GAP_RECORDED", "ACCEPTANCE_GAP"],
      ["risk", "ENGINEERING_MATERIAL_RISK_RECORDED", "MATERIAL_RISK"],
      ["contradiction", "ENGINEERING_MATERIAL_CONTRADICTION_RECORDED", "MATERIAL_CONTRADICTION"],
    ] as const;
    for (const [id, action, basis] of events) {
      prisma.state.audits.push({ id, organizationId, resourceId: ready.intentId, action });
      const result = await recordEngineeringProposalDecision(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, proposalDigest: createHash("sha256").update(basis + "-proposal").digest("hex"), proposalDecision: { baseRevision: 1, frozenScopeDigest: scope, incomingSemanticIdentityDigest: createHash("sha256").update(basis + "-semantic").digest("hex"), promotionBasis: basis, evidenceReferences: [id], materiality: "MATERIAL" } });
      expect(result.disposition).toBe("PROMOTE_REQUIRED_CHANGE");
    }
    await expect(recordEngineeringProposalDecision(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, proposalDigest: "a".repeat(64), proposalDecision: { baseRevision: 1, frozenScopeDigest: scope, incomingSemanticIdentityDigest: "b".repeat(64), promotionBasis: "ACCEPTANCE_GAP", evidenceReferences: ["new"], materiality: "MATERIAL" } })).rejects.toThrow(/evidence/i);
  });
});
