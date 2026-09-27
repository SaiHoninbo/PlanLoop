import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, type GoalContractPayload } from "@planloop/shared-contracts";
import { createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { recordGoalGitCustodyRevision } from "../src/goalGitCustodyService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
  repositoryId: "44444444-4444-4444-8444-444444444444",
  bindingId: "55555555-5555-4555-8555-555555555555",
  predecessorVersionId: "66666666-6666-4666-8666-666666666666",
  actorUserId: "77777777-7777-4777-8777-777777777777",
};

const payload = (): GoalContractPayload => ({ objective: "predecessor", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} });

function digestContract(value: GoalContractPayload): string {
  return createHash("sha256").update(canonicalGoalVersionBytes(value, 1)).digest("hex");
}

function makePrisma() {
  const predecessor = { id: ids.predecessorVersionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, version: 1, status: "SUPERSEDED", contractPayload: payload(), contractDigest: digestContract(payload()), contractSchemaVersion: 1 };
  const state: any = {
    goal: { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", semanticRevision: 0, runtimeDisposition: null },
    versions: new Map([[predecessor.id, predecessor]]),
    bindings: new Map([[ids.bindingId, { id: ids.bindingId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, goalVersionId: ids.predecessorVersionId, goalVersion: 1, repositoryId: ids.repositoryId }]]),
    custodies: new Map(),
    revisions: [],
    auditEvents: new Map(),
  };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) },
    membership: { findFirst: async () => ({ id: "88888888-8888-4888-8888-888888888888", userId: ids.actorUserId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_admin" }) },
    goal: {
      findUnique: async ({ where }: any) => where.id === ids.goalId ? state.goal : null,
      updateMany: async ({ where, data }: any) => {
        const matches = Object.entries(where ?? {}).every(([key, value]) => state.goal[key] === value);
        if (!matches) return { count: 0 };
        for (const [key, value] of Object.entries(data ?? {})) state.goal[key] = value && typeof value === "object" && "increment" in (value as any) ? state.goal[key] + Number((value as any).increment) : value;
        return { count: 1 };
      },
    },
    goalVersion: {
      findUnique: async ({ where }: any) => state.versions.get(where.id) ?? null,
      findFirst: async ({ where }: any) => [...state.versions.values()].find((row: any) => row.goalId === where.goalId && row.status === where.status && (!where.id?.not || row.id !== where.id.not)) ?? null,
      create: async ({ data }: any) => { const row = { ...data }; state.versions.set(row.id, row); return row; },
      update: async ({ where, data }: any) => { const row = state.versions.get(where.id); Object.assign(row, data); return row; },
    },
    goalRepoBinding: { findUnique: async ({ where }: any) => state.bindings.get(where.id) ?? null },
    logicalRepository: { findUnique: async ({ where }: any) => where.id === ids.repositoryId ? { id: ids.repositoryId, organizationId: ids.organizationId, workspaceId: ids.workspaceId } : null },
    goalGitCustody: {
      findFirst: async ({ where }: any) => [...state.custodies.values()].find((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      findMany: async ({ where }: any) => [...state.custodies.values()].filter((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)),
      findUnique: async ({ where }: any) => state.custodies.get(where.id) ?? null,
      create: async ({ data }: any) => { const row = { ...data, createdAt: new Date(), updatedAt: new Date() }; state.custodies.set(row.id, row); return row; },
      update: async ({ where, data }: any) => { const row = state.custodies.get(where.id); Object.assign(row, data); return row; },
    },
    goalGitCustodyRevision: {
      findFirst: async ({ where }: any) => state.revisions.find((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      create: async ({ data }: any) => { const row = { ...data, createdAt: new Date() }; state.revisions.push(row); return row; },
    },
    auditEvent: {
      findUnique: async ({ where }: any) => state.auditEvents.get(where.id) ?? null,
      findMany: async () => [],
      create: async ({ data }: any) => { state.auditEvents.set(data.id, data); return data; },
    },
  };
  const prisma: any = { $transaction: async (work: any) => work(tx) };
  return { prisma, state };
}

async function withPredecessor() {
  const fixture = makePrisma();
  const custody = await recordGoalGitCustodyRevision(fixture.prisma, {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    idempotencyKey: "predecessor-anchor",
    evaluation: { mode: "NO_SOURCE_CHANGE", repositoryBindingId: ids.bindingId, goalId: ids.goalId, goalVersionId: ids.predecessorVersionId, explicitTerminalProof: true },
  });
  const contractPayload: GoalContractPayload = {
    ...payload(),
    verificationPolicy: {
      predecessorAnchor: {
        kind: "SAME_GOAL_PREDECESSOR_ANCHOR",
        version: 1,
        predecessorGoalVersionId: ids.predecessorVersionId,
        predecessorGoalRepoBindingId: ids.bindingId,
        custodyId: custody.custodyId,
        revision: custody.revision,
        identityDigest: custody.identityDigest,
      },
    },
  };
  const created = await createGoalVersion(fixture.prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 2, contractSchemaVersion: 1, contractPayload: contractPayload });
  return { ...fixture, custody, created, contractPayload };
}

describe("same-Goal predecessor anchor admission", () => {
  it("resolves the exact historical state and persists it in the immutable contract digest", async () => {
    const { custody, created, contractPayload } = await withPredecessor();
    expect(created.contractPayload).toEqual(contractPayload);
    expect(created.contractPayload.verificationPolicy.predecessorAnchor.predecessorGoalVersionId).toBe(ids.predecessorVersionId);
    expect(created.contractPayload.verificationPolicy.predecessorAnchor.predecessorGoalRepoBindingId).toBe(ids.bindingId);
    expect(created.contractPayload.verificationPolicy.predecessorAnchor.custodyId).toBe(custody.custodyId);
    expect(created.contractDigest).toBe(digestContract(contractPayload));
  });

  it("revalidates the persisted anchor on activation and never mutates it", async () => {
    const fixture = await withPredecessor();
    const before = structuredClone(fixture.created.contractPayload);
    await transitionGoalVersion(fixture.prisma, { goalVersionId: fixture.created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "activate", diffDigest: "a".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
    expect(fixture.state.versions.get(fixture.created.id).status).toBe("ACTIVE");
    expect(fixture.state.versions.get(fixture.created.id).contractPayload).toEqual(before);
  });

  it("fails closed when custody revision is stale or historical state is mixed", async () => {
    const fixture = await withPredecessor();
    const row = fixture.state.versions.get(fixture.created.id);
    row.contractPayload.verificationPolicy.predecessorAnchor.revision += 1;
    row.contractDigest = digestContract(row.contractPayload);
    await expect(transitionGoalVersion(fixture.prisma, { goalVersionId: fixture.created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "activate", diffDigest: "b".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: expect.stringMatching(/CUSTODY|PREDECESSOR|CONTRACT/) });
    expect(fixture.state.versions.get(fixture.created.id).status).toBe("DRAFT");
  });

  it("rejects any persisted anchor mutation that is not covered by contractDigest", async () => {
    const fixture = await withPredecessor();
    const row = fixture.state.versions.get(fixture.created.id);
    row.contractPayload.verificationPolicy.predecessorAnchor.identityDigest = "c".repeat(64);
    await expect(transitionGoalVersion(fixture.prisma, { goalVersionId: fixture.created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "activate", diffDigest: "d".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: "GOAL_VERSION_CONTRACT_INVALID" });
    expect(fixture.state.versions.get(fixture.created.id).status).toBe("DRAFT");
  });

  it("fails closed when an explicitly anchored predecessor row is missing", async () => {
    const missingVersion = await withPredecessor();
    missingVersion.state.versions.delete(ids.predecessorVersionId);
    await expect(transitionGoalVersion(missingVersion.prisma, { goalVersionId: missingVersion.created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "activate", diffDigest: "e".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: "GOAL_PREDECESSOR_GOAL_VERSION_NOT_FOUND" });

    const missingBinding = await withPredecessor();
    missingBinding.state.bindings.delete(ids.bindingId);
    await expect(transitionGoalVersion(missingBinding.prisma, { goalVersionId: missingBinding.created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "activate", diffDigest: "f".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: "GOAL_PREDECESSOR_GOAL_REPO_BINDING_NOT_FOUND" });
  });

  it("fails closed for identity-digest mismatch and mixed historical binding state", async () => {
    const mismatchedIdentity = await withPredecessor();
    const custodyRow = mismatchedIdentity.state.custodies.get(mismatchedIdentity.custody.custodyId);
    custodyRow.identityDigest = "f".repeat(64);
    await expect(transitionGoalVersion(mismatchedIdentity.prisma, { goalVersionId: mismatchedIdentity.created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "identity", diffDigest: "1".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: expect.stringMatching(/IDENTITY|HISTORICAL|PREDECESSOR/) });

    const mixedBinding = await withPredecessor();
    mixedBinding.state.bindings.get(ids.bindingId).goalVersionId = ids.goalId;
    await expect(transitionGoalVersion(mixedBinding.prisma, { goalVersionId: mixedBinding.created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "mixed", diffDigest: "2".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: expect.stringMatching(/HISTORICAL|PREDECESSOR/) });
  });

  it("does not infer a predecessor when the contract has no anchor and rejects self-reference", async () => {
    const fixture = makePrisma();
    const created = await createGoalVersion(fixture.prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 2, contractSchemaVersion: 1, contractPayload: payload() });
    await transitionGoalVersion(fixture.prisma, { goalVersionId: created.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "no-anchor", diffDigest: "3".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
    expect(fixture.state.versions.get(created.id).status).toBe("ACTIVE");

    const anchored = await withPredecessor();
    const row = anchored.state.versions.get(anchored.created.id);
    row.contractPayload.verificationPolicy.predecessorAnchor.predecessorGoalVersionId = row.id;
    row.contractDigest = digestContract(row.contractPayload);
    await expect(transitionGoalVersion(anchored.prisma, { goalVersionId: row.id, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, toStatus: "ACTIVE", changeReason: "self", diffDigest: "4".repeat(64), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: "GOAL_PREDECESSOR_SELF_REFERENCE" });
  });
});
