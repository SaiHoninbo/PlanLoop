import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
vi.mock("../src/claimEvidenceService.js", () => ({ readGoalClaimGraph: vi.fn() }));
vi.mock("../src/engineeringIntentService.js", () => ({ readEngineeringIntent: vi.fn() }));
import {
  canonicalizeApprovedRelativePaths,
  canonicalizeExecutionPlanPayload,
  executionPlanDigest,
  executionScopeDigest,
} from "../src/executionScopeApprovalService.js";
import { parseExecutionPlanV1 } from "../src/executionPlanV1.js";
import { parseExecutionPlanV2 } from "../src/executionPlanV2.js";
import { projectTrustedExecutionIntent } from "../src/trustedExecutionIntentProjection.js";
import {
  REGISTERED_CAPABILITY_IDS,
  canonicalGoalVersionBytes,
  canonicalJson,
  parseControlAuthoritySnapshotV2,
  parseGoalContractV2Payload,
} from "@planloop/shared-contracts";
import { readGoalClaimGraph } from "../src/claimEvidenceService.js";
import { readEngineeringIntent } from "../src/engineeringIntentService.js";
import {
  InMemoryWriterLeaseCustodyStore,
  issueWriterLeaseWithinLockedTransaction,
} from "../src/writerLeaseRecoveryService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const repositoryId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const scopeApprovalId = "66666666-6666-4666-8666-666666666666";
const actorUserId = "77777777-7777-4777-8777-777777777777";
const deviceId = "88888888-8888-4888-8888-888888888888";
const requestId = "admission-request-1";
const executionRunId = "99999999-9999-4999-8999-999999999999";
const now = Date.parse("2026-09-29T00:00:00.000Z");
const requestDigest = "a".repeat(64);
const approvedPaths = ["src/login.ts", "tests/login.test.ts"];
const planPayload = {
  schema: "planloop.execution-plan",
  version: 1,
  action: "Repair login flow",
};
const goalContractPayloadV2 = parseGoalContractV2Payload({
  objective: "complete the approved PlanLoop change",
  acceptanceClaims: [{ claimId: "claim-1", proposition: "The change is verified.", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
  proofObligations: [{ obligationId: "proof-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true } }],
  constraints: [], nonGoals: [], stopConditions: ["Do not mark Goal complete from one lane result."], verificationPolicy: {},
});
const goalContractDigestV2 = createHash("sha256").update(canonicalGoalVersionBytes(goalContractPayloadV2, 2)).digest("hex");

function makeScope(overrides: Record<string, unknown> = {}, pathsInput: readonly string[] = approvedPaths) {
  const plan = canonicalizeExecutionPlanPayload(overrides.planPayload ?? planPayload);
  const paths = canonicalizeApprovedRelativePaths(pathsInput);
  const planDigest = executionPlanDigest(plan.bytes);
  return {
    id: scopeApprovalId,
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    planVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    planPayload: plan.payload,
    planDigest,
    scopeVersion: 1,
    allowedRelativePaths: paths,
    scopeDigest: executionScopeDigest({
      organizationId,
      workspaceId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      planVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      planDigest,
      scopeVersion: 1,
      allowedRelativePaths: paths,
    }),
    status: "ACTIVE",
    approvedByUserId: actorUserId,
    approvedAt: new Date(now),
    ...overrides,
  };
}

async function fixture(options: {
  scope?: ReturnType<typeof makeScope>;
  approvedPaths?: readonly string[];
  leasePaths?: readonly string[];
  leaseScopeDigest?: string;
  goalVersion?: Record<string, unknown> | null;
} = {}) {
  const scope = options.scope ?? makeScope({}, options.approvedPaths);
  const custody = new InMemoryWriterLeaseCustodyStore();
  const issued = await issueWriterLeaseWithinLockedTransaction(custody, {
    organizationId,
    workspaceId,
    repositoryBindingId,
    actorUserId,
    deviceId,
    sessionId,
    executionRunId,
    expectedHead: "a".repeat(40),
    allowedRelativePaths: options.leasePaths ?? scope.allowedRelativePaths,
    scopeApprovalId,
    scopeDigest: options.leaseScopeDigest ?? scope.scopeDigest,
    requestId,
    requestDigest,
    now,
    leaseTtlMs: 60_000,
  });
  const prisma = {
    executionScopeApprovalVersion: {
      findUnique: async ({ where }: { where: { id: string } }) => where.id === scope.id ? scope : null,
    },
    goalVersion: {
      findUnique: async ({ where }: { where: { id: string } }) => where.id === options.goalVersion?.id ? options.goalVersion : null,
    },
    goal: {
      findUnique: async () => ({ id: goalId, organizationId, workspaceId, status: "ACTIVE", runtimeDisposition: null }),
    },
    goalRepoBinding: {
      findUnique: async () => ({
        id: repositoryBindingId,
        organizationId,
        workspaceId,
        goalId,
        goalVersionId,
        sessionId,
        repositoryId,
      }),
    },
    controlSession: {
      findUnique: async () => ({
        id: sessionId,
        organizationId,
        workspaceId,
      deviceId,
        authorityRevision: 3,
        status: "ACTIVE",
        currentGoalRepoBindingId: repositoryBindingId,
        repositoryId,
      }),
    },
  } as unknown as PrismaClient;
  return { scope, custody, prisma, issued };
}

describe("ExecutionPlanV1", () => {
  it("accepts only the explicit versioned action profile", () => {
    expect(parseExecutionPlanV1(planPayload)).toEqual(planPayload);
  });

  it.each([
    { objective: "repair login", steps: [] },
    { schema: "planloop.execution-plan", version: 2, action: "Repair login flow" },
    { schema: "planloop.execution-plan", version: 1 },
    { schema: "planloop.execution-plan", version: 1, action: "Repair login flow", extra: true },
    { schema: "planloop.execution-plan", version: 1, action: "  Repair login flow" },
    { schema: "planloop.execution-plan", version: 1, action: "Repair\nlogin flow" },
  ])("rejects unsupported or ambiguous plan payload %#", (payload) => {
    expect(() => parseExecutionPlanV1(payload)).toThrowError("approved execution plan does not match the V1 semantic profile");
  });
});

describe("versioned successor policy in approved execution plans", () => {
  const policy = { contractVersion: 1, mode: "SAME_GOAL_BOUNDED", expiresAt: "2026-12-01T00:00:00.000Z", maxSuccessorJobs: 3, allowedCapabilities: ["LOCAL_SOURCE_WRITE"] };
  it("accepts an explicitly versioned policy in V1 and V2 without changing the action", () => {
    expect(parseExecutionPlanV1({ ...planPayload, successorExecutionV1: policy })).toMatchObject({ ...planPayload, successorExecutionV1: policy });
    const v2 = { ...planPayload, version: 2, operationClass: "SOURCE_MUTATION", successorExecutionV1: policy };
    expect(parseExecutionPlanV2(v2)).toMatchObject(v2);
  });
  it("rejects malformed policies and unknown plan fields", () => {
    expect(() => parseExecutionPlanV1({ ...planPayload, successorExecutionV1: { ...policy, maxSuccessorJobs: 0 } })).toThrow();
    expect(() => parseExecutionPlanV2({ ...planPayload, version: 2, operationClass: "SOURCE_MUTATION", successorExecutionV1: policy, extra: true })).toThrow();
  });
});

describe("projectTrustedExecutionIntent", () => {
  it("projects an approved V2 action when its plan carries a validated successor policy", async () => {
    const successorExecutionV1 = { contractVersion: 1, mode: "SAME_GOAL_BOUNDED", expiresAt: "2026-12-01T00:00:00.000Z", maxSuccessorJobs: 3, allowedCapabilities: ["LOCAL_SOURCE_WRITE"] };
    const scope = makeScope({ planPayload: {
      schema: "planloop.execution-plan", version: 2, action: "Repair login flow",
      operationClass: "SOURCE_MUTATION", successorExecutionV1,
    } });
    const { custody, prisma } = await fixture({ scope });
    const projection = await projectTrustedExecutionIntent({
      prisma, writerLeaseCustody: custody, organizationId, actorUserId,
      admissionRequestId: requestId, requestedPaths: ["src/login.ts"], now,
    });
    expect(projection.executionRequest.action).toBe("Repair login flow");
    expect(projection.directiveIntent?.operationClass).toBe("SOURCE_MUTATION");
    expect(projection.directiveIntent?.continuationAuthority).toBeUndefined();
  });

  it("projects a verified USER_DELEGATION using only the requested approved paths", async () => {
    const { scope, custody, prisma } = await fixture();
    const projection = await projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now,
    });

    expect(projection).toMatchObject({
      executionRunId,
      writerLeaseId: expect.any(String),
      scopeApprovalId,
      scopeDigest: scope.scopeDigest,
      executionRequest: {
        goal: goalId,
        action: "Repair login flow",
        scope: ["src/login.ts"],
        source: "USER",
        authority: { kind: "USER_DELEGATION", authorityRef: scopeApprovalId, verified: true },
      },
    });
  });

  it("allows requested descendants of approved directory paths without copying the full lease scope", async () => {
    const { custody, prisma } = await fixture({ approvedPaths: ["src"] });
    const projection = await projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now,
    });

    expect(projection.executionRequest.scope).toEqual(["src/login.ts"]);
  });

  it("projects coordinator authority only from the persisted V2 approval and matching GoalVersion digest", async () => {
    const v2Plan = {
      schema: "planloop.execution-plan",
      version: 2,
      action: "Implement and verify the admitted change",
      operationClass: "SOURCE_MUTATION",
    };
    const scope = makeScope({ planPayload: v2Plan });
    const { custody, prisma } = await fixture({
      scope,
      goalVersion: {
        id: goalVersionId,
        goalId,
        organizationId,
        workspaceId,
        status: "ACTIVE",
        contractSchemaVersion: 2,
        contractDigest: goalContractDigestV2,
        contractPayload: goalContractPayloadV2,
      },
    });
    const projection = await projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now,
    });

    expect(projection.directiveIntent?.continuationAuthority).toEqual({
      contractVersion: 1,
      approvedByUserId: actorUserId,
      approvedAt: new Date(now).toISOString(),
      goalVersionId,
      goalVersionDigest: goalContractDigestV2,
      acceptanceCriteria: [{ criterionId: "claim-1", required: true }],
    });
  });

  it("binds the Goal DAG seed to the exact Cloud Claim Graph readback and observation time", async () => {
    const v2Plan = {
      schema: "planloop.execution-plan",
      version: 2,
      action: "Implement and verify the admitted change",
      operationClass: "SOURCE_MUTATION",
    };
    const scope = makeScope({ planPayload: v2Plan });
    const { custody, prisma } = await fixture({
      scope,
      goalVersion: {
        id: goalVersionId,
        goalId,
        organizationId,
        workspaceId,
        status: "ACTIVE",
        contractSchemaVersion: 2,
        contractDigest: goalContractDigestV2,
        contractPayload: goalContractPayloadV2,
      },
    });
    const intentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab";
    const intentRevisionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac";
    const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad";
    const membershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae";
    const issue = await custody.findAdmissionIssue?.({ organizationId, requestId });
    expect(issue).not.toBeNull();
    const leaseId = issue!.lease.leaseId;
    const engineeringIntentPrisma = {
      engineeringExecutionJob: {
        findUnique: vi.fn(async () => ({
          id: jobId,
          status: "RUNNING",
          executionRunId,
          writerLeaseId: leaseId,
          organizationId,
          workspaceId,
          goalId,
          goalVersionId,
          repositoryBindingId,
          repositoryId,
          targetDeviceId: deviceId,
          intentId,
          intentRevisionId,
        })),
      },
    } as unknown as PrismaClient;
    vi.mocked(readEngineeringIntent).mockResolvedValue({
      authority: "CLOUD_AUTHORITATIVE",
      intent: {
        id: intentId,
        revisionId: intentRevisionId,
        state: "INTENT_READY",
        payload: {
          intentId,
          state: "INTENT_READY",
          revisionIdentity: { revisionId: intentRevisionId, revisionNumber: 1 },
          requestedPaths: ["src/login.ts"],
        },
      },
      goal: { authority: "CLOUD_AUTHORITATIVE", linkedGoalId: goalId },
    } as any);
    vi.mocked(readGoalClaimGraph).mockResolvedValue({
      goalId,
      claims: [{
        id: "persisted-claim-1",
        claimKey: "claim-1",
        proposition: "The change is verified.",
        scope: { repository: "planloop" },
        required: true,
        criticality: "CRITICAL",
        applicability: "APPLICABLE",
      }],
      evidenceItems: [],
      verifications: [],
      edges: [],
      goalClaimCoverage: {
        state: "PROJECTED",
        goalVersionId,
        goalVersionDigest: goalContractDigestV2,
        semanticRevision: 3,
        projection: {
          coverageNumerator: 0,
          coverageDenominator: 1,
          coverageRatio: 0,
          coverageState: "PARTIAL",
          unresolvedRequiredClaimIds: ["persisted-claim-1"],
          conflictedRequiredClaimIds: [],
          requiredObligationCount: 1,
          satisfiedObligationCount: 0,
          obligationCoverageRatio: 0,
          unresolvedObligationIds: ["proof-1"],
          conflictedCriticalClaimIds: [],
          closureCoverageState: "PARTIAL",
        },
      },
      claimEvidenceApplicability: [],
      evidenceDependencyApplicability: [],
      contradictionSearch: { state: "NOT_PROVEN" },
      goalGovernanceConvergence: { state: "NOT_PROVEN" },
    } as any);
    const activeGoalRef = "active-goal-ref-1";
    const capabilityPolicyV2 = parseControlAuthoritySnapshotV2({
      snapshotVersion: 2,
      sessionId,
      workspaceId,
      deviceId,
      repositoryId,
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "c".repeat(64),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef,
      authorityRevision: 3,
      defaultEffect: "DENY",
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      capabilities: REGISTERED_CAPABILITY_IDS.map(capabilityId => ({
        capabilityId,
        effect: "ALLOW",
        binding: { workspaceId, sessionId, deviceId, repositoryId, goalRef: activeGoalRef },
        authorityRevision: 3,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
      })),
    });

    const projection = await projectTrustedExecutionIntent({
      prisma,
      engineeringIntentPrisma,
      actorMembershipId: membershipId,
      capabilityPolicyV2,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now,
    });
    const envelope = projection.directiveIntent?.continuationAuthority?.goalDagCompilerInput;
    expect(envelope).toBeDefined();
    const payloadBytes = Buffer.from(envelope!.payloadBase64, "base64");
    expect(createHash("sha256").update(payloadBytes).digest("hex")).toBe(envelope!.payloadDigest);
    const payload = JSON.parse(payloadBytes.toString("utf8"));
    expect(canonicalJson(payload)).toBe(payloadBytes.toString("utf8"));
    expect(payload.sourceReadbackV1).toEqual({
      contractVersion: 1,
      source: "CLOUD_GOAL_CLAIM_GRAPH",
      observedAt: new Date(now).toISOString(),
      organizationId,
      workspaceId,
      sessionId,
      deviceId,
      repositoryId,
      goalId,
      goalVersionId,
      goalVersionDigest: goalContractDigestV2,
      repositoryBindingId,
      executionJobId: jobId,
      executionRunId,
      writerLeaseId: leaseId,
      authorityRevision: 3,
    });
    expect(readGoalClaimGraph).toHaveBeenCalledWith(prisma, expect.objectContaining({ jobId, executionRunId, sessionId, actorMembershipId: membershipId }));
  });


  it("keeps an issued active lease usable after the scope is superseded", async () => {
    const { custody, prisma } = await fixture({ scope: makeScope({ status: "SUPERSEDED" }) });
    const projection = await projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["tests/login.test.ts"],
      now,
    });

    expect(projection.scopeApprovalId).toBe(scopeApprovalId);
  });

  it("does not infer action from legacy objective JSON", async () => {
    const legacyPlan = { objective: "Repair login flow", steps: [{ kind: "writer" }] };
    const canonical = canonicalizeExecutionPlanPayload(legacyPlan);
    const scope = makeScope({
      planPayload: canonical.payload,
      planDigest: executionPlanDigest(canonical.bytes),
    });
    // The scope digest also binds the legacy plan digest.
    scope.scopeDigest = executionScopeDigest({
      organizationId,
      workspaceId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      planVersionId: scope.planVersionId,
      planDigest: scope.planDigest,
      scopeVersion: scope.scopeVersion,
      allowedRelativePaths: scope.allowedRelativePaths,
    });
    const { custody, prisma } = await fixture({ scope });

    await expect(projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now,
    })).rejects.toMatchObject({ code: "EXECUTION_PLAN_SEMANTICS_UNAVAILABLE" });
  });

  it("rejects requested paths outside the approved scope", async () => {
    const { custody, prisma } = await fixture();
    await expect(projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["README.md"],
      now,
    })).rejects.toMatchObject({ code: "EXECUTION_SCOPE_EXPANSION_REQUIRED" });
  });

  it("checks requested paths against both approved scope and lease projection", async () => {
    const { custody, prisma } = await fixture({ leasePaths: ["src/login.ts"] });
    await expect(projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now,
    })).rejects.toMatchObject({ code: "EXECUTION_LEASE_SCOPE_MISMATCH" });
  });

  it("rejects a receipt digest that does not match the persisted approval", async () => {
    const { scope, custody, prisma } = await fixture();
    scope.scopeDigest = "b".repeat(64);
    await expect(projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now,
    })).rejects.toMatchObject({ code: "EXECUTION_SCOPE_APPROVAL_BINDING_MISMATCH" });
  });

  it("rejects an expired writer lease", async () => {
    const { custody, prisma } = await fixture();
    await expect(projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: ["src/login.ts"],
      now: now + 60_001,
    })).rejects.toMatchObject({ code: "WRITER_LEASE_NOT_CURRENT" });
  });

  it("rejects path counts that exceed the existing request contract", async () => {
    const { custody, prisma } = await fixture();
    await expect(projectTrustedExecutionIntent({
      prisma,
      writerLeaseCustody: custody,
      organizationId,
      actorUserId,
      admissionRequestId: requestId,
      requestedPaths: Array.from({ length: 65 }, (_, index) => `src/file-${index}.ts`),
      now,
    })).rejects.toMatchObject({ code: "TRUSTED_EXECUTION_INTENT_SCOPE_INVALID" });
  });
});
