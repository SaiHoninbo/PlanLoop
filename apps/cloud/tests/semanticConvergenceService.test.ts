import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createGoalVersion } from "../src/goalBindingService.js";
import { createGoalClaim, evaluateAndPersistGoalClosure, GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1, GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1, GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1, linkGoalClaimEvidence, readGoalClaimGraph, recordGoalEvidence, recordGoalVerification, scanGoalClaimGraphContradictions } from "../src/claimEvidenceService.js";
import { evaluateCanonicalAdmission } from "@planloop/shared-contracts";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
  actorUserId: "44444444-4444-4444-8444-444444444444",
};

const contractPayload = {
  objective: "prove one semantic Goal chain",
  acceptanceClaims: [{ claimId: "claim-1", proposition: "The semantic chain is durably provable.", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
  proofObligations: [{ obligationId: "obligation-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true } }],
  constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
};

const contradictionSearchContractPayload = {
  ...contractPayload,
  proofObligations: [{
    ...contractPayload.proofObligations[0],
    requiredContradictionSearches: [{
      requirementId: "search-1",
      surfaceId: GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1,
      strategyId: GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1,
    }],
  }],
};

function makePrisma() {
  const state: any = {
    goal: { id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, status: "ACTIVE", semanticRevision: 0, runtimeDisposition: null },
    versions: new Map<string, any>(),
    claims: new Map<string, any>(),
    evidence: new Map<string, any>(),
    verifications: new Map<string, any>(),
    edges: new Map<string, any>(),
    resources: new Map<string, any>(),
    audits: [] as any[],
  };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: ids.organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: ids.workspaceId, organizationId: ids.organizationId, active: true }) },
    membership: { findFirst: async () => ({ id: "membership-1", userId: ids.actorUserId, workspaceId: ids.workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
    goal: {
      findUnique: async () => state.goal,
      update: async ({ data }: any) => { Object.assign(state.goal, data); return state.goal; },
      updateMany: async ({ where, data }: any) => {
        const matches = Object.entries(where ?? {}).every(([key, value]) => {
          if (key === "updatedAt" && value instanceof Date && state.goal.updatedAt instanceof Date) return state.goal.updatedAt.getTime() === value.getTime();
          return state.goal[key] === value;
        });
        if (!matches) return { count: 0 };
        for (const [key, value] of Object.entries(data ?? {})) {
          if (value && typeof value === "object" && "increment" in (value as any)) state.goal[key] = (state.goal[key] ?? 0) + Number((value as any).increment);
          else state.goal[key] = value;
        }
        return { count: 1 };
      },
    },
    goalVersion: {
      create: async ({ data }: any) => { const row = { ...data }; state.versions.set(row.id, row); return row; },
      findUnique: async ({ where }: any) => state.versions.get(where.id) ?? null,
      findFirst: async ({ where }: any) => [...state.versions.values()].find((row: any) => Object.entries(where ?? {}).every(([key, value]) => row[key] === value)) ?? null,
    },
    claim: {
      create: async ({ data }: any) => { const row = { ...data, createdAt: new Date("2026-09-25T00:00:00.000Z"), updatedAt: new Date("2026-09-25T00:00:00.000Z") }; state.claims.set(row.id, row); return row; },
      findUnique: async ({ where }: any) => state.claims.get(where.id) ?? null,
      findMany: async () => [...state.claims.values()],
      update: async ({ where, data }: any) => { const row = state.claims.get(where.id); Object.assign(row, data); return row; },
    },
    evidenceItem: {
      create: async ({ data }: any) => { const row = { ...data }; state.evidence.set(row.id, row); return row; },
      findUnique: async ({ where }: any) => state.evidence.get(where.id) ?? null,
      findMany: async ({ where }: any = {}) => [...state.evidence.values()].filter((row: any) => !where.id?.in || where.id.in.includes(row.id)),
    },
    verification: {
      create: async ({ data }: any) => { const row = { ...data }; state.verifications.set(row.id, row); return row; },
      findMany: async () => [...state.verifications.values()],
    },
    claimEvidenceEdge: {
      create: async ({ data }: any) => { const row = { ...data, createdAt: new Date("2026-09-25T00:00:00.000Z") }; state.edges.set(row.id, row); return row; },
      findMany: async () => [...state.edges.values()],
    },
    resourceLedgerEntry: { findMany: async () => [...state.resources.values()] },
    auditEvent: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
  };
  return { state, ...tx, $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

function seedLegacySelfAssertedVerification(prisma: any, input: Record<string, any>): Promise<any> {
  // Simulate a historical row written before generic independent=true was
  // rejected. The persisted row is retained, but its independence is untrusted.
  return prisma.verification.create({
    data: { id: randomUUID(), ...input, evaluatedAt: new Date(input.evaluatedAt) },
  });
}

function closeableGoalInput(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    goalId: ids.goalId,
    actorUserId: ids.actorUserId,
    closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "goal.close" },
    authoritySensitiveState: "RECONCILED",
    freshRealityJoin: "MATCH",
    ...extra,
  };
}

describe("semantic convergence Cloud persistence", () => {
  it("does not count a legacy independent=true row as independent Goal proof", async () => {
    const prisma = makePrisma();
    const version = await createGoalVersion(prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 1, contractSchemaVersion: 2, contractPayload });
    expect(version.contractSchemaVersion).toBe(2);
    version.status = "ACTIVE";

    const claim = await createGoalClaim(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimKey: "claim-1", proposition: "The semantic chain is durably provable.", scope: { repository: "planloop" }, criticality: "CRITICAL", applicability: "APPLICABLE" });
    const evidence = await recordGoalEvidence(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, evidenceClass: "TEST", payloadDigest: createHash("sha256").update("semantic-chain").digest("hex"), observedAt: "2026-09-25T00:00:00.000Z", freshnessExpiresAt: "2026-09-26T00:00:00.000Z", provenance: { source: "vitest" }, scope: { repository: "planloop" }, sourceRef: "semantic-convergence-service-test", artifactRefs: [] });
    const legacyVerification = await seedLegacySelfAssertedVerification(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: claim.id, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [evidence.id], evaluatedAt: "2026-09-25T00:00:00.000Z", verifierId: "test-verifier", verifierVersion: "1", independent: true, complete: true, fresh: true, obligationIds: ["obligation-1"] });

    const graphReadback = await readGoalClaimGraph(prisma, { ...ids, now: "2026-09-25T12:00:00.000Z" });
    expect(graphReadback.verifications.find(item => item.id === legacyVerification.id)).toMatchObject({
      epistemicState: "SUPPORTED",
      independent: false,
      complete: true,
      fresh: true,
    });
    expect(prisma.state.verifications.get(legacyVerification.id)).toMatchObject({ independent: true, epistemicState: "SUPPORTED" });
    expect(graphReadback.goalClaimCoverage.state).toBe("PROJECTED");
    expect(graphReadback.goalClaimCoverage.projection?.closureCoverageState).not.toBe("COMPLETE");
    expect(graphReadback.goalGovernanceConvergence).toMatchObject({
      state: "PROJECTED",
      projection: {
        state: "PARTIAL",
        blockers: expect.arrayContaining(["REQUIRED_CLAIM_GOVERNANCE_MISSING"]),
        projectionAuthority: { canGrantExecution: false },
      },
    });

    const closure = await evaluateAndPersistGoalClosure(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      goalVersionId: version.id,
      actorUserId: ids.actorUserId,
      closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "goal.close" },
      authoritySensitiveState: "RECONCILED",
      freshRealityJoin: "MATCH",
      now: "2026-09-25T12:00:00.000Z",
    });
    expect(closure.disposition).toBe("CLOSED_NOT_ACHIEVED");
    expect(prisma.state.goal.status).toBe("ACTIVE");
    expect(evaluateCanonicalAdmission({ goalState: prisma.state.goal.status, capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true })).toMatchObject({ decision: "EXECUTABLE" });
  });

  it("does not report complete Goal coverage when an accepted V2 claim is missing from the persisted graph", async () => {
    const prisma = makePrisma();
    const version = await createGoalVersion(prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 1, contractSchemaVersion: 2, contractPayload });
    version.status = "ACTIVE";

    const readback = await readGoalClaimGraph(prisma, { ...ids, now: "2026-09-25T12:00:00.000Z" });

    expect(readback.goalClaimCoverage).toMatchObject({
      state: "NOT_PROVEN",
      reason: "GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH",
      projection: null,
    });
  });

  it("executes and persists only a bounded Cloud claim-graph contradiction proof", async () => {
    const prisma = makePrisma();
    const version = await createGoalVersion(prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 1, contractSchemaVersion: 2, contractPayload: contradictionSearchContractPayload });
    version.status = "ACTIVE";
    await createGoalClaim(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimKey: "claim-1", proposition: "The semantic chain is durably provable.", scope: { repository: "planloop" }, criticality: "CRITICAL", applicability: "APPLICABLE" });

    const first = await scanGoalClaimGraphContradictions(prisma, { ...ids, now: "2026-09-25T12:00:00.000Z" });
    expect(first.contradictionSearch).toMatchObject({
      state: "PROJECTED",
      sourceSnapshot: { surfaceId: GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1, strategyId: GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1 },
      evaluations: [{ state: "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE", reason: "MATCHED_REQUIREMENT_AND_SOURCE" }],
    });
    expect(first.goalGovernanceConvergence).toMatchObject({
      state: "PROJECTED",
      projection: {
        state: "NOT_PROVEN",
        blockers: expect.arrayContaining(["REQUIRED_CLAIM_GOVERNANCE_MISSING"]),
        unresolvedSearchRequirementIds: [],
        projectionAuthority: { canGrantExecution: false },
      },
    });
    const proofItems = first.evidenceItems.filter((item) => item.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1);
    expect(proofItems).toHaveLength(1);
    expect((proofItems[0].provenance.contradictionSearchProof as any).sourceDigest).toBe(first.contradictionSearch.sourceSnapshot?.digest);

    const repeated = await scanGoalClaimGraphContradictions(prisma, { ...ids, now: "2026-09-25T12:01:00.000Z" });
    expect(repeated.contradictionSearch.evaluations[0].state).toBe("NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE");
    expect(repeated.evidenceItems.filter((item) => item.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1)).toHaveLength(1);
  });

  it("finds only persisted CONTRADICTS edges and invalidates the proof after its source graph changes", async () => {
    const prisma = makePrisma();
    const version = await createGoalVersion(prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 1, contractSchemaVersion: 2, contractPayload: contradictionSearchContractPayload });
    version.status = "ACTIVE";
    const claim = await createGoalClaim(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimKey: "claim-1", proposition: "The semantic chain is durably provable.", scope: { repository: "planloop" }, criticality: "CRITICAL", applicability: "APPLICABLE" });
    const contradiction = await recordGoalEvidence(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, evidenceClass: "TEST", payloadDigest: "c".repeat(64), observedAt: "2026-09-25T10:00:00.000Z", freshnessExpiresAt: null, provenance: { source: "test" }, scope: {}, sourceRef: null, artifactRefs: [] });
    await linkGoalClaimEvidence(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: claim.id, evidenceItemId: contradiction.id, relation: "CONTRADICTS" });

    const first = await scanGoalClaimGraphContradictions(prisma, { ...ids, now: "2026-09-25T12:00:00.000Z" });
    expect(first.contradictionSearch.evaluations[0]).toMatchObject({ state: "FOUND_CONTRADICTION", proof: { contradictionEvidenceIds: [contradiction.id] } });
    expect(first.goalGovernanceConvergence).toMatchObject({
      state: "PROJECTED",
      projection: {
        state: "CONFLICTED",
        blockers: expect.arrayContaining(["REQUIRED_CONTRADICTION_FOUND"]),
        conflictedSearchRequirementIds: ["search-1"],
        projectionAuthority: { canGrantExecution: false },
      },
    });

    await recordGoalEvidence(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, evidenceClass: "NOTE", payloadDigest: "d".repeat(64), observedAt: "2026-09-25T12:02:00.000Z", freshnessExpiresAt: null, provenance: {}, scope: {}, sourceRef: null, artifactRefs: [] });
    const stale = await readGoalClaimGraph(prisma, { ...ids, now: "2026-09-25T12:03:00.000Z" });
    expect(stale.contradictionSearch.evaluations[0]).toMatchObject({ state: "NOT_PROVEN", reason: "SOURCE_MISMATCH" });

    const refreshed = await scanGoalClaimGraphContradictions(prisma, { ...ids, now: "2026-09-25T12:04:00.000Z" });
    expect(refreshed.contradictionSearch.evaluations[0].state).toBe("FOUND_CONTRADICTION");
    expect(refreshed.contradictionSearch.evaluations[0].proof?.sourceDigest).toBe(refreshed.contradictionSearch.sourceSnapshot?.digest);
  });

  it("does not accept caller-authored Cloud contradiction proof evidence", async () => {
    const prisma = makePrisma();
    await expect(recordGoalEvidence(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      evidenceClass: GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1,
      payloadDigest: "e".repeat(64),
      observedAt: "2026-09-25T12:00:00.000Z",
      freshnessExpiresAt: null,
      provenance: { contradictionSearchProof: {} },
      scope: {},
      sourceRef: null,
      artifactRefs: [],
    })).rejects.toMatchObject({ code: "CONTRADICTION_SEARCH_PROOF_CLOUD_OWNED" });
  });

  it("fails closed when the Goal semantic revision changes during coverage readback", async () => {
    const prisma = makePrisma();
    const version = await createGoalVersion(prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 1, contractSchemaVersion: 2, contractPayload });
    version.status = "ACTIVE";
    await createGoalClaim(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimKey: "claim-1", proposition: "The semantic chain is durably provable.", scope: { repository: "planloop" }, criticality: "CRITICAL", applicability: "APPLICABLE" });

    let goalReads = 0;
    prisma.goal.findUnique = async () => ({
      ...prisma.state.goal,
      semanticRevision: goalReads++ === 0 ? 0 : 1,
    });

    const readback = await readGoalClaimGraph(prisma, { ...ids, now: "2026-09-25T12:00:00.000Z" });

    expect(readback.goalClaimCoverage).toMatchObject({
      state: "NOT_PROVEN",
      reason: "GOAL_SEMANTIC_REVISION_CHANGED",
      semanticRevision: 0,
      projection: null,
    });
  });

  it("does not close a V2 Goal when evidence is stale", async () => {
    const prisma = makePrisma();
    const version = await createGoalVersion(prisma, { goalId: ids.goalId, workspaceId: ids.workspaceId, actorUserId: ids.actorUserId, version: 1, contractSchemaVersion: 2, contractPayload });
    const claim = await createGoalClaim(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimKey: "claim-1", proposition: "The semantic chain is durably provable.", scope: {}, criticality: "CRITICAL", applicability: "APPLICABLE" });
    const evidence = await recordGoalEvidence(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, evidenceClass: "TEST", payloadDigest: "a".repeat(64), observedAt: "2026-09-24T00:00:00.000Z", freshnessExpiresAt: "2026-09-25T00:00:00.000Z", provenance: {}, scope: {}, sourceRef: null, artifactRefs: [] });
    await seedLegacySelfAssertedVerification(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: claim.id, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [evidence.id], evaluatedAt: "2026-09-24T00:00:00.000Z", verifierId: "test-verifier", verifierVersion: "1", independent: true, complete: true, fresh: true, obligationIds: ["obligation-1"] });
    const closure = await evaluateAndPersistGoalClosure(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, goalVersionId: version.id, actorUserId: ids.actorUserId, closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "goal.close" }, authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH", now: "2026-09-25T12:00:00.000Z" });
    expect(closure.disposition).toBe("CLOSED_NOT_ACHIEVED");
    expect(prisma.state.goal.status).toBe("ACTIVE");
  });

  it("preserves historical Verification rows while projecting later evidence staleness", async () => {
    const prisma = makePrisma();
    const claim = await createGoalClaim(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimKey: "claim-history", proposition: "historical proof remains immutable", scope: {}, required: true, criticality: "OPTIONAL", applicability: "APPLICABLE" });
    const evidence = await recordGoalEvidence(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, evidenceClass: "TEST", payloadDigest: "b".repeat(64), observedAt: "2026-09-25T00:00:00.000Z", freshnessExpiresAt: "2026-09-25T02:00:00.000Z", provenance: {}, scope: {}, sourceRef: null, artifactRefs: [] });
    const initial = await recordGoalVerification(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: claim.id, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [evidence.id], evaluatedAt: "2026-09-25T01:00:00.000Z", verifierId: "v", verifierVersion: "1", independent: false, complete: true, fresh: true, obligationIds: [] });
    const later = await recordGoalVerification(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, claimId: claim.id, epistemicState: "SUPPORTED", classificationReason: "NONE", sourceV1State: null, evidenceItemIds: [evidence.id], evaluatedAt: "2026-09-25T03:00:00.000Z", verifierId: "v", verifierVersion: "1", independent: false, complete: true, fresh: true, obligationIds: [] });
    expect(initial.epistemicState).toBe("SUPPORTED");
    expect(later).toMatchObject({ epistemicState: "UNVERIFIED", classificationReason: "STALE_EVIDENCE", fresh: false });
    expect(prisma.state.verifications.get(initial.id)).toMatchObject({ epistemicState: "SUPPORTED", classificationReason: "NONE", fresh: true });
  });

  it("keeps closure capability validation inside the closure transaction", async () => {
    const prisma = makePrisma();
    await expect(evaluateAndPersistGoalClosure(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      actorUserId: ids.actorUserId,
      closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "invalid" as any },
      authoritySensitiveState: "RECONCILED",
      freshRealityJoin: "MATCH",
    })).rejects.toMatchObject({ code: "CLOSURE_AUTHORITY_INVALID" });
    expect(prisma.state.goal.status).toBe("ACTIVE");
  });

  it("uses closure authority without requiring repository-writer admission", async () => {
    const prisma = makePrisma();
    const closure = await evaluateAndPersistGoalClosure(prisma, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      actorUserId: ids.actorUserId,
      closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "goal.close" },
      authoritySensitiveState: "RECONCILED",
      freshRealityJoin: "MATCH",
    });
    expect(closure.disposition).toBe("CLOSED_PASS");
    expect(closure.closureAdmission).toMatchObject({ decision: "EXECUTABLE" });

    const denied = makePrisma();
    await expect(evaluateAndPersistGoalClosure(denied, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      actorUserId: ids.actorUserId,
      closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "invalid" as any },
      authoritySensitiveState: "RECONCILED",
      freshRealityJoin: "MATCH",
    })).rejects.toMatchObject({ code: "CLOSURE_AUTHORITY_INVALID" });
    expect(denied.state.goal.status).toBe("ACTIVE");
  });

  it("rejects a closure CAS after a concurrent GoalVersion semantic mutation", async () => {
    const prisma = makePrisma();
    const version = await createGoalVersion(prisma, {
      goalId: ids.goalId,
      workspaceId: ids.workspaceId,
      actorUserId: ids.actorUserId,
      version: 1,
      contractSchemaVersion: 2,
      contractPayload: { ...contractPayload, acceptanceClaims: [], proofObligations: [] },
    });

    // A real Prisma read returns a snapshot. Clone the Goal read in this fake
    // so the injected concurrent bump cannot mutate the closure's snapshot.
    prisma.goal.findUnique = async () => ({ ...prisma.state.goal });
    const originalVersionFind = prisma.goalVersion.findUnique;
    let injected = false;
    prisma.goalVersion.findUnique = async (args: any) => {
      const row = await originalVersionFind(args);
      if (!injected) {
        injected = true;
        prisma.state.goal.semanticRevision += 1;
      }
      return row;
    };

    await expect(evaluateAndPersistGoalClosure(prisma, closeableGoalInput({ goalVersionId: version.id }) as any)).rejects.toMatchObject({ code: "GOAL_CLOSURE_STALE_GRAPH" });
    expect(prisma.state.goal.status).toBe("ACTIVE");
  });

  it("rejects a closure CAS after a concurrent GoalRepoBinding semantic mutation", async () => {
    const prisma = makePrisma();
    prisma.goal.findUnique = async () => ({ ...prisma.state.goal });
    const originalGraphRead = prisma.claim.findMany;
    let injected = false;
    prisma.claim.findMany = async (...args: any[]) => {
      const rows = await originalGraphRead(...args);
      if (!injected) {
        injected = true;
        // This models the binding mutation's transaction-local semantic head
        // bump. The closure must observe it through the same CAS domain even
        // though the binding itself is not part of the claim graph payload.
        prisma.state.goal.semanticRevision += 1;
      }
      return rows;
    };

    await expect(evaluateAndPersistGoalClosure(prisma, closeableGoalInput() as any)).rejects.toMatchObject({ code: "GOAL_CLOSURE_STALE_GRAPH" });
    expect(prisma.state.goal.status).toBe("ACTIVE");
  });

  it("re-reads closure authority in the transaction after route-time revocation", async () => {
    const prisma = makePrisma();
    const originalMembershipFind = prisma.membership.findFirst;
    prisma.membership.findFirst = async (...args: any[]) => ({ ...(await originalMembershipFind(...args)), status: "SUSPENDED" });

    await expect(evaluateAndPersistGoalClosure(prisma, closeableGoalInput() as any)).rejects.toMatchObject({ code: "CLOSURE_AUTHORITY_INVALID" });
    expect(prisma.state.goal.status).toBe("ACTIVE");
  });

  it("rejects an authority actor that does not match the audited actor", async () => {
    const prisma = makePrisma();
    await expect(evaluateAndPersistGoalClosure(prisma, closeableGoalInput({ closureAuthority: { actorUserId: "55555555-5555-4555-8555-555555555555", requiredCapability: "goal.close" } }) as any)).rejects.toMatchObject({ code: "CLOSURE_AUTHORITY_INVALID" });
    expect(prisma.state.goal.status).toBe("ACTIVE");
  });

  it("closes with valid closure authority even when repository-writer lease is expired", async () => {
    const prisma = makePrisma();
    const input: any = closeableGoalInput({ writerLease: { status: "EXPIRED" } });
    const closure = await evaluateAndPersistGoalClosure(prisma, input);
    expect(closure.disposition).toBe("CLOSED_PASS");
    expect(closure.closureAdmission).toMatchObject({ decision: "EXECUTABLE" });
    expect(prisma.state.goal.status).toBe("CLOSED_PASS");
  });

  it("requires durable resource reservations to settle before closure", async () => {
    const prisma = makePrisma();
    prisma.state.resources.set("budget", { id: "budget", organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, operation: "ADJUST", resourceType: "TOKEN", quantity: 10, unit: "token", attributionRef: "test", occurredAt: new Date("2026-09-25T00:00:00.000Z"), idempotencyKey: "budget", metadata: {} });
    prisma.state.resources.set("reservation", { id: "reservation", organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, operation: "RESERVE", resourceType: "TOKEN", quantity: 4, unit: "token", attributionRef: "test", occurredAt: new Date("2026-09-25T00:01:00.000Z"), idempotencyKey: "reservation", metadata: {} });
    const closure = await evaluateAndPersistGoalClosure(prisma, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, goalId: ids.goalId, actorUserId: ids.actorUserId, closureAuthority: { actorUserId: ids.actorUserId, requiredCapability: "goal.close" }, authoritySensitiveState: "RECONCILED", freshRealityJoin: "MATCH" });
    expect(closure.accepted).toBe(false);
    expect(closure.closureAdmission).toMatchObject({ decision: "DENIED" });
    expect(prisma.state.goal.status).toBe("ACTIVE");
  });
});
