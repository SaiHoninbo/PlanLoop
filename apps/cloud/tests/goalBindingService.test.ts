import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, type GoalContractPayload } from "@planloop/shared-contracts";
import { getAuthoritativeGoalRepoBindingReadback, getRepositoryExecutionReadback, isGoalAuthorityRole } from "../src/goalBindingService.js";

describe("authoritative GoalRepoBinding readback", () => {
  const sessionId = "66666666-6666-4666-8666-666666666666";
  const minimalPrisma = (session: any) => ({ $transaction: async (callback: (tx: any) => unknown) => callback({ controlSession: { findUnique: async () => session } }) }) as any;
  it("accepts only workspace owner/admin roles", () => {
    expect(isGoalAuthorityRole("workspace_owner")).toBe(true);
    expect(isGoalAuthorityRole("workspace_admin")).toBe(true);
    expect(isGoalAuthorityRole("admin")).toBe(false);
  });

  it("returns a redacted, internally consistent chain", async () => {
    const ids = { organizationId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222", goalId: "33333333-3333-4333-8333-333333333333", goalVersionId: "44444444-4444-4444-8444-444444444444", bindingId: "55555555-5555-4555-8555-555555555555", sessionId: "66666666-6666-4666-8666-666666666666", repositoryId: "77777777-7777-4777-8777-777777777777", membershipId: "88888888-8888-4888-8888-888888888888", deviceId: "99999999-9999-4999-8999-999999999999" };
    const payload: GoalContractPayload = { objective: "bridge", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const digest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
    const binding = { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: ids.repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "a".repeat(64), authorityRevision: 4, boundAt: new Date("2026-09-03T08:00:00.000Z") };
    const session = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId, membershipId: ids.membershipId, repositoryId: ids.repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: ids.bindingId, currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId, authorityRevision: 4, status: "ACTIVE", currentGoalRepoBinding: binding };
    const tx = { controlSession: { findUnique: async () => session }, organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) }, workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) }, logicalRepository: { findUnique: async () => ({ id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) }, goal: { findUnique: async () => ({ id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null }) }, goalVersion: { findUnique: async () => ({ id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest: digest, contractSchemaVersion: 1 }) }, goalLifecycleDisposition: { findUnique: async () => null }, providerThreadBinding: { findFirst: async () => ({ organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, providerGoalId: "provider-goal", providerThreadId: "provider-thread-1", reusable: true, terminalDisposition: null, terminalAt: null }) }, membership: { findUnique: async () => ({ id: ids.membershipId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_owner" }) }, device: { findUnique: async () => ({ id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE" }) } };
    const prisma = { $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx) } as any;
    const result = await getAuthoritativeGoalRepoBindingReadback(prisma, ids.sessionId);
    expect(result.authority).toBe("CLOUD_AUTHORITATIVE");
    expect(result.binding).not.toHaveProperty("boundByUserId");
    expect(result.goalVersion.contractDigest).toBe(digest);
    expect(result.providerThread).toEqual({ providerGoalId: "provider-goal", providerThreadId: "provider-thread-1", reusable: true, executionState: "BOUND_NOT_PROVEN", objective: null, observedAt: null, expiresAt: null, terminalDisposition: null, terminalAt: null });
  });

  it("fails closed for inactive sessions and missing or stale current pointers", async () => {
    await expect(getAuthoritativeGoalRepoBindingReadback(minimalPrisma({ id: sessionId, status: "CLOSED" }), sessionId)).rejects.toMatchObject({ code: "SESSION_NOT_ACTIVE" });
    await expect(getAuthoritativeGoalRepoBindingReadback(minimalPrisma({ id: sessionId, status: "ACTIVE", currentGoalRepoBinding: null }), sessionId)).rejects.toMatchObject({ code: "GOAL_REPO_BINDING_NOT_FOUND" });
    await expect(getAuthoritativeGoalRepoBindingReadback(minimalPrisma({ id: sessionId, status: "ACTIVE", currentGoalRepoBindingId: "binding", currentGoalRepoBinding: { id: "other" } }), sessionId)).rejects.toMatchObject({ code: "GOAL_REPO_BINDING_NOT_FOUND" });
  });

  it("fails closed across authority consistency guards", async () => {
    const ids = { organizationId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222", goalId: "33333333-3333-4333-8333-333333333333", goalVersionId: "44444444-4444-4444-8444-444444444444", bindingId: "55555555-5555-4555-8555-555555555555", sessionId, repositoryId: "77777777-7777-4777-8777-777777777777", membershipId: "88888888-8888-4888-8888-888888888888", deviceId: "99999999-9999-4999-8999-999999999999" };
    const payload: GoalContractPayload = { objective: "x", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const digest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
    const binding: any = { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: ids.repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "a".repeat(64), authorityRevision: 4, boundAt: new Date() };
    const base: any = { session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId, membershipId: ids.membershipId, repositoryId: ids.repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: ids.bindingId, currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId, authorityRevision: 4, status: "ACTIVE", currentGoalRepoBinding: binding }, organization: { id: ids.organizationId, active: true }, workspace: { id: ids.workspaceId, organizationId: ids.organizationId, active: true }, repository: { id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }, goal: { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null }, goalVersion: { id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest: digest, contractSchemaVersion: 1 }, membership: { id: ids.membershipId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_admin" }, device: { id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE" } };
    const makePrisma = (change: (state: any) => void) => { const state = structuredClone(base); state.session.currentGoalRepoBinding = { ...binding }; change(state); const tx = { controlSession: { findUnique: async () => state.session }, organization: { findUnique: async () => state.organization }, workspace: { findUnique: async () => state.workspace }, logicalRepository: { findUnique: async () => state.repository }, goal: { findUnique: async () => state.goal }, goalVersion: { findUnique: async () => state.goalVersion }, goalLifecycleDisposition: { findUnique: async () => null }, membership: { findUnique: async () => state.membership }, device: { findUnique: async () => state.device } }; return { $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any; };
    const cases: Array<[string, (state: any) => void]> = [["revision", (s) => { s.session.authorityRevision = 3; }], ["repository", (s) => { s.repository.status = "INACTIVE"; }], ["remote", (s) => { s.repository.normalizedRemoteIdentity = "https://other.example/repo.git"; }], ["membership", (s) => { s.membership.status = "SUSPENDED"; }], ["device", (s) => { s.device.status = "INACTIVE"; }], ["goal version", (s) => { s.goalVersion.status = "DRAFT"; }], ["digest", (s) => { s.goalVersion.contractDigest = "b".repeat(64); }], ["malformed timestamp", (s) => { s.session.currentGoalRepoBinding.boundAt = "not-a-date"; }]];
    for (const [, change] of cases) await expect(getAuthoritativeGoalRepoBindingReadback(makePrisma(change), ids.sessionId)).rejects.toMatchObject({ code: expect.stringMatching(/STALE_AUTHORITY_REVISION|REPOSITORY_BINDING_MISMATCH/) });
  });
});

describe("Repo-wide execution readback", () => {
  it("composes distinct Goal executions, rejects foreign scope, and classifies freshness/terminal precedence", async () => {
    const now = Date.now();
    const scope = { organizationId: "org-1", workspaceId: "workspace-1", repositoryId: "repo-1" };
    const bindings = [
      { id: "binding-a", ...scope, sessionId: "session-a", goalVersionId: "version-a", goalVersion: 1, goalId: "goal-a", legacyActiveGoalRef: "provider-goal-a", goal: { codexGoalId: "provider-goal-a" } },
      { id: "binding-b", ...scope, sessionId: "session-b", goalVersionId: "version-b", goalVersion: 1, goalId: "goal-b", legacyActiveGoalRef: "provider-goal-b", goal: { codexGoalId: "provider-goal-b" } },
      { id: "binding-foreign", organizationId: "other-org", workspaceId: scope.workspaceId, repositoryId: scope.repositoryId, goalId: "goal-x", legacyActiveGoalRef: "provider-goal-x", goal: { codexGoalId: "provider-goal-x" } },
    ];
    const threadA = { id: "thread-binding-a", organizationId: scope.organizationId, workspaceId: scope.workspaceId, goalId: "goal-a", providerGoalId: "provider-goal-a", providerThreadId: "thread-a", reusable: true, terminalDisposition: null, terminalAt: null };
    const threadB = { id: "thread-binding-b", organizationId: scope.organizationId, workspaceId: scope.workspaceId, goalId: "goal-b", providerGoalId: "provider-goal-b", providerThreadId: "thread-b", reusable: false, terminalDisposition: "COMPLETE", terminalAt: new Date(now - 1000) };
    const threadC = { id: "thread-binding-c", organizationId: scope.organizationId, workspaceId: scope.workspaceId, goalId: "goal-b", providerGoalId: "provider-goal-c", providerThreadId: "thread-c", reusable: true, terminalDisposition: null, terminalAt: null };
    const threadNoAttestation = { id: "thread-binding-no-attestation", organizationId: scope.organizationId, workspaceId: scope.workspaceId, goalId: "goal-a", providerGoalId: "provider-goal-a", providerThreadId: "thread-no-attestation", reusable: true, terminalDisposition: null, terminalAt: null };
    const foreignThread = { id: "thread-binding-x", organizationId: "other-org", workspaceId: scope.workspaceId, goalId: "goal-x", providerGoalId: "provider-goal-x", providerThreadId: "thread-x", reusable: true, terminalDisposition: null, terminalAt: null };
    const attestations = [
      { goalRepoBindingId: "binding-a", ...scope, sessionId: "session-a", goalVersionId: "version-a", goalVersion: 1, goalId: "goal-a", providerThreadBindingId: threadA.id, providerGoalId: threadA.providerGoalId, providerThreadId: threadA.providerThreadId, observedState: "ACTIVE", observedAt: new Date(now - 1000), expiresAt: new Date(now + 60_000), objective: "Active A", providerThreadBinding: threadA },
      { goalRepoBindingId: "binding-b", ...scope, sessionId: "session-b", goalVersionId: "version-b", goalVersion: 1, goalId: "goal-b", providerThreadBindingId: threadB.id, providerGoalId: threadB.providerGoalId, providerThreadId: threadB.providerThreadId, observedState: "ACTIVE", observedAt: new Date(now - 120_000), expiresAt: new Date(now - 60_000), objective: "Expired B", providerThreadBinding: threadB },
      { goalRepoBindingId: "binding-b", ...scope, sessionId: "session-b", goalVersionId: "version-b", goalVersion: 1, goalId: "goal-b", providerThreadBindingId: threadC.id, providerGoalId: threadC.providerGoalId, providerThreadId: threadC.providerThreadId, observedState: "ACTIVE", observedAt: new Date(now - 120_000), expiresAt: new Date(now - 60_000), objective: "Expired C", providerThreadBinding: threadC },
      { goalRepoBindingId: "binding-foreign", organizationId: "other-org", workspaceId: scope.workspaceId, repositoryId: scope.repositoryId, goalId: "goal-x", providerThreadBindingId: foreignThread.id, providerGoalId: foreignThread.providerGoalId, providerThreadId: foreignThread.providerThreadId, observedState: "ACTIVE", observedAt: new Date(now - 1000), expiresAt: new Date(now + 60_000), objective: "Foreign", providerThreadBinding: foreignThread },
    ];
    const prisma = {
     goalRepoBinding: { findMany: async () => bindings },
      providerThreadBinding: { findMany: async () => [threadA, threadB, threadC, threadNoAttestation] },
      providerGoalBindingAttestation: { findMany: async () => attestations },
    } as any;
    const result = await getRepositoryExecutionReadback(prisma, scope);
    expect(result.executions).toHaveLength(2);
    expect(result.executions.map((entry) => entry.goalId)).toEqual(["goal-a", "goal-b"]);
    expect(result.executions[0]).toMatchObject({ providerGoalId: "provider-goal-a", providerThreadBindingId: "thread-binding-a", executionState: "ACTIVE_ATTESTED", objective: "Active A" });
    expect(result.executions[1]).toMatchObject({ providerGoalId: "provider-goal-b", providerThreadBindingId: "thread-binding-b", executionState: "TERMINAL", terminalDisposition: "COMPLETE" });
    expect(result.executions.some((entry) => entry.providerGoalId === "provider-goal-c")).toBe(false);
    expect(result.executions.some((entry) => entry.providerThreadBindingId === "thread-binding-no-attestation")).toBe(false);
    expect(result.executions.some((entry) => entry.providerGoalId === "provider-goal-x")).toBe(false);
    expect(result.coverage).toEqual({ completeness: "COMPLETE", returnedCount: 2, truncated: false });
  });

  it("bounds the Repo-wide result at sixteen unique provider thread bindings", async () => {
    const scope = { organizationId: "org-1", workspaceId: "workspace-1", repositoryId: "repo-1" };
    const bindings = Array.from({ length: 20 }, (_, index) => ({ id: `binding-${index}`, ...scope, sessionId: `session-${index}`, goalVersionId: `version-${index}`, goalVersion: 1, goalId: `goal-${index}`, legacyActiveGoalRef: `provider-goal-${index}`, goal: { codexGoalId: `provider-goal-${index}` } }));
    const now = Date.now();
    const attestations = bindings.map((binding) => {
      const thread = { id: `thread-binding-${binding.id}`, ...scope, goalId: binding.goalId, providerGoalId: binding.legacyActiveGoalRef, providerThreadId: `thread-${binding.id}`, reusable: true, terminalDisposition: null, terminalAt: null };
      return { goalRepoBindingId: binding.id, ...scope, sessionId: binding.sessionId, goalVersionId: binding.goalVersionId, goalVersion: 1, goalId: binding.goalId, providerThreadBindingId: thread.id, providerGoalId: thread.providerGoalId, providerThreadId: thread.providerThreadId, observedState: "ACTIVE", observedAt: new Date(now - 1000), expiresAt: new Date(now + 60_000), objective: "bounded", providerThreadBinding: thread };
    });
    const prisma = { goalRepoBinding: { findMany: async () => bindings }, providerGoalBindingAttestation: { findMany: async () => attestations } } as any;
    const result = await getRepositoryExecutionReadback(prisma, scope);
    expect(result.executions).toHaveLength(16);
    expect(new Set(result.executions.map((entry) => entry.providerThreadBindingId)).size).toBe(16);
    expect(result.coverage).toEqual({ completeness: "PARTIAL", returnedCount: 16, truncated: true });
  });
});
