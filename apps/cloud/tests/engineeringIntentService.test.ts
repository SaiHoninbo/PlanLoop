import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, engineeringIntentDigest, engineeringIntentToGoalContractPayload, type EngineeringIntent } from "@planloop/shared-contracts";
import {
  appendEngineeringIntentRevision,
  createEngineeringIntent,
  linkEngineeringIntentGoal,
  projectPmBootstrap,
  readEngineeringIntent,
} from "../src/engineeringIntentService.js";

const organizationId = randomUUID();
const workspaceId = randomUUID();
const actorUserId = randomUUID();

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
  const state: any = { heads: new Map<string, any>(), revisions: new Map<string, any>(), audits: [] as any[], goals: new Map<string, any>(), goalVersions: new Map<string, any>() };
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
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    goalVersion: { findFirst: async ({ where }: any) => [...state.goalVersions.values()].find((version: any) => version.goalId === where.goalId && version.organizationId === where.organizationId && version.workspaceId === where.workspaceId && version.status === where.status) ?? null },
    auditEvent: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
  };
  return { state, $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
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
    const contract = engineeringIntentToGoalContractPayload(ready);
    prisma.state.goalVersions.set("goal-version-1", {
      id: "goal-version-1", goalId, organizationId, workspaceId, status: "ACTIVE", version: 1,
      contractPayload: contract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(contract, 1)).digest("hex"),
      contractSchemaVersion: 1,
    });
    const linked = await linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, goalId });
    expect(linked.goal).toMatchObject({ linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION" });
    const auditCount = prisma.state.audits.length;
    const relinked = await linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, goalId });
    expect(relinked.goal.linkedGoalId).toBe(goalId);
    expect(prisma.state.audits.length).toBe(auditCount);
    const contradictoryGoalId = randomUUID();
    prisma.state.goals.set(contradictoryGoalId, { id: contradictoryGoalId, organizationId, workspaceId });
    await expect(linkEngineeringIntentGoal(prisma, actorUserId, { intentId: ready.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, goalId: contradictoryGoalId })).rejects.toThrow(/different Goal/i);
  });
});
