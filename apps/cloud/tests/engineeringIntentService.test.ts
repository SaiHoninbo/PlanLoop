import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalGoalVersionBytes,
  CANDIDATE_INTEGRITY_SCOPE_V1,
  CANDIDATE_INTEGRITY_VERIFIER_V1,
  createGoalContinuationSuccessorIntentV3,
  createGoalContinuationSuccessorLineageV1,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayload,
  engineeringIntentToGoalContractPayloadV2,
  ENGINEERING_INTENT_VERSION_V3,
  goalContinuationSuccessorAuthorizationDigestV1,
  GOAL_CONTRACT_SCHEMA_VERSION_V2,
  parseEngineeringIntentV2,
  parseEngineeringIntentV3,
  projectGoalV2ExecutableVerification,
  type EngineeringIntent,
} from "@planloop/shared-contracts";
import {
  assertExistingGoalContinuationSuccessorContentV1,
  goalVersionV2IntentProjectionDigest,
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
  prisma.state.goals.get(goalId).codexGoalId = `provider-${goalId}`;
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
  it("rejects caller-authored successor lineage before persistence", async () => {
    const rootV2 = parseEngineeringIntentV2({
      ...payload({ state: "INTENT_READY" }),
      version: 2,
      semanticRequirements: [{ semanticId: "goal.invariant", statement: "The authorized Goal remains unchanged.", semanticClass: "INVARIANT", closureBlocking: true }],
    });
    const successorExecutionV1 = {
      contractVersion: 1 as const,
      mode: "SAME_GOAL_BOUNDED" as const,
      expiresAt: "2026-12-01T00:00:00.000Z",
      maxSuccessorJobs: 2,
      allowedCapabilities: ["LOCAL_SOURCE_WRITE"],
    };
    const root = parseEngineeringIntentV3({ ...rootV2, version: ENGINEERING_INTENT_VERSION_V3, successorExecutionV1 });
    const lineage = createGoalContinuationSuccessorLineageV1({
      rootIntentId: root.intentId,
      rootIntentRevisionId: root.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(root),
      predecessorJobId: randomUUID(),
      predecessorRunId: randomUUID(),
      predecessorTerminalProofDigest: "b".repeat(64),
      goalId: randomUUID(),
      goalVersionId: randomUUID(),
      goalVersionDigest: "c".repeat(64),
      repositoryId: randomUUID(),
      repositoryBindingId: randomUUID(),
      authorityRevision: 1,
      executionScopeApprovalId: randomUUID(),
      scopeDigest: "d".repeat(64),
      authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(successorExecutionV1),
      sourceGraphDigest: "a".repeat(64),
      dispatchPlan: [{ laneId: "writer:goal", mode: "WRITER", strategyId: "strategy:writer", dependencies: [], scope: ["apps"], requiredCapabilities: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"], materialGate: false }],
    });
    const successor = createGoalContinuationSuccessorIntentV3(root, lineage);
    await expect(createEngineeringIntent({} as any, actorUserId, {
      organizationId,
      workspaceId,
      payload: successor,
      payloadDigest: engineeringIntentDigest(successor),
    })).rejects.toMatchObject({ code: "SUCCESSOR_INTENT_CLOUD_AUTHORED_ONLY" });
  });

  it("reuses only exact successor dispatch content for a stable idempotency key", () => {
    const rootV2 = parseEngineeringIntentV2({
      ...payload({ state: "INTENT_READY" }),
      version: 2,
      semanticRequirements: [{ semanticId: "goal.invariant", statement: "The authorized Goal remains unchanged.", semanticClass: "INVARIANT", closureBlocking: true }],
    });
    const successorExecutionV1 = {
      contractVersion: 1 as const,
      mode: "SAME_GOAL_BOUNDED" as const,
      expiresAt: "2026-12-01T00:00:00.000Z",
      maxSuccessorJobs: 4,
      allowedCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
    };
    const root = parseEngineeringIntentV3({ ...rootV2, version: ENGINEERING_INTENT_VERSION_V3, successorExecutionV1 });
    const common = {
      rootIntentId: root.intentId,
      rootIntentRevisionId: root.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(root),
      predecessorJobId: randomUUID(),
      predecessorRunId: randomUUID(),
      predecessorTerminalProofDigest: "b".repeat(64),
      goalId: randomUUID(),
      goalVersionId: randomUUID(),
      goalVersionDigest: "c".repeat(64),
      repositoryId: randomUUID(),
      repositoryBindingId: randomUUID(),
      authorityRevision: 1,
      executionScopeApprovalId: randomUUID(),
      scopeDigest: "d".repeat(64),
      authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(successorExecutionV1),
      sourceGraphDigest: "a".repeat(64),
    };
    const firstLineage = createGoalContinuationSuccessorLineageV1({
      ...common,
      dispatchPlan: [{ laneId: "writer:goal", mode: "WRITER", strategyId: "strategy:writer", dependencies: [], scope: ["apps/cloud/src"], requiredCapabilities: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"], materialGate: false }],
    });
    const changedPlanLineage = createGoalContinuationSuccessorLineageV1({
      ...common,
      dispatchPlan: [{ laneId: "verify:goal", mode: "VERIFIER", strategyId: "strategy:verify", dependencies: [], scope: ["apps/cloud/src"], requiredCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER"], materialGate: false }],
    });
    const persistedPayload = createGoalContinuationSuccessorIntentV3(root, firstLineage);
    const exactRetry = createGoalContinuationSuccessorIntentV3(root, firstLineage);
    const changedDispatch = createGoalContinuationSuccessorIntentV3(root, changedPlanLineage);

    expect(changedDispatch.intentId).toBe(persistedPayload.intentId);
    expect(() => assertExistingGoalContinuationSuccessorContentV1(persistedPayload, exactRetry)).not.toThrow();
    expect(() => assertExistingGoalContinuationSuccessorContentV1(persistedPayload, changedDispatch))
      .toThrow(expect.objectContaining({ code: "SUCCESSOR_INTENT_IDENTITY_CONFLICT" }));
  });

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

  it.each(["generic", "candidate integrity"])("re-derives the linked V2 GoalVersion digest with %s evidence", async verificationMode => {
    const prisma = store();
    const candidateIntegrity = verificationMode === "candidate integrity";
    const candidateCriterion = {
      criterionId: "candidate-integrity",
      description: "Verify the bytes of the exact candidate in the approved runtime.",
      required: true,
      verification: {
        ...CANDIDATE_INTEGRITY_VERIFIER_V1, typedParameters: { timeoutMs: 60_000 },
        expectedResult: { status: "PASS" }, freeFormCommand: false,
      },
    };
    const readyV2 = parseEngineeringIntentV2({
      ...payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-v2-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } }),
      version: 2,
      ...(candidateIntegrity ? { candidateIntegrityCriterionId: candidateCriterion.criterionId, acceptance: [candidateCriterion] } : {}),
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
    if (candidateIntegrity) {
      expect(projectGoalV2ExecutableVerification(contract)?.proofObligationBindings).toEqual([{
        obligationId: "candidate-integrity:proof", claimId: "candidate-integrity", semanticScope: CANDIDATE_INTEGRITY_SCOPE_V1,
      }]);
    }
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
    expect(readback.goal.linkedGoalId).toBe(goalId);
  });

  it("appends an additive V1-to-V2 Intent revision through the same JSON ledger", async () => {
    const prisma = store();
    const first = payload();
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: first, payloadDigest: engineeringIntentDigest(first) });
    const upgraded = parseEngineeringIntentV2({
      ...payload({ revisionIdentity: { revisionId: "revision-2-v2-upgrade", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" } }),
      version: 2,
      semanticRequirements: [{ semanticId: "revision.v2-semantic", statement: "The revision carries stable product semantics.", semanticClass: "INVARIANT", closureBlocking: true }],
    });
    const appended = await appendEngineeringIntentRevision(prisma, actorUserId, {
      intentId: first.intentId, organizationId, workspaceId, expectedCurrentRevision: 1,
      payload: upgraded, payloadDigest: engineeringIntentDigest(upgraded),
    });
    expect(appended.intent.revision).toBe(2);
    expect(appended.intent.payload).toEqual(upgraded);
    expect(prisma.state.revisions.get(`${first.intentId}:2`).payload.version).toBe(2);
    expect((await readEngineeringIntent(prisma, first.intentId, organizationId, workspaceId)).intent.payload).toEqual(upgraded);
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

  it("records a linked proposal without changing the pinned Goal or Job revision", async () => {
    const prisma = store();
    const ready = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-ready", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
    const digest = engineeringIntentDigest(ready);
    await createEngineeringIntent(prisma, actorUserId, { organizationId, workspaceId, payload: ready, payloadDigest: digest });
    const goalId = randomUUID();
    prisma.state.goals.set(goalId, { id: goalId, organizationId, workspaceId });
    const contract = engineeringIntentToGoalContractPayloadV2(ready);
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
    prisma.state.goalVersions.set("goal-version-pinned", {
      id: "goal-version-pinned", goalId, organizationId, workspaceId, status: "ACTIVE", version: 1,
      contractPayload: contract, contractDigest, contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
    });
    seedExecutionTarget(prisma, ready.intentId, goalId, "goal-version-pinned");
    await linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, actorMembershipId, expectedCurrentRevision: 1, goalId });
    const job = structuredClone(prisma.state.executionJobs.get(ready.intentId));
    const next = payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "revision-proposed", revisionNumber: 2, reason: "VERIFICATION_GAP" } });
    prisma.state.audits.push({ id: "linked-evidence", organizationId, resourceId: ready.intentId, action: "ENGINEERING_EVIDENCE_RECORDED" });
    const decisionInput = {
      baseRevision: 1, frozenScopeDigest: digest, incomingSemanticIdentityDigest: "e".repeat(64),
      promotionBasis: "NEW_EVIDENCE" as const, evidenceReferences: ["linked-evidence"], materiality: "MATERIAL" as const,
    };
    const decision = await recordEngineeringProposalDecision(prisma, actorUserId, {
      intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1,
      proposalDigest: engineeringIntentDigest(next), proposalDecision: decisionInput,
    });
    expect(decision.disposition).toBe("PROMOTE_REQUIRED_CHANGE");
    await expect(appendEngineeringIntentRevision(prisma, actorUserId, {
      intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1,
      payload: next, payloadDigest: engineeringIntentDigest(next), proposalDecision: decisionInput,
    })).rejects.toMatchObject({ code: "INTENT_LINKED_REVISION_IMMUTABLE" });
    const readback = await readEngineeringIntent(prisma, ready.intentId, organizationId, workspaceId);
    expect(readback.intent).toMatchObject({ revision: 1, revisionId: "revision-ready", payloadDigest: digest, payload: ready });
    expect(readback.goal.linkedGoalId).toBe(goalId);
    expect(prisma.state.goalVersions.get("goal-version-pinned")).toMatchObject({ contractDigest, contractPayload: contract });
    expect(prisma.state.executionJobs.get(ready.intentId)).toEqual(job);
    expect(prisma.state.revisions.has(`${ready.intentId}:2`)).toBe(false);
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


describe("GoalVersion V2 governance extension projection", () => {
  it("projects only explicit predecessor-anchor and orphan-policy fields for Intent comparison", () => {
    const ready = parseEngineeringIntentV2({
      ...payload({ state: "INTENT_READY", revisionIdentity: { revisionId: "projection-revision", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } }),
      version: 2,
      semanticRequirements: [{ semanticId: "projection.scope", statement: "Preserve the root product contract.", semanticClass: "INVARIANT", closureBlocking: true }],
    });
    const expected = engineeringIntentToGoalContractPayloadV2(ready);
    const anchor = { kind: "SAME_GOAL_PREDECESSOR_ANCHOR", version: 1, predecessorGoalVersionId: randomUUID(),
      predecessorGoalRepoBindingId: randomUUID(), custodyId: randomUUID(), revision: 3, identityDigest: "a".repeat(64) };
    const orphanContinuationV2 = { contractVersion: 2, mode: "SAME_GOAL_ORPHAN_DISPOSITION", expiresAt: "2099-01-01T00:00:00.000Z",
      maxSuccessorJobs: 1, allowedCapabilities: ["LOCAL_SOURCE_WRITE"] };
    const targetContract = { ...expected, verificationPolicy: { ...expected.verificationPolicy, predecessorAnchor: anchor, orphanContinuationV2 } };
    const expectedDigest = createHash("sha256").update(canonicalGoalVersionBytes(expected, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
    expect(goalVersionV2IntentProjectionDigest(targetContract)).toBe(expectedDigest);
    expect(goalVersionV2IntentProjectionDigest({ ...targetContract, objective: "changed product contract" })).not.toBe(expectedDigest);
    expect(goalVersionV2IntentProjectionDigest({ ...expected, verificationPolicy: { ...expected.verificationPolicy, predecessorAnchor: anchor } })).toBeNull();
  });
});
