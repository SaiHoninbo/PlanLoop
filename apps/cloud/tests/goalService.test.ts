import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assertGoalIsResumable, createGoalSuccessor, getGoalLifecycle, terminalizeBlockedGoal } from "../src/goalService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
  repositoryId: "44444444-4444-4444-8444-444444444444",
  actorUserId: "55555555-5555-4555-8555-555555555555",
};

function fakePrisma(actorUserId = ids.actorUserId) {
  const state: any = {
    goal: { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: "provider-goal-a", status: "ACTIVE", runtimeDisposition: null, createdByUserId: actorUserId },
    disposition: null,
    succession: null,
    threads: new Map<string, any>(),
    goals: new Map<string, any>(),
    session: { id: "66666666-6666-4666-8666-666666666666", organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: "77777777-7777-4777-8777-777777777777", membershipId: "88888888-8888-4888-8888-888888888888", repositoryId: ids.repositoryId, activeGoalRef: "provider-goal-a", currentGoalRepoBindingId: "binding", currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId, status: "ACTIVE", authorityRevision: 2 },
    leaseExpiresAt: new Date(Date.now() + 60_000),
    audits: [],
    custody: null,
    custodyRevision: null,
  };
  state.goals.set(state.goal.id, state.goal);
  const tx: any = {
    $queryRaw: async () => [],
    $transaction: async (fn: any) => fn(tx),
    organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) },
    membership: { findFirst: async () => ({ id: "88888888-8888-4888-8888-888888888888", userId: actorUserId, status: "ACTIVE", role: "workspace_admin", workspaceId: ids.workspaceId }), findUnique: async () => ({ id: "88888888-8888-4888-8888-888888888888", userId: actorUserId, status: "ACTIVE", role: "workspace_admin", workspaceId: ids.workspaceId }) },
    controlSession: { findUnique: async () => state.session },
    device: { findUnique: async () => ({ id: "77777777-7777-4777-8777-777777777777", status: "ACTIVE", membershipId: "88888888-8888-4888-8888-888888888888", desktopLeaseExpiresAt: state.leaseExpiresAt }) },
    logicalRepository: { findUnique: async ({ where }: any) => where.id === ids.repositoryId ? ({ id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE" }) : null },
    goal: {
      findUnique: async ({ where }: any) => where.id ? state.goals.get(where.id) ?? null : [...state.goals.values()].find((goal) => goal.codexGoalId === where.codexGoalId) ?? null,
      create: async ({ data }: any) => { const goal = { ...data, runtimeDisposition: null }; state.goals.set(goal.id, goal); return goal; },
      update: async ({ data }: any) => { Object.assign(state.goal, data); return state.goal; },
    },
    goalRepoBinding: { findFirst: async ({ where }: any) => !where.repositoryId || where.repositoryId === ids.repositoryId ? ({ id: "binding", goalId: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryId: ids.repositoryId, legacyActiveGoalRef: "provider-goal-a", sessionId: state.session.id, authorityRevision: 2, inheritedHead: "head-a" }) : null },
    goalLifecycleDisposition: {
      findUnique: async () => state.disposition,
      create: async ({ data }: any) => { state.disposition = data; return data; },
    },
    goalSuccession: {
      findUnique: async () => state.succession,
      create: async ({ data }: any) => { state.succession = data; return data; },
    },
    goalGitCustody: {
      findFirst: async ({ where }: any) => state.custody && Object.entries(where).every(([key, value]) => state.custody[key] === value) ? state.custody : null,
      findUnique: async ({ where }: any) => state.custody?.id === where.id ? state.custody : null,
    },
    goalGitCustodyRevision: {
      findFirst: async ({ where }: any) => state.custodyRevision && Object.entries(where).every(([key, value]) => state.custodyRevision[key] === value) ? state.custodyRevision : null,
    },
    providerThreadBinding: {
      findUnique: async ({ where }: any) => where.providerThreadId
        ? state.threads.get(where.providerThreadId) ?? null
        : [...state.threads.values()].find((thread) => thread.providerGoalId === where.providerGoalId) ?? null,
      create: async ({ data }: any) => { state.threads.set(data.providerThreadId, data); return data; },
      update: async ({ where, data }: any) => { const row = state.threads.get(where.providerThreadId); Object.assign(row, data); return row; },
    },
    auditEvent: {
      create: async ({ data }: any) => { state.audits.push(data); return data; },
      findUnique: async ({ where }: any) => state.audits.find((event: any) => event.id === where.id) ?? null,
      findMany: async ({ where }: any) => state.audits.filter((event: any) =>
        (!where.organizationId || event.organizationId === where.organizationId)
        && (!where.resourceType || event.resourceType === where.resourceType)
        && (!where.resourceId || event.resourceId === where.resourceId)
        && (!where.action?.in || where.action.in.includes(event.action))),
    },
  };
  tx._state = state;
  return tx;
}

function custodyDigest(value: unknown): string {
  const stable = (item: unknown): string => {
    if (Array.isArray(item)) return `[${item.map(stable).join(",")}]`;
    if (item && typeof item === "object") return `{${Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`).join(",")}}`;
    return JSON.stringify(item);
  };
  return createHash("sha256").update(stable(value)).digest("hex");
}

function seedNoSourceCustody(prisma: any) {
  const evaluation = { mode: "NO_SOURCE_CHANGE", repositoryBindingId: ids.repositoryId, goalId: ids.goalId, goalVersionId: ids.goalId, explicitTerminalProof: true };
  const decision = { state: "WORKING", commitEligible: false, pushEligible: false, sourceCustodyClosed: false, retirementEligible: false, successorAdmission: "ALLOWED", reasons: ["NO_SOURCE_CHANGE_TERMINAL"] };
  const identityDigest = custodyDigest({ domain: "GOAL_GIT_CUSTODY_NO_SOURCE_CHANGE", mode: evaluation.mode, repositoryBindingId: evaluation.repositoryBindingId, goalId: evaluation.goalId, goalVersionId: evaluation.goalVersionId, explicitTerminalProof: true });
  const custodyId = "99999999-9999-4999-8999-999999999999";
  const revisionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const evaluationDigest = custodyDigest(evaluation);
  const decisionDigest = custodyDigest(decision);
  const requestDigest = custodyDigest({ evaluation, writerLeaseAuditEventId: null });
  const auditEventId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  prisma._state.custody = { id: custodyId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, repositoryId: ids.repositoryId, repositoryBindingId: ids.repositoryId, goalVersionId: ids.goalId, mode: "NO_SOURCE_CHANGE", custodyRevision: null, acceptedIdentity: null, identityDigest, currentRevision: 1, currentState: "WORKING", currentDecisionDigest: decisionDigest };
  prisma._state.custodyRevision = { id: revisionId, custodyId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, revision: 1, mode: "NO_SOURCE_CHANGE", identityDigest, evaluation, evaluationDigest, state: "WORKING", decision, decisionDigest, requestDigest, auditEventId, writerLeaseAuditEventId: null, recordedByUserId: null, observedAt: new Date(), createdAt: new Date() };
  prisma._state.audits.push({
    id: auditEventId,
    organizationId: ids.organizationId,
    resourceType: "GOAL_GIT_CUSTODY",
    resourceId: custodyId,
    action: "GOAL_GIT_CUSTODY_REVISION_RECORDED",
    actorUserId: null,
    metadata: { custodyId, goalId: ids.goalId, mode: "NO_SOURCE_CHANGE", revision: 1, identityDigest, state: "WORKING", decisionDigest, evaluationDigest, requestDigest, writerLeaseAuditEventId: null },
  });
  return { goalGitCustodyId: custodyId, goalGitCustodyRevision: 1, goalGitCustodyIdentityDigest: identityDigest };
}

const terminalInput = {
  workspaceId: ids.workspaceId,
  sessionId: "66666666-6666-4666-8666-666666666666",
  deviceId: "77777777-7777-4777-8777-777777777777",
  membershipId: "88888888-8888-4888-8888-888888888888",
  repositoryId: ids.repositoryId,
  expectedAuthorityRevision: 2,
  expectedHead: "head-a",
  providerGoalId: "provider-goal-a",
  providerThreadId: "provider-thread-a",
  providerState: "BLOCKED" as const,
  reason: "provider policy blocker",
  idempotencyKey: "terminal-once",
};

describe("getGoalLifecycle", () => {
  it("returns the current canonical Cloud Goal status instead of only its Intent link", async () => {
    const prisma: any = fakePrisma();
    const active = await getGoalLifecycle(prisma, ids.goalId, ids.workspaceId);
    expect(active.goalId).toBe(ids.goalId);
    expect(active.workspaceId).toBe(ids.workspaceId);
    expect(active.goalStatus).toBe("ACTIVE");

    prisma._state.goal.status = "CLOSED_PASS";
    const closed = await getGoalLifecycle(prisma, ids.goalId, ids.workspaceId);
    expect(closed.goalStatus).toBe("CLOSED_PASS");
  });

  it("rejects an unsupported persisted Goal status in the authoritative readback", async () => {
    const prisma: any = fakePrisma();
    prisma._state.goal.status = "PAUSED";
    await expect(getGoalLifecycle(prisma, ids.goalId, ids.workspaceId)).rejects.toThrow(/unsupported Goal lifecycle status/);
  });
});

function legacyRequestDigest(value: Record<string, unknown>): string {
  const serialized = `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => `${JSON.stringify(key)}:${JSON.stringify(item)}`).join(",")}}`;
  return createHash("sha256").update(serialized).digest("hex");
}

describe("Goal runtime lifecycle", () => {
  it("records BLOCKED_MATERIAL and fences the provider thread", async () => {
    const prisma = fakePrisma();
    const result = await terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, terminalInput);
    expect(result.planloopDisposition).toBe("BLOCKED_MATERIAL");
    expect(result.providerState).toBe("BLOCKED");
    expect(result.goalStatus).toBe("BLOCKED");
    expect(result.providerThreadReusable).toBe(false);
    expect(result.terminalIdempotencyKey).toBe("terminal-once");
    expect(() => assertGoalIsResumable({ status: "BLOCKED", runtimeDisposition: "BLOCKED_MATERIAL" })).toThrowError(/terminal/);
  });

  it("makes duplicate terminalization idempotent and refuses a false COMPLETE", async () => {
    const prisma = fakePrisma();
    const first = await terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, terminalInput);
    const duplicate = await terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, terminalInput);
    expect(duplicate.terminalAt).toBe(first.terminalAt);
    await expect(terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, { ...terminalInput, reason: "changed payload" })).rejects.toMatchObject({ code: "GOAL_IDEMPOTENCY_CONFLICT" });
    await expect(terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, { ...terminalInput, providerState: "COMPLETE" })).rejects.toThrow();
  });

  it("replays a legacy bound disposition after the default mode is materialized", async () => {
    const prisma: any = fakePrisma();
    const first = await terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, terminalInput);
    prisma._state.disposition.requestDigest = legacyRequestDigest(terminalInput);
    const replay = await terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, terminalInput);
    expect(replay.terminalIdempotencyKey).toBe(first.terminalIdempotencyKey);
  });

  it("fails closed for stale authority, expired lease, wrong repository, and unauthorized actor", async () => {
    await expect(terminalizeBlockedGoal(fakePrisma(), ids.actorUserId, ids.goalId, { ...terminalInput, expectedAuthorityRevision: 3 })).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
    const expired = fakePrisma();
    expired._state.leaseExpiresAt = new Date(Date.now() - 1);
    await expect(terminalizeBlockedGoal(expired, ids.actorUserId, ids.goalId, terminalInput)).rejects.toMatchObject({ code: "DESKTOP_LEASE_REQUIRED" });
    await expect(terminalizeBlockedGoal(fakePrisma(), ids.actorUserId, ids.goalId, { ...terminalInput, repositoryId: "99999999-9999-4999-8999-999999999999" })).rejects.toMatchObject({ code: "GOAL_REPOSITORY_BINDING_REQUIRED" });
    await expect(terminalizeBlockedGoal(fakePrisma("99999999-9999-4999-8999-999999999999"), ids.actorUserId, ids.goalId, terminalInput)).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
  });

  it("creates exactly one distinct successor and rejects thread reuse", async () => {
    const prisma = fakePrisma();
    await terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, terminalInput);
    const successorInput = { workspaceId: ids.workspaceId, predecessorProviderGoalId: "provider-goal-a", predecessorProviderThreadId: "provider-thread-a", successorProviderGoalId: "provider-goal-b", successorProviderThreadId: "provider-thread-b", successorProviderState: "ACTIVE" as const, ...seedNoSourceCustody(prisma), reason: "new provider thread", idempotencyKey: "successor-once" };
    const result = await createGoalSuccessor(prisma, ids.actorUserId, ids.goalId, successorInput);
    expect(result.successorProviderGoalId).toBe("provider-goal-b");
    const duplicate = await createGoalSuccessor(prisma, ids.actorUserId, ids.goalId, successorInput);
    expect(duplicate.successorGoalId).toBe(result.successorGoalId);
    await expect(createGoalSuccessor(prisma, ids.actorUserId, ids.goalId, { ...successorInput, successorProviderThreadId: "provider-thread-a", idempotencyKey: "successor-two" })).rejects.toThrow();
  });

  it("supports explicit pre-binding recovery without manufacturing repository custody", async () => {
    const prisma: any = fakePrisma();
    const state = prisma._state;
    state.session.currentGoalRepoBindingId = null;
    state.session.currentGoalRepoBindingOrganizationId = null;
    state.session.currentGoalRepoBindingWorkspaceId = null;
    state.session.repositoryId = ids.repositoryId;
    state.session.activeGoalRef = null;
    prisma.goalRepoBinding.findFirst = async () => null;
    prisma.membershipRepositoryAssignment = {
      findUnique: async () => ({ organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: state.session.membershipId, repositoryId: ids.repositoryId }),
    };
    const result = await terminalizeBlockedGoal(prisma, ids.actorUserId, ids.goalId, {
      ...terminalInput,
      expectedHead: "unverified-head",
      terminalizationMode: "ADMINISTRATIVE_PRE_BINDING_RECOVERY",
      idempotencyKey: "pre-binding-terminal-once",
    });
    expect(result.planloopDisposition).toBe("BLOCKED_MATERIAL");
    expect(result.providerThreadReusable).toBe(false);
    expect(prisma._state.goalRepoBinding).toBeUndefined();
    const custodyAssertion = seedNoSourceCustody(prisma);
    const successor = await createGoalSuccessor(prisma, ids.actorUserId, ids.goalId, {
      workspaceId: ids.workspaceId,
      predecessorProviderGoalId: "provider-goal-a",
      predecessorProviderThreadId: "provider-thread-a",
      successorProviderGoalId: "provider-goal-pre-binding-successor",
      successorProviderThreadId: "provider-thread-pre-binding-successor",
      successorProviderState: "ACTIVE",
      ...custodyAssertion,
      reason: "continue from administrative recovery",
      idempotencyKey: "pre-binding-successor-once",
    });
    expect(successor.successorProviderGoalId).toBe("provider-goal-pre-binding-successor");
  });

  it("fails closed when pre-binding recovery is attempted after binding or without assignment", async () => {
    const bound = fakePrisma();
    await expect(terminalizeBlockedGoal(bound, ids.actorUserId, ids.goalId, { ...terminalInput, terminalizationMode: "ADMINISTRATIVE_PRE_BINDING_RECOVERY" })).rejects.toMatchObject({ code: "GOAL_REPOSITORY_BINDING_ALREADY_EXISTS" });
    const unassigned: any = fakePrisma();
    unassigned._state.session.currentGoalRepoBindingId = null;
    unassigned._state.session.currentGoalRepoBindingOrganizationId = null;
    unassigned._state.session.currentGoalRepoBindingWorkspaceId = null;
    unassigned._state.session.repositoryId = ids.repositoryId;
    unassigned._state.session.activeGoalRef = null;
    unassigned.goalRepoBinding.findFirst = async () => null;
    unassigned.membershipRepositoryAssignment = { findUnique: async () => null };
    await expect(terminalizeBlockedGoal(unassigned, ids.actorUserId, ids.goalId, { ...terminalInput, terminalizationMode: "ADMINISTRATIVE_PRE_BINDING_RECOVERY" })).rejects.toMatchObject({ code: "REPOSITORY_ASSIGNMENT_REQUIRED" });

    const historicalBinding: any = fakePrisma();
    historicalBinding._state.session.currentGoalRepoBindingId = null;
    historicalBinding._state.session.currentGoalRepoBindingOrganizationId = null;
    historicalBinding._state.session.currentGoalRepoBindingWorkspaceId = null;
    historicalBinding._state.session.repositoryId = ids.repositoryId;
    historicalBinding._state.session.activeGoalRef = null;
    historicalBinding.goalRepoBinding.findFirst = async ({ where }: any) => where.repositoryId ? null : ({ id: "historical-binding", goalId: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryId: "99999999-9999-4999-8999-999999999999" });
    historicalBinding.membershipRepositoryAssignment = { findUnique: async () => ({ organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: historicalBinding._state.session.membershipId, repositoryId: ids.repositoryId }) };
    await expect(terminalizeBlockedGoal(historicalBinding, ids.actorUserId, ids.goalId, { ...terminalInput, terminalizationMode: "ADMINISTRATIVE_PRE_BINDING_RECOVERY" })).rejects.toMatchObject({ code: "GOAL_REPOSITORY_BINDING_ALREADY_EXISTS" });
  });
});
