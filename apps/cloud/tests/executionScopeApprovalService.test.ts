import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createSecretKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { engineeringIntentDigest, parseEngineeringIntent, readGoalContinuationSuccessorAuthorizationV1 } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { canonicalizeApprovedRelativePaths, canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest, freezeExecutionScope } from "../src/executionScopeApprovalService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const sessionId = "66666666-6666-4666-8666-666666666666";
const repositoryId = "77777777-7777-4777-8777-777777777777";
const actorUserId = "88888888-8888-4888-8888-888888888888";
const providerSecret = createSecretKey(Buffer.from("execution-scope-approval-test-secret-32"));

const provider: ProviderCandidate = {
  id: "scope-approval-provider",
  organizationId,
  normalizedIssuer: "https://identity.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://identity.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: providerSecret,
};

async function bearer(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, "authenticated-subject");
}

function makePersistence(change: (state: any) => void = () => {}) {
  const state: any = {
    organization: { id: organizationId, active: true },
    workspace: { id: workspaceId, organizationId, active: true },
    user: { id: actorUserId, active: true },
    membership: { id: "99999999-9999-4999-8999-999999999999", userId: actorUserId, workspaceId, status: "ACTIVE", role: "workspace_admin" },
    goal: { id: goalId, organizationId, workspaceId, status: "ACTIVE" },
    goalVersion: { id: goalVersionId, organizationId, workspaceId, goalId, version: 3, contractSchemaVersion: 2, status: "ACTIVE", contractPayload: { verificationPolicy: {} } },
    binding: { id: repositoryBindingId, organizationId, workspaceId, goalId, goalVersionId, goalVersion: 3, sessionId, repositoryId },
    session: { id: sessionId, organizationId, workspaceId, status: "ACTIVE", currentGoalRepoBindingId: repositoryBindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId },
    scopes: [] as any[],
    lockOrder: [] as string[],
  };
  change(state);
  const tx: any = {
    $queryRaw: async (query: TemplateStringsArray) => {
      const table = query.join("").match(/FROM\s+"([^"]+)"/u)?.[1];
      if (table) state.lockOrder.push(table);
      return [];
    },
    organization: { findUnique: async () => state.organization },
    workspace: { findUnique: async () => state.workspace },
    user: { findUnique: async () => state.user },
    membership: { findFirst: async () => state.membership },
    goal: { findUnique: async () => state.goal },
    goalVersion: { findUnique: async () => state.goalVersion },
    goalRepoBinding: { findUnique: async () => state.binding },
    controlSession: { findUnique: async () => state.session },
    engineeringExecutionJob: { findUnique: async ({ where }: any) => state.job?.id === where.id ? state.job : null },
    executionScopeApprovalVersion: {
      findFirst: async ({ where }: any) => {
        const matching = state.scopes.filter((row: any) => row.repositoryBindingId === where.repositoryBindingId && (!where.status || row.status === where.status));
        if (where.status) return matching[0] ?? null;
        return matching.sort((left: any, right: any) => right.scopeVersion - left.scopeVersion)[0] ?? null;
      },
      updateMany: async ({ where, data }: any) => {
        const row = state.scopes.find((value: any) => value.id === where.id && value.repositoryBindingId === where.repositoryBindingId && value.status === where.status);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      create: async ({ data }: any) => {
        const created = { ...data, createdAt: new Date(data.approvedAt) };
        state.scopes.push(created);
        return created;
      },
    },
  };
  return {
    state,
    prisma: { $transaction: async (callback: (tx: any) => unknown) => callback(tx) } as any,
  };
}

const validInput = {
  organizationId,
  workspaceId,
  goalId,
  goalVersionId,
  repositoryBindingId,
  approvedByUserId: actorUserId,
  planPayload: { objective: "fix login", steps: [{ id: "inspect", kind: "readonly" }] },
  allowedRelativePaths: ["tests/login.test.ts", "src\\login.ts", "src/login.ts"],
  approvedAt: new Date("2026-09-29T00:00:00.000Z"),
};

const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const intentId = "first-work";
const intentRevisionId = "first-work-revision";
const firstJobPlan = {
  schema: "planloop.execution-plan", version: 2, operationClass: "SOURCE_MUTATION",
  action: "Repair the login flow within the reviewed file",
};
function prepareFirstJob(state: any) {
  const payload = parseEngineeringIntent({
    kind: "planloop.engineering-intent", version: 1, intentId, state: "INTENT_READY",
    originalHumanIntentReference: "reviewed-work", problem: "A scope is needed for the first run.",
    desiredOutcome: "Authorize the exact claimed work.", currentReality: "The work is ready.",
    targetCapability: "Execution admission", engineeringDelta: "Verify the login flow.",
    requestedPaths: ["src/login.ts", "tests/login.test.ts"], nonGoals: [], acceptance: [{
      criterionId: "first-run", description: "The login flow is verified.", required: true,
      verification: { verifierId: "verifier", verifierVersion: "1", verifierPolicyVersion: "1",
        typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false },
    }],
    assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
    revisionIdentity: { revisionId: intentRevisionId, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  });
  const deviceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  state.session.projectRef = intentId;
  state.session.deviceId = deviceId;
  state.job = {
    id: jobId, organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId,
    intentId, intentRevisionId, targetDeviceId: deviceId, status: "CLAIMED", executionRunId: null,
    intent: { goalId, currentState: "INTENT_READY", currentRevision: 1 },
    intentRevision: { revisionNumber: 1, payloadDigest: engineeringIntentDigest(payload), payload },
  };
}

describe("ExecutionScopeApprovalVersion canonical contract", () => {
  it("normalizes separators, removes duplicates, and sorts approved paths", () => {
    expect(canonicalizeApprovedRelativePaths(["z/file.ts", "src\\login.ts", "src/login.ts", "a/file.ts"]))
      .toEqual(["a/file.ts", "src/login.ts", "z/file.ts"]);
  });

  it.each(["/etc/passwd", "../outside.ts", "src/../outside.ts", "./src/login.ts", "C:\\repo\\file.ts", "src//./file.ts", "bad\u0000path.ts"])(
    "rejects non-canonical or escaping path %j",
    (path) => expect(() => canonicalizeApprovedRelativePaths([path])).toThrow(),
  );

  it("canonicalizes plan object keys and produces a digest independent of insertion order", () => {
    const left = canonicalizeExecutionPlanPayload({ b: 2, a: { y: true, x: 1 } });
    const right = canonicalizeExecutionPlanPayload({ a: { x: 1, y: true }, b: 2 });
    expect(left.bytes).toBe(right.bytes);
    expect(executionPlanDigest(left.bytes)).toBe(executionPlanDigest(right.bytes));
  });

  it("binds the scope digest to Goal, RepoBinding, plan, version, and exact paths", () => {
    const base = {
      organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId,
      planVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      planDigest: "a".repeat(64), scopeVersion: 1, allowedRelativePaths: ["src/login.ts"],
    };
    const digest = executionScopeDigest(base);
    expect(executionScopeDigest({ ...base, goalId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })).not.toBe(digest);
    expect(executionScopeDigest({ ...base, repositoryBindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })).not.toBe(digest);
    expect(executionScopeDigest({ ...base, planDigest: "b".repeat(64) })).not.toBe(digest);
    expect(executionScopeDigest({ ...base, allowedRelativePaths: ["src/other.ts"] })).not.toBe(digest);
  });
});

describe("freezeExecutionScope", () => {
  it("freezes only the selected subset of the claimed Job and reuses an identical first approval", async () => {
    const persistence = makePersistence(prepareFirstJob);
    const approval = { ...validInput, firstExecutionJobId: jobId, allowedRelativePaths: ["src/login.ts"], planPayload: firstJobPlan };
    for (const outside of ["src/other.ts", "src", "src/login.ts/child.ts"]) {
      await expect(freezeExecutionScope(persistence.prisma, { ...approval, allowedRelativePaths: ["src/login.ts", outside] }))
        .rejects.toMatchObject({ code: "EXECUTION_SCOPE_JOB_PATHS_MISMATCH" });
    }
    await expect(freezeExecutionScope(persistence.prisma, { ...approval, allowedRelativePaths: [] }))
      .rejects.toMatchObject({ code: "EXECUTION_SCOPE_PATHS_INVALID" });
    await expect(freezeExecutionScope(persistence.prisma, { ...approval, planPayload: { executionClass: "WRITER" } }))
      .rejects.toMatchObject({ code: "EXECUTION_PLAN_V2_INVALID" });
    expect(persistence.state.scopes).toHaveLength(0);
    const first = await freezeExecutionScope(persistence.prisma, approval);
    expect(first.allowedRelativePaths).toEqual(["src/login.ts"]);
    await expect(freezeExecutionScope(persistence.prisma, approval)).resolves.toEqual(first);
    await expect(freezeExecutionScope(persistence.prisma, { ...approval, allowedRelativePaths: ["src/login.ts", "tests/login.test.ts"] }))
      .rejects.toMatchObject({ code: "EXECUTION_SCOPE_ALREADY_REVIEWED" });
    await expect(freezeExecutionScope(persistence.prisma, { ...approval, planPayload: { ...firstJobPlan, action: "Update the login checks" } }))
      .rejects.toMatchObject({ code: "EXECUTION_SCOPE_ALREADY_REVIEWED" });
    expect(persistence.state.scopes).toHaveLength(1);
    expect(persistence.state.scopes[0].status).toBe("ACTIVE");
  });

  it("refuses initial approval when the claimed Job no longer has the session's current revision", async () => {
    const persistence = makePersistence(prepareFirstJob);
    persistence.state.job.intent.currentRevision += 1;
    await expect(freezeExecutionScope(persistence.prisma, {
      ...validInput, firstExecutionJobId: jobId, allowedRelativePaths: ["src/login.ts"],
    })).rejects.toMatchObject({ code: "EXECUTION_SCOPE_JOB_NOT_CURRENT" });
    expect(persistence.state.scopes).toHaveLength(0);
  });

  it("persists the canonical plan and paths, then supersedes the prior active version", async () => {
    const persistence = makePersistence();
    const first = await freezeExecutionScope(persistence.prisma, validInput);
    const second = await freezeExecutionScope(persistence.prisma, { ...validInput, planPayload: { steps: [{ kind: "readonly", id: "inspect" }], objective: "fix login" } });

    expect(first).toMatchObject({
      organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId,
      approvedByUserId: actorUserId, scopeVersion: 1, status: "ACTIVE",
      allowedRelativePaths: ["src/login.ts", "tests/login.test.ts"],
    });
    expect(first.planPayload).toEqual({ objective: "fix login", steps: [{ id: "inspect", kind: "readonly" }] });
    expect(second.scopeVersion).toBe(2);
    expect(persistence.state.scopes.map((row: any) => row.status)).toEqual(["SUPERSEDED", "ACTIVE"]);
    expect(persistence.state.scopes.filter((row: any) => row.status === "ACTIVE")).toHaveLength(1);
  });

  it("keeps historical scope approvals continuation-disabled and binds an explicit opt-in to the exact immutable scope", async () => {
    const successorPolicy = {
      contractVersion: 1,
      mode: "SAME_GOAL_BOUNDED",
      expiresAt: "2026-12-01T00:00:00.000Z",
      maxSuccessorJobs: 8,
      allowedCapabilities: ["AUTO_REPAIR", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
    };
    const persistence = makePersistence(state => {
      state.goalVersion.contractPayload.verificationPolicy.successorExecutionV1 = successorPolicy;
    });
    const historical = await freezeExecutionScope(persistence.prisma, validInput);
    expect(readGoalContinuationSuccessorAuthorizationV1(historical.planPayload).mode).toBe("DISABLED");

    const approved = await freezeExecutionScope(persistence.prisma, {
      ...validInput,
      planPayload: { ...validInput.planPayload, successorExecutionV1: successorPolicy },
      allowedRelativePaths: ["src/login.ts"],
    });

    expect(readGoalContinuationSuccessorAuthorizationV1(approved.planPayload)).toEqual(successorPolicy);
    expect(approved).toMatchObject({ goalVersionId, repositoryBindingId, allowedRelativePaths: ["src/login.ts"], approvedByUserId: actorUserId });
    expect(approved.scopeDigest).not.toBe(historical.scopeDigest);
    expect(approved.planDigest).not.toBe(historical.planDigest);
  });

  it("rejects malformed continuation authorization before persisting a scope", async () => {
    const persistence = makePersistence();
    await expect(freezeExecutionScope(persistence.prisma, {
      ...validInput,
      planPayload: {
        ...validInput.planPayload,
        successorExecutionV1: {
          contractVersion: 1,
          mode: "SAME_GOAL_BOUNDED",
          expiresAt: "not-a-time",
          maxSuccessorJobs: 3,
          allowedCapabilities: ["LOCAL_SOURCE_WRITE"],
        },
      },
    })).rejects.toThrow();
    expect(persistence.state.scopes).toHaveLength(0);
  });

  it("does not retrofit successor authority onto a historical GoalVersion", async () => {
    const retroactivePolicy = {
      contractVersion: 1,
      mode: "SAME_GOAL_BOUNDED",
      expiresAt: "2026-12-01T00:00:00.000Z",
      maxSuccessorJobs: 8,
      allowedCapabilities: ["LOCAL_SOURCE_WRITE"],
    };
    const oldV2 = makePersistence();
    const requestedPlan = { ...validInput.planPayload, successorExecutionV1: retroactivePolicy };
    await expect(freezeExecutionScope(oldV2.prisma, { ...validInput, planPayload: requestedPlan }))
      .rejects.toMatchObject({ code: "SUCCESSOR_AUTHORIZATION_NOT_BOUND_TO_GOAL_VERSION" });

    const legacyV1 = makePersistence(state => {
      state.goalVersion.contractSchemaVersion = 1;
      state.goalVersion.contractPayload.verificationPolicy.successorExecutionV1 = retroactivePolicy;
    });
    await expect(freezeExecutionScope(legacyV1.prisma, {
      ...validInput,
      planPayload: requestedPlan,
    })).rejects.toMatchObject({ code: "SUCCESSOR_AUTHORIZATION_NOT_BOUND_TO_GOAL_VERSION" });
    expect(oldV2.state.scopes).toHaveLength(0);
    expect(legacyV1.state.scopes).toHaveLength(0);
  });

  it("locks authority rows in the shared organization, workspace, membership order", async () => {
    const persistence = makePersistence();
    await freezeExecutionScope(persistence.prisma, validInput);

    expect(persistence.state.lockOrder).toEqual([
      "Organization",
      "Workspace",
      "Membership",
      "Goal",
      "ControlSession",
      "GoalRepoBinding",
    ]);
  });

  it("rejects mismatched, inactive, or non-current authority inputs", async () => {
    const mismatched = makePersistence((state) => { state.binding.goalVersionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; });
    await expect(freezeExecutionScope(mismatched.prisma, validInput)).rejects.toMatchObject({ code: "REPOSITORY_BINDING_MISMATCH" });

    const inactive = makePersistence((state) => { state.goalVersion.status = "SUPERSEDED"; });
    await expect(freezeExecutionScope(inactive.prisma, validInput)).rejects.toMatchObject({ code: "GOAL_VERSION_NOT_ACTIVE" });

    const stale = makePersistence((state) => { state.session.currentGoalRepoBindingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; });
    await expect(freezeExecutionScope(stale.prisma, validInput)).rejects.toMatchObject({ code: "REPOSITORY_BINDING_NOT_CURRENT" });

    const unauthorized = makePersistence((state) => { state.membership.role = "workspace_member"; });
    await expect(freezeExecutionScope(unauthorized.prisma, validInput)).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
  });
});

describe("execution scope approval product route", () => {
  it("takes the approver only from Cloud-authenticated membership identity", async () => {
    const persistence = makePersistence(prepareFirstJob);
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: persistence.prisma,
      resolveMembership: async (identity) => {
        expect(identity.organizationId).toBe(organizationId);
        return { membershipActive: true, role: "workspace_admin", userId: actorUserId };
      },
    });
    const authorization = `Bearer ${await bearer()}`;
    const url = `/v1/goals/${goalId}/execution-scope-approvals`;
    const spoofedActor = await server.inject({
      method: "POST",
      url,
      headers: { authorization },
      payload: { workspaceId, goalVersionId, repositoryBindingId, planPayload: validInput.planPayload, allowedRelativePaths: ["src/login.ts"], approvedByUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    });
    expect(spoofedActor.statusCode).toBe(400);
    expect(persistence.state.scopes).toHaveLength(0);

    const response = await server.inject({
      method: "POST",
      url,
      headers: { authorization },
      payload: { workspaceId, goalVersionId, repositoryBindingId, firstExecutionJobId: jobId, planPayload: firstJobPlan, allowedRelativePaths: ["src/login.ts"] },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({ approvedByUserId: actorUserId, goalId, goalVersionId, repositoryBindingId, status: "ACTIVE" });
    expect(persistence.state.scopes[0].approvedByUserId).toBe(actorUserId);
    await server.close();
  });
});
