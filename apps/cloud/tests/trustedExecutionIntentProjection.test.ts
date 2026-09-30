import type { PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  canonicalizeApprovedRelativePaths,
  canonicalizeExecutionPlanPayload,
  executionPlanDigest,
  executionScopeDigest,
} from "../src/executionScopeApprovalService.js";
import { parseExecutionPlanV1 } from "../src/executionPlanV1.js";
import { projectTrustedExecutionIntent } from "../src/trustedExecutionIntentProjection.js";
import {
  InMemoryWriterLeaseCustodyStore,
  issueWriterLeaseWithinLockedTransaction,
} from "../src/writerLeaseRecoveryService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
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

function makeScope(overrides: Record<string, unknown> = {}, pathsInput: readonly string[] = approvedPaths) {
  const plan = canonicalizeExecutionPlanPayload(planPayload);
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
} = {}) {
  const scope = options.scope ?? makeScope({}, options.approvedPaths);
  const custody = new InMemoryWriterLeaseCustodyStore();
  const issued = await issueWriterLeaseWithinLockedTransaction(custody, {
    organizationId,
    workspaceId,
    repositoryBindingId,
    actorUserId,
    deviceId,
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

describe("projectTrustedExecutionIntent", () => {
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
