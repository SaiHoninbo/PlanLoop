import { createHash } from "node:crypto";
import { canonicalGoalVersionBytes, parseGoalContractPayloadByVersion } from "@planloop/shared-contracts";
import { GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1, GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1 } from "../../src/claimEvidenceService.js";

export const evidenceIds = {
  organizationId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333", actorUserId: "44444444-4444-4444-8444-444444444444",
  goalVersionId: "55555555-5555-4555-8555-555555555555", sessionId: "66666666-6666-4666-8666-666666666666",
  repositoryId: "77777777-7777-4777-8777-777777777777", membershipId: "88888888-8888-4888-8888-888888888888",
  deviceId: "99999999-9999-4999-8999-999999999999", bindingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  claimId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
export const evidenceTestTime = "2026-10-04T00:00:00.000Z";
export const scopedEvidenceInput = { organizationId: evidenceIds.organizationId, workspaceId: evidenceIds.workspaceId, goalId: evidenceIds.goalId, sessionId: evidenceIds.sessionId, actorMembershipId: evidenceIds.membershipId, now: evidenceTestTime };

export function makeEvidenceAttestationPrisma(restored?: any): any {
  const ids = evidenceIds;
  const contract = parseGoalContractPayloadByVersion({
    objective: "Observe the exact Cloud contradiction surface",
    acceptanceClaims: [{ claimId: "claim-1", proposition: "Evidence has exact correlation.", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
    proofObligations: [{ obligationId: "obligation-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true }, requiredContradictionSearches: [{ requirementId: "search-1", surfaceId: GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1, strategyId: GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1 }] }],
    constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
  }, 2);
  const state: any = restored ?? {
    organization: { id: ids.organizationId, active: true }, workspace: { id: ids.workspaceId, organizationId: ids.organizationId, active: true },
    goal: { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null, semanticRevision: 0 },
    version: { id: ids.goalVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "ACTIVE", contractSchemaVersion: 2, contractPayload: contract, contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex") },
    binding: { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, sessionId: ids.sessionId, goalId: ids.goalId, goalVersionId: ids.goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: ids.repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "c".repeat(40), inheritedStatusDigest: "d".repeat(64), authorityRevision: 7, boundAt: new Date(evidenceTestTime) },
    session: { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, deviceId: ids.deviceId, repositoryId: ids.repositoryId, status: "ACTIVE", activeGoalRef: "provider-goal", authorityRevision: 7, currentGoalRepoBindingId: ids.bindingId, currentGoalRepoBindingOrganizationId: ids.organizationId, currentGoalRepoBindingWorkspaceId: ids.workspaceId },
    membership: { id: ids.membershipId, userId: ids.actorUserId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_admin" },
    device: { id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, membershipId: ids.membershipId, status: "ACTIVE" },
    repository: { id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", normalizedRemoteIdentity: "https://github.com/example/planloop.git", defaultBranch: "main" },
    assignment: { membershipId: ids.membershipId, repositoryId: ids.repositoryId, workspaceId: ids.workspaceId },
    claims: [{ id: ids.claimId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimKey: "claim-1", proposition: "Evidence has exact correlation.", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE", epistemicState: "UNVERIFIED", sourceV1State: null, classificationReason: "NONE" }],
    evidence: [], verifications: [], edges: [],
  };
  const matches = (row: any, where: any): boolean => !!row && Object.entries(where ?? {}).every(([key, value]: [string, any]) =>
    value && typeof value === "object" && "equals" in value ? JSON.stringify(row[key]) === JSON.stringify(value.equals)
      : value && typeof value === "object" && "in" in value ? value.in.includes(row[key]) : row[key] === value);
  const find = (key: string) => ({ findUnique: async ({ where }: any) => matches(state[key], where) ? state[key] : null });
  const tx: any = {
    organization: find("organization"), workspace: find("workspace"), logicalRepository: find("repository"), device: find("device"),
    membership: { findUnique: async ({ where }: any) => matches(state.membership, where.id_workspaceId) ? state.membership : null },
    membershipRepositoryAssignment: { findUnique: async ({ where }: any) => matches(state.assignment, where.membershipId_repositoryId) ? state.assignment : null },
    controlSession: { findUnique: async ({ where, include }: any) => matches(state.session, where) ? { ...state.session, ...(include ? { currentGoalRepoBinding: state.binding } : {}) } : null },
    goalLifecycleDisposition: { findUnique: async () => null },
    goal: { ...find("goal"), updateMany: async ({ where, data }: any) => { if (!matches(state.goal, where)) return { count: 0 }; for (const [key, value] of Object.entries(data) as [string, any][]) state.goal[key] = value && typeof value === "object" && "increment" in value ? state.goal[key] + value.increment : value; return { count: 1 }; } },
    goalVersion: { ...find("version"), findFirst: async ({ where }: any) => matches(state.version, where) ? state.version : null },
    claim: { findMany: async ({ where }: any) => state.claims.filter((row: any) => matches(row, where)), findUnique: async ({ where }: any) => state.claims.find((row: any) => matches(row, where)) ?? null,
      update: async ({ where, data }: any) => Object.assign(state.claims.find((row: any) => matches(row, where)), data) },
    evidenceItem: {
      findMany: async ({ where }: any) => state.evidence.filter((row: any) => matches(row, where)),
      create: async ({ data }: any) => { const row = structuredClone(data); state.evidence.push(row); return row; },
      updateMany: async ({ where, data }: any) => { const row = state.evidence.find((row: any) => matches(row, where)); if (!row) return { count: 0 }; Object.assign(row, structuredClone(data)); return { count: 1 }; },
    },
    verification: { findMany: async ({ where }: any) => state.verifications.filter((row: any) => matches(row, where)),
      create: async ({ data }: any) => { const row = structuredClone(data); state.verifications.push(row); return row; } },
    claimEvidenceEdge: { findMany: async ({ where }: any) => state.edges.filter((row: any) => matches(row, where)) },
  };
  const transactions: any[] = [];
  return { state, ...tx, transactions, $transaction: async (callback: (value: any) => unknown, options: any) => { transactions.push(options); const before = structuredClone(state); try { return await callback(tx); } catch (error) { for (const key of Object.keys(state)) delete state[key]; Object.assign(state, before); throw error; } } };
}
