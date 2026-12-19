import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, parseAuthoritativeGoalRepoBindingReadbackV1, parseAuthoritativeGoalRepoBindingReadbackV2, type GoalContractPayload } from "@planloop/shared-contracts";
import { getAuthoritativeGoalRepoBindingReadback, getWorkspaceAdminGoalAuthorityReadback, getWorkspaceAdminGoalVersionContractReadback, isGoalAuthorityRole } from "../src/goalBindingService.js";

describe("authoritative GoalRepoBinding readback", () => {
  const sessionId = "66666666-6666-4666-8666-666666666666";
  const minimalPrisma = (session: any) => ({ $transaction: async (callback: (tx: any) => unknown) => callback({ controlSession: { findUnique: async () => session } }) }) as any;
  it("accepts only workspace owner/admin roles", () => {
    expect(isGoalAuthorityRole("workspace_owner")).toBe(true);
    expect(isGoalAuthorityRole("workspace_admin")).toBe(true);
    expect(isGoalAuthorityRole("admin")).toBe(false);
  });

  it("reads a saved GoalVersion contract by scoped identity without Session or Binding state", async () => {
    const ids = { organizationId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222", goalId: "33333333-3333-4333-8333-333333333333", goalVersionId: "44444444-4444-4444-8444-444444444444" };
    const payload: GoalContractPayload = { objective: "saved version", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
    let sessionOrBindingRead = false;
    let goalScopeSelector: unknown;
    let goalVersionScopeSelector: unknown;
    const tx = {
      workspace: { findFirst: async ({ where }: any) => where.id === ids.workspaceId && where.organizationId === ids.organizationId ? ({ id: ids.workspaceId, organizationId: ids.organizationId }) : null },
      goal: { findUnique: async ({ where }: any) => { goalScopeSelector = where.id_organizationId_workspaceId; return where.id_organizationId_workspaceId?.id === ids.goalId ? ({ id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, planloopGoalRef: "dbe0ab87-b457-4f95-969a-e4c271cf9f36", codexGoalId: "provider-goal", status: "ACTIVE" }) : null; } },
      goalVersion: { findUnique: async ({ where }: any) => { goalVersionScopeSelector = where.id_organizationId_workspaceId; return where.id_organizationId_workspaceId?.id === ids.goalVersionId ? ({ id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "SUPERSEDED", contractPayload: payload, contractDigest, contractSchemaVersion: 1 }) : null; } },
      controlSession: { findUnique: async () => { sessionOrBindingRead = true; throw new Error("Session must not be read by contract-only path"); } },
      goalRepoBinding: { findUnique: async () => { sessionOrBindingRead = true; throw new Error("Binding must not be read by contract-only path"); } },
    };
    const prisma = { $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx) } as any;
    const readback = await getWorkspaceAdminGoalVersionContractReadback(prisma, ids.organizationId, ids.workspaceId, ids.goalId, ids.goalVersionId);
    expect(readback).toMatchObject({
      authority: "CLOUD_AUTHORITATIVE",
      scope: "SAVED_GOALVERSION_CONTRACT",
      executionAuthority: false,
      bindingAuthority: "NOT_EVALUATED",
      goal: { goalId: ids.goalId, planloopGoalRef: "dbe0ab87-b457-4f95-969a-e4c271cf9f36" },
      goalVersion: { goalVersionId: ids.goalVersionId, status: "SUPERSEDED", contractDigest, contractPayload: payload },
    });
    expect(sessionOrBindingRead).toBe(false);
    expect(goalScopeSelector).toEqual({ id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId });
    expect(goalVersionScopeSelector).toEqual({ id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId });

    let deniedWorkspaceWhere: unknown;
    const wrongWorkspacePrisma = { $transaction: async (callback: (value: any) => unknown) => callback({
      workspace: { findFirst: async ({ where }: any) => { deniedWorkspaceWhere = where; return null; } },
      goal: { findUnique: async () => { throw new Error("Goal query must not follow a denied Workspace scope"); } },
      goalVersion: { findUnique: async () => { throw new Error("GoalVersion query must not follow a denied Workspace scope"); } },
    }) } as any;
    await expect(getWorkspaceAdminGoalVersionContractReadback(wrongWorkspacePrisma, ids.organizationId, ids.workspaceId, ids.goalId, ids.goalVersionId))
      .rejects.toMatchObject({ code: "GOAL_VERSION_NOT_FOUND" });
    expect(deniedWorkspaceWhere).toEqual({ id: ids.workspaceId, organizationId: ids.organizationId, active: true, organization: { active: true } });

    const badDigestPrisma = { $transaction: async (callback: (value: any) => unknown) => callback({
      workspace: { findFirst: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId }) },
      goal: { findUnique: async () => ({ id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId }) },
      goalVersion: { findUnique: async () => ({ id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest: "b".repeat(64), contractSchemaVersion: 1 }) },
    }) } as any;
    await expect(getWorkspaceAdminGoalVersionContractReadback(badDigestPrisma, ids.organizationId, ids.workspaceId, ids.goalId, ids.goalVersionId))
      .rejects.toMatchObject({ code: "GOAL_VERSION_CONTRACT_INVALID" });
  });

  it("returns a redacted, internally consistent chain", async () => {
    const ids = { organizationId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222", goalId: "33333333-3333-4333-8333-333333333333", goalVersionId: "44444444-4444-4444-8444-444444444444", bindingId: "55555555-5555-4555-8555-555555555555", sessionId: "66666666-6666-4666-8666-666666666666", repositoryId: "77777777-7777-4777-8777-777777777777", membershipId: "88888888-8888-4888-8888-888888888888", deviceId: "99999999-9999-4999-8999-999999999999" };
    const payload: GoalContractPayload = { objective: "bridge", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const digest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
    const binding = { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: ids.repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "a".repeat(64), authorityRevision: 4, boundAt: new Date("2026-09-03T08:00:00.000Z") };
    const session = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId, membershipId: ids.membershipId, repositoryId: ids.repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: ids.bindingId, currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId, authorityRevision: 4, status: "ACTIVE", currentGoalRepoBinding: binding };
    const goalRow = { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null };
    const tx = {
      controlSession: {
        findUnique: async () => session,
        findFirst: async ({ where, select }: any) => where.id === ids.sessionId
          && where.organizationId === ids.organizationId
          && where.workspaceId === ids.workspaceId
          ? (select?.currentGoalRepoBinding ? session : { id: session.id })
          : null,
      },
      organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) },
      logicalRepository: { findUnique: async () => ({ id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) },
      goal: { findUnique: async () => goalRow },
      goalVersion: { findUnique: async () => ({ id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest: digest, contractSchemaVersion: 1 }) },
      goalLifecycleDisposition: { findUnique: async () => null },
      membership: { findUnique: async () => ({ id: ids.membershipId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
      device: { findUnique: async () => ({ id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE" }) },
    };
    const prisma = { $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx) } as any;
    // The unversioned service call is the new V2 shape for internal callers,
    // while an explicit V1 request must remain byte-compatible with the
    // frozen legacy consumer contract.
    const v1 = await getAuthoritativeGoalRepoBindingReadback(prisma, ids.sessionId, 1);
    expect(v1.goal).not.toHaveProperty("status");
    expect(parseAuthoritativeGoalRepoBindingReadbackV1(v1).goal.codexGoalId).toBe("provider-goal");
    const result = await getAuthoritativeGoalRepoBindingReadback(prisma, ids.sessionId, 2);
    expect(result.authority).toBe("CLOUD_AUTHORITATIVE");
    expect(result.binding).not.toHaveProperty("boundByUserId");
    expect(result.goal.status).toBe("ACTIVE");
    expect(parseAuthoritativeGoalRepoBindingReadbackV2(result).goal.status).toBe("ACTIVE");
    expect(result.goalVersion.contractDigest).toBe(digest);
    const ownerReadback = await getWorkspaceAdminGoalAuthorityReadback(prisma, ids.sessionId, ids.organizationId, ids.workspaceId);
    expect(ownerReadback.authority).toBe("CLOUD_AUTHORITATIVE");
    if (ownerReadback.authority !== "CLOUD_AUTHORITATIVE") throw new Error("expected coherent execution-authority readback");
    expect(ownerReadback.goal.goalId).toBe(ids.goalId);
    expect(ownerReadback.goalVersion).toMatchObject({ goalVersionId: ids.goalVersionId, goalVersion: 1, contractDigest: digest, contractSchemaVersion: 1 });
    expect(ownerReadback.goalVersion.contractPayload).toEqual(payload);
    await expect(getWorkspaceAdminGoalAuthorityReadback(prisma, ids.sessionId, ids.organizationId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
      .rejects.toMatchObject({ code: "GOAL_REPO_BINDING_NOT_FOUND" });
    for (const status of ["CLOSED_PASS", "CLOSED_PASS_WITH_DECLARED_LIMITS", "CLOSED_NOT_ACHIEVED", "CANCELLED"] as const) {
      goalRow.status = status;
      expect((await getAuthoritativeGoalRepoBindingReadback(prisma, ids.sessionId)).goal.status).toBe(status);
    }
    goalRow.status = "ACTIVE";
    binding.authorityRevision = 3;
    const staleReadback = await getWorkspaceAdminGoalAuthorityReadback(prisma, ids.sessionId, ids.organizationId, ids.workspaceId);
    expect(staleReadback).toMatchObject({
      authority: "NOT_PROVEN",
      scope: "STORED_CURRENT_BINDING_PROJECTION",
      reason: "STALE_AUTHORITY_REVISION",
      executionAuthority: false,
      bindingAuthority: "NOT_EVALUATED",
      session: { sessionId: ids.sessionId, authorityRevision: 4 },
      binding: { bindingId: ids.bindingId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, authorityRevision: 3 },
    });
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
    const cases: Array<[string, (state: any) => void, string]> = [
      ["revision", (s) => { s.session.authorityRevision = 3; }, "STALE_AUTHORITY_REVISION"],
      ["repository", (s) => { s.repository.status = "INACTIVE"; }, "REPOSITORY_BINDING_MISMATCH"],
      ["remote", (s) => { s.repository.normalizedRemoteIdentity = "https://other.example/repo.git"; }, "REPOSITORY_BINDING_MISMATCH"],
      ["membership", (s) => { s.membership.status = "SUSPENDED"; }, "REPOSITORY_BINDING_MISMATCH"],
      ["device", (s) => { s.device.status = "INACTIVE"; }, "REPOSITORY_BINDING_MISMATCH"],
      ["goal version", (s) => { s.goalVersion.status = "DRAFT"; }, "REPOSITORY_BINDING_MISMATCH"],
      ["digest", (s) => { s.goalVersion.contractDigest = "b".repeat(64); }, "REPOSITORY_BINDING_MISMATCH"],
      ["malformed timestamp", (s) => { s.session.currentGoalRepoBinding.boundAt = "not-a-date"; }, "REPOSITORY_BINDING_MISMATCH"],
      ["stale revision plus inactive repository", (s) => { s.session.authorityRevision = 3; s.repository.status = "INACTIVE"; }, "REPOSITORY_BINDING_MISMATCH"],
      ["stale revision plus mismatched binding organization pointer", (s) => { s.session.authorityRevision = 3; s.session.currentGoalRepoBindingOrganizationId = ids.workspaceId; }, "STALE_AUTHORITY_REVISION"],
    ];
    for (const [, change, code] of cases) await expect(getAuthoritativeGoalRepoBindingReadback(makePrisma(change), ids.sessionId)).rejects.toMatchObject({ code });
  });
});
