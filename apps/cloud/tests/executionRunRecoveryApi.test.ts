import { createHash, createSecretKey } from "node:crypto";
import { Prisma, type EngineeringIntentRevision } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalizeApprovedRelativePaths,
  canonicalizeExecutionPlanPayload,
  executionPlanDigest,
  executionScopeDigest,
} from "../src/executionScopeApprovalService.js";
import { buildCloudApp } from "../src/app.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { InMemoryWriterLeaseCustodyStore, recordWriterLeaseTerminal, recoverOrphanedWriter } from "../src/writerLeaseRecoveryService.js";
import {
  canonicalGoalVersionBytes,
  computeWriterLeaseDigest,
  createGoalContinuationSuccessorIntentV3,
  createGoalContinuationSuccessorLineageV1,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  goalContinuationSuccessorAuthorizationDigestV1,
  parseEngineeringIntent,
  parseEngineeringIntentV3,
} from "@planloop/shared-contracts";
import { verifyGoalContinuationSuccessorJobLineageV1 } from "../src/engineeringExecutionJobService.js";
import { CloudDomainError } from "../src/errors.js";

vi.mock("../src/engineeringExecutionJobService.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/engineeringExecutionJobService.js")>();
  return { ...original, verifyGoalContinuationSuccessorJobLineageV1: vi.fn() };
});

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const deviceId = "44444444-4444-4444-8444-444444444444";
const membershipId = "55555555-5555-4555-8555-555555555555";
const userId = "66666666-6666-4666-8666-666666666666";
const goalId = "77777777-7777-4777-8777-777777777777";
const goalVersionId = "88888888-8888-4888-8888-888888888888";
const repositoryId = "99999999-9999-4999-8999-999999999999";
const repositoryBindingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const intentId = "intent-recovery-api";
const intentRevisionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const jobId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const executionRunId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const leaseId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const requestId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const scopeApprovalId = "12121212-1212-4212-8212-121212121212";
const planVersionId = "13131313-1313-4313-8313-131313131313";
const secret = createSecretKey(Buffer.from("execution-recovery-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "execution-recovery-provider",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

const paths = ["Sources/Feature.swift", "Tests/FeatureTests.swift"];
const planPayload = { steps: [{ id: "verify", command: "swift test" }] };
const planBytes = canonicalizeExecutionPlanPayload(planPayload).bytes;
const planDigest = executionPlanDigest(planBytes);
function scopeDigestFor(approvedPaths: string[]) {
  return executionScopeDigest({
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    planVersionId,
    planDigest,
    scopeVersion: 1,
    allowedRelativePaths: canonicalizeApprovedRelativePaths(approvedPaths),
  });
}
const scopeDigest = scopeDigestFor(paths);
const head = "a".repeat(40);
const statusDigest = "b".repeat(64);
const requestDigest = "c".repeat(64);
const originalRepositoryObservation = {
  branch: "main",
  head,
  statusDigest,
  worktreeIdentity: { pathDigest: "d".repeat(64), device: "12", inode: "345", locationRevision: 2 },
};

function makeLease(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId,
    ownerId: deviceId,
    repositoryBindingId,
    executionRunId,
    scopeDigest,
    expectedHead: head,
    allowedRelativePaths: paths,
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 600_000).toISOString(),
    renewBy: new Date(now + 300_000).toISOString(),
    epoch: 1,
    fencingToken: 1,
    ...overrides,
  };
}

async function makeFixture(options: { sessionId?: string; jobStatus?: string; leaseOverrides?: Record<string, unknown>; receiptSessionId?: string | null; projectRef?: string; successor?: boolean; transactionSessionDrift?: boolean; transactionJobDrift?: boolean; approvedPaths?: string[]; role?: string; hasRunEvidence?: boolean; repositoryObservation?: typeof originalRepositoryObservation; observedLocationRevision?: number; intentDigestDrift?: boolean } = {}) {
  const currentSessionId = options.sessionId ?? sessionId;
  const approvedPaths = options.approvedPaths ?? paths;
  const approvedScopeDigest = scopeDigestFor(approvedPaths);
  const lease = makeLease({ allowedRelativePaths: approvedPaths, scopeDigest: approvedScopeDigest, ...options.leaseOverrides });
  const admission = {
    requestId,
    requestDigest,
    scopeApprovalId,
    scopeDigest: approvedScopeDigest,
    ...(options.receiptSessionId === null ? {} : { sessionId: options.receiptSessionId ?? currentSessionId }),
    ...(options.repositoryObservation ? { repositoryObservation: options.repositoryObservation } : {}),
  };
  const ledger = new InMemoryWriterLeaseCustodyStore();
  await ledger.appendEvent({
    action: "WRITER_LEASE_ISSUED",
    organizationId,
    workspaceId,
    repositoryBindingId,
    lease,
    occurredAt: lease.issuedAt,
    actorUserId: userId,
    currentEpoch: lease.epoch,
    currentFencingToken: lease.fencingToken,
    recovery: null,
    terminal: null,
    admission,
  });

  const session = {
    id: currentSessionId, organizationId, workspaceId, membershipId, deviceId,
    projectRef: options.projectRef ?? intentId, status: "ACTIVE", authorityRevision: 7,
    repositoryId, activeGoalRef: "goal-ref-recovery", currentGoalRepoBindingId: repositoryBindingId,
  };
  const scope = {
    id: scopeApprovalId, organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId,
    planVersionId, planPayload, planDigest, scopeVersion: 1, allowedRelativePaths: approvedPaths, scopeDigest: approvedScopeDigest,
    status: "ACTIVE", approvedByUserId: userId,
  };
  let persistedIntentId = intentId;
  let persistedIntentRevision: Pick<EngineeringIntentRevision, "id" | "intentId" | "revisionNumber" | "payload" | "payloadDigest"> = {
    id: intentRevisionId, intentId, revisionNumber: 3, payloadDigest: "d".repeat(64), payload: {},
  };
  let goalContractPayload: unknown = { verificationPolicy: {} };
  let goalContractDigest = "d".repeat(64);
  if (options.successor) {
    const authorization = { contractVersion: 1 as const, mode: "SAME_GOAL_BOUNDED" as const,
      expiresAt: "2099-01-01T00:00:00.000Z", maxSuccessorJobs: 4, allowedCapabilities: ["LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE"] };
    const rootPayload = parseEngineeringIntentV3({
      kind: "planloop.engineering-intent", version: 3, intentId: options.projectRef ?? intentId, state: "INTENT_READY",
      originalHumanIntentReference: "recovery-root-request", problem: "A prior run needs continuation.",
      desiredOutcome: "Continue the exact same Goal.", currentReality: "A terminal predecessor is being read back.",
      targetCapability: "Bounded Goal continuation.", engineeringDelta: "Continue the approved work.", requestedPaths: paths,
      nonGoals: [], acceptance: [{ criterionId: "recovery-acceptance", description: "The continuation remains bounded.", required: true,
        verification: { verifierId: "verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
      assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
      revisionIdentity: { revisionId: "root-revision-recovery-api", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
      semanticRequirements: [{ semanticId: "recovery.scope", statement: "Keep the Goal scope fixed.", semanticClass: "INVARIANT", closureBlocking: true }],
      successorExecutionV1: authorization,
    });
    goalContractPayload = engineeringIntentToGoalContractPayloadV2(rootPayload);
    goalContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalContractPayload as any, 2)).digest("hex");
    const lineage = createGoalContinuationSuccessorLineageV1({
      rootIntentId: rootPayload.intentId, rootIntentRevisionId: rootPayload.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(rootPayload), predecessorJobId: "prior-job-recovery-api",
      predecessorRunId: "prior-run-recovery-api", predecessorTerminalProofDigest: "1".repeat(64),
      goalId, goalVersionId, goalVersionDigest: goalContractDigest, repositoryId, repositoryBindingId,
      authorityRevision: 7, executionScopeApprovalId: scopeApprovalId, scopeDigest,
      authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(authorization), sourceGraphDigest: "2".repeat(64),
      dispatchPlan: [{ laneId: "writer:goal", mode: "WRITER", strategyId: null, dependencies: [], scope: paths,
        requiredCapabilities: ["LOCAL_SOURCE_WRITE"], materialGate: false }],
    });
    const child = createGoalContinuationSuccessorIntentV3(rootPayload, lineage);
    persistedIntentId = child.intentId;
    persistedIntentRevision = { id: child.revisionIdentity.revisionId, intentId: child.intentId, revisionNumber: 1,
      payload: child as any, payloadDigest: engineeringIntentDigest(child) };
  }
  if (options.repositoryObservation !== undefined || options.intentDigestDrift) {
    const observationIntent = parseEngineeringIntent({
      kind: "planloop.engineering-intent", version: 1, intentId, state: "INTENT_READY",
      originalHumanIntentReference: "recovery-api-test", problem: "Restart can interrupt a run.",
      desiredOutcome: "Preserve the original scope.", currentReality: "An admission is already recorded.",
      targetCapability: "Read the original admission.", engineeringDelta: "Recover the original dispatch path selection.",
      requestedPaths: [...approvedPaths, "docs/allowed-by-intent-only.md"], nonGoals: [],
      acceptance: [{ criterionId: "original-run", description: "Read the same Run.", required: true, verification: {
        verifierId: "fixture", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {},
        expectedResult: { status: "PASS" }, freeFormCommand: false,
      } }],
      assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
      revisionIdentity: { revisionId: intentRevisionId, revisionNumber: 3, reason: "HUMAN_REQUIREMENT_CHANGED" },
    });
    persistedIntentId = intentId;
    persistedIntentRevision = {
      id: intentRevisionId, intentId, revisionNumber: 3,
      payloadDigest: options.intentDigestDrift ? "d".repeat(64) : engineeringIntentDigest(observationIntent),
      payload: JSON.parse(JSON.stringify(observationIntent)) as Prisma.JsonValue,
    };
  }
  const job = {
    id: jobId, organizationId, workspaceId, intentId: persistedIntentId, intentRevisionId: persistedIntentRevision.id, goalId, goalVersionId,
    repositoryBindingId, repositoryId, targetDeviceId: deviceId, executionRunId, status: options.jobStatus ?? "RUNNING",
    repositoryObservationId: requestId, repositoryObservationDigest: requestDigest,
    repositoryObservationHead: head, repositoryObservationBranch: "main", writerLeaseId: leaseId,
    terminalAt: null, terminalResult: null,
  };
  const binding = {
    id: repositoryBindingId, organizationId, workspaceId, sessionId: currentSessionId, repositoryId,
    goalId, goalVersionId, goalVersion: 4, branch: "main", authorityRevision: 7,
  };
  const prisma = {
    engineeringExecutionJob: {
      findUnique: async ({ where }: any) => where.id === jobId ? job : null,
      findFirst: async () => null,
    },
    evidenceItem: { findFirst: async () => options.hasRunEvidence ? { id: "recorded-run-evidence" } : null },
    goalRepoBinding: { findUnique: async () => binding },
    engineeringIntent: { findUnique: async () => ({ id: persistedIntentId, organizationId, workspaceId, goalId,
      currentRevision: persistedIntentRevision.revisionNumber, currentState: "INTENT_READY" }) },
    deviceRepositoryLocation: { findUnique: async () => ({
      organizationId, workspaceId, deviceId, repositoryId, membershipId,
      canonicalRepoPathHash: originalRepositoryObservation.worktreeIdentity.pathDigest,
      locationRevision: options.observedLocationRevision ?? originalRepositoryObservation.worktreeIdentity.locationRevision,
    }) },
    engineeringIntentRevision: { findUnique: async () => persistedIntentRevision },
    goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, status: "ACTIVE" }) },
    goalVersion: { findUnique: async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 4, status: "ACTIVE",
      contractSchemaVersion: 2, contractPayload: goalContractPayload, contractDigest: goalContractDigest }) },
    executionScopeApprovalVersion: {
      findUnique: async () => scope,
      findMany: async () => [{ id: scopeApprovalId }],
    },
    controlSession: { findUnique: async () => options.transactionSessionDrift ? { ...session, projectRef: "changed-root" } : session },
    $transaction: async (work: (tx: any) => unknown) => work({
      ...prisma,
      engineeringExecutionJob: {
        findUnique: async () => options.transactionJobDrift ? { ...job, repositoryObservationDigest: "e".repeat(64) } : job,
      },
    }),
  };
  const app = buildCloudApp({
    nativeHumanAuth: createNativeApiTestRuntime(organizationId),
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: { getDevice: async () => ({ id: deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE" }) } as any,
    controlPlaneStore: { getSession: async (id: string) => id === currentSessionId ? session : null } as any,
    engineeringIntentPrisma: prisma as any,
    writerLeaseCustody: ledger,
    desktopConcurrencyStore: { listDevices: async () => [{ deviceId, status: "ACTIVE", leaseActive: true, desktopLeaseExpiresAt: Date.now() + 60_000 }] } as any,
    resolveMembership: async () => ({ membershipActive: true, membershipId, userId, role: options.role ?? "workspace_member" }),
  } as any);
  const token = await issueNativeApiTestBearer(organizationId, userId);
  return { app, ledger, token, currentSessionId, lease };
}

describe("original RUNNING execution recovery readback API", () => {
  it("uses the generated Prisma revisionNumber field", () => {
    const model = Prisma.dmmf.datamodel.models.find(candidate => candidate.name === "EngineeringIntentRevision");
    expect(model?.fields.map(field => field.name)).toContain("revisionNumber");
    expect(model?.fields.map(field => field.name)).not.toContain("revision");
  });

  it("returns the original admission receipt and current lease without mutating custody", async () => {
    const fixture = await makeFixture();
    const before = await fixture.ledger.listEvents({ organizationId, workspaceId, repositoryBindingId });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      messageType: "execution.run.recovery.readback",
      status: "RECOVERABLE",
      job: { jobId, status: "RUNNING", executionRunId, writerLeaseId: leaseId },
      scopeApproval: { id: scopeApprovalId, status: "ACTIVE", allowedRelativePaths: paths },
      admission: { requestId, executionRunId, engineeringExecutionJobId: jobId, reused: true },
      executionAuthority: false,
      automaticContinuation: false,
      noRunOrLeaseCreated: true,
    });
    expect(await fixture.ledger.listEvents({ organizationId, workspaceId, repositoryBindingId })).toEqual(before);
    expect(response.json()).not.toHaveProperty("originalRepositoryObservation");
    await fixture.app.close();
  });

  it("reads the original signed repository observation without elevating recovery authority", async () => {
    const fixture = await makeFixture({ repositoryObservation: originalRepositoryObservation });
    try {
      const url = `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`;
      const response = await fixture.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${fixture.token}` } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ executionAuthority: false, automaticContinuation: false, noRunOrLeaseCreated: true });
      expect(response.json().originalRepositoryObservation).toEqual(originalRepositoryObservation);
      expect(response.json().originalRepositoryObservation.statusDigest).not.toBe(requestDigest);
      expect(response.json().automaticDispatchPaths).toEqual(paths);
    } finally { await fixture.app.close(); }
  });

  it("does not reconstruct dispatch paths from an Intent revision with an inconsistent digest", async () => {
    const fixture = await makeFixture({ repositoryObservation: originalRepositoryObservation, intentDigestDrift: true });
    try {
      const url = `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`;
      const response = await fixture.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${fixture.token}` } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "RECOVERY_AUTOMATIC_DISPATCH_PATHS_UNPROVEN" });
    } finally { await fixture.app.close(); }
  });

  it("rejects original observation branch drift against the exact persisted Job", async () => {
    const fixture = await makeFixture({ repositoryObservation: { ...originalRepositoryObservation, branch: "other" } });
    try {
      const url = `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`;
      const response = await fixture.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${fixture.token}` } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "RECOVERY_ORIGINAL_REPOSITORY_OBSERVATION_MISMATCH" });
    } finally { await fixture.app.close(); }
  });

  it("rejects continuation from an original observation when the registered location revision advanced", async () => {
    const fixture = await makeFixture({ repositoryObservation: originalRepositoryObservation, observedLocationRevision: 3 });
    try {
      const url = `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`;
      const response = await fixture.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${fixture.token}` } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "RECOVERY_ORIGINAL_REPOSITORY_LOCATION_STALE" });
    } finally { await fixture.app.close(); }
  });

  it("will not project a recoverable Run after the Writer terminal evidence has reached the ledger", async () => {
    const fixture = await makeFixture({ repositoryObservation: originalRepositoryObservation });
    try {
      await recordWriterLeaseTerminal(fixture.ledger, {
        organizationId, workspaceId, repositoryBindingId, leaseId,
        expectedEpoch: fixture.lease.epoch, expectedFencingToken: fixture.lease.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(fixture.lease),
        terminalProofDigest: "e".repeat(64), changedPathsDigest: "f".repeat(64),
        candidateContentDigest: "1".repeat(64), canonicalHead: head, executionStatus: "completed",
      });
      const url = `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`;
      const response = await fixture.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${fixture.token}` } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "RECOVERY_RUN_ALREADY_TERMINAL" });
    } finally { await fixture.app.close(); }
  });

  it("fails closed for an old receipt missing Session identity", async () => {
    const fixture = await makeFixture({ receiptSessionId: null });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "RECOVERY_ADMISSION_SESSION_BINDING_UNAVAILABLE" });
    await fixture.app.close();
  });

  it("returns a distinct conflict when root lease history has ambiguous append order", async () => {
    const fixture = await makeFixture();
    vi.spyOn(fixture.ledger, "listEvents").mockRejectedValue(new CloudDomainError(
      "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", "ambiguous append order", 409,
    ));
    const response = await fixture.app.inject({
      method: "GET", url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS" });
    await fixture.app.close();
  });

  it("rejects a request from a different current control session", async () => {
    const fixture = await makeFixture();
    const otherSessionId = "15151515-1515-4515-8515-151515151515";
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${otherSessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "RECOVERY_SESSION_BINDING_MISMATCH" });
    await fixture.app.close();
  });

  it("reads a successor only after Cloud revalidates its exact root and keeps custody unchanged", async () => {
    vi.mocked(verifyGoalContinuationSuccessorJobLineageV1).mockReset().mockResolvedValue("root-intent");
    const fixture = await makeFixture({ projectRef: "root-intent", successor: true });
    const before = await fixture.ledger.listEvents({ organizationId, workspaceId, repositoryBindingId });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ executionAuthority: false, automaticContinuation: false, noRunOrLeaseCreated: true });
    expect(verifyGoalContinuationSuccessorJobLineageV1).toHaveBeenCalledTimes(1);
    expect(await fixture.ledger.listEvents({ organizationId, workspaceId, repositoryBindingId })).toEqual(before);
    await fixture.app.close();
  });

  it("preserves the explicit ambiguous-order reason from successor lineage verification", async () => {
    vi.mocked(verifyGoalContinuationSuccessorJobLineageV1).mockReset().mockRejectedValue(
      new CloudDomainError("WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", "ambiguous append order", 409),
    );
    const fixture = await makeFixture({ projectRef: "root-intent", successor: true });
    const response = await fixture.app.inject({
      method: "GET", url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS" });
    await fixture.app.close();
  });

  it.each([null, "other-root"])("rejects a successor when the verifier returns %s", async verifiedRoot => {
    vi.mocked(verifyGoalContinuationSuccessorJobLineageV1).mockReset().mockResolvedValue(verifiedRoot);
    const fixture = await makeFixture({ projectRef: "root-intent", successor: true });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "RECOVERY_SESSION_BINDING_MISMATCH" });
    await fixture.app.close();
  });

  it("rejects Session drift inside the lineage transaction before asking the verifier", async () => {
    vi.mocked(verifyGoalContinuationSuccessorJobLineageV1).mockReset().mockResolvedValue("root-intent");
    const fixture = await makeFixture({ projectRef: "root-intent", successor: true, transactionSessionDrift: true });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(verifyGoalContinuationSuccessorJobLineageV1).not.toHaveBeenCalled();
    await fixture.app.close();
  });

  it("rejects Job observation drift inside the lineage transaction", async () => {
    vi.mocked(verifyGoalContinuationSuccessorJobLineageV1).mockReset().mockResolvedValue("root-intent");
    const fixture = await makeFixture({ projectRef: "root-intent", successor: true, transactionJobDrift: true });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(verifyGoalContinuationSuccessorJobLineageV1).not.toHaveBeenCalled();
    await fixture.app.close();
  });

  it("does not treat a successor as a root just because its Intent matches projectRef", async () => {
    vi.mocked(verifyGoalContinuationSuccessorJobLineageV1).mockReset().mockResolvedValue(null);
    const fixture = await makeFixture({ projectRef: intentId, successor: true });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(verifyGoalContinuationSuccessorJobLineageV1).toHaveBeenCalledTimes(1);
    await fixture.app.close();
  });

  it("does not trust a caller-supplied successor root", async () => {
    const fixture = await makeFixture({ projectRef: "root-intent", successor: true });
    const response = await fixture.app.inject({
      method: "GET",
      url: `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}&verifiedSuccessorRootIntentId=root-intent`,
      headers: { authorization: `Bearer ${fixture.token}` },
    });
    expect(response.statusCode).toBe(400);
    await fixture.app.close();
  });
});

describe("dispatched execution reconciliation readback", () => {
  const scope = { organizationId, workspaceId, repositoryBindingId };
  const readbackPath = `/v1/engineering-execution-jobs/${jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${sessionId}&executionRunId=${executionRunId}`;
  const reconciliationPath = readbackPath + "&mode=dispatched-reconciliation";
  const approvedRelativePath = "Tests/FeatureTests.swift";

  function expiredLease() {
    const now = Date.now();
    return {
      issuedAt: new Date(now - 180_000).toISOString(),
      renewBy: new Date(now - 120_000).toISOString(),
      expiresAt: new Date(now - 60_000).toISOString(),
    };
  }

  it("shows the pending fence and then the durable fence while preserving the original Job and lease", async () => {
    const fixture = await makeFixture({ role: "workspace_owner", approvedPaths: [approvedRelativePath], leaseOverrides: expiredLease() });
    const headers = { authorization: `Bearer ${fixture.token}` };
    try {
      const before = await fixture.ledger.listEvents(scope);
      const pending = await fixture.app.inject({ method: "GET", url: reconciliationPath, headers });
      expect(pending.statusCode).toBe(200);
      expect(pending.json()).toMatchObject({
        messageType: "execution.run.dispatched-reconciliation.readback",
        jobId,
        executionRunId,
        leaseId,
        approvedRelativePath,
        custody: { status: "FENCE_REQUIRED", recoveryId: null, currentEpoch: 1, currentFencingToken: 1 },
        executionAuthority: false,
      });
      expect(pending.json()).not.toHaveProperty("admission");
      expect(await fixture.ledger.listEvents(scope)).toEqual(before);

      await recoverOrphanedWriter(fixture.ledger, {
        ...scope,
        actorUserId: userId,
        leaseId,
        expectedEpoch: fixture.lease.epoch,
        expectedFencingToken: fixture.lease.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(fixture.lease),
        canonicalHead: head,
        canonicalStatusDigest: statusDigest,
        fencedWorktreeDigests: ["d".repeat(64)],
        overlappingPaths: [],
        idempotencyKey: "dispatched-reconciliation-api-test",
      });
      const fencedEvents = await fixture.ledger.listEvents(scope);
      const fenced = await fixture.app.inject({ method: "GET", url: reconciliationPath, headers });
      expect(fenced.statusCode).toBe(200);
      expect(fenced.json()).toMatchObject({
        jobId, executionRunId, leaseId, approvedRelativePath, executionAuthority: false,
        custody: { status: "FENCED", recoveryId: expect.any(String), currentEpoch: 2, currentFencingToken: 2 },
      });
      expect(fenced.json()).not.toHaveProperty("admission");
      expect(await fixture.ledger.listEvents(scope)).toEqual(fencedEvents);
      const ordinary = await fixture.app.inject({ method: "GET", url: readbackPath, headers });
      expect(ordinary.statusCode).toBe(409);
      expect(ordinary.json()).toEqual({ error: "RECOVERY_LEASE_NOT_ACTIVE" });
    } finally {
      await fixture.app.close();
    }
  });

  it("requires workspace administration and rejects multiple approved paths or retained run evidence", async () => {
    for (const entry of [
      { options: { approvedPaths: [approvedRelativePath] }, status: 403, error: "MEMBERSHIP_NOT_AUTHORIZED" },
      { options: { role: "workspace_owner" }, status: 409, error: "DISPATCHED_RECONCILIATION_SINGLE_PATH_REQUIRED" },
      { options: { role: "workspace_owner", approvedPaths: [approvedRelativePath], hasRunEvidence: true }, status: 409, error: "DISPATCHED_RECONCILIATION_CONFLICTING_EVIDENCE" },
    ]) {
      const fixture = await makeFixture({ ...entry.options, leaseOverrides: expiredLease() });
      try {
        const response = await fixture.app.inject({
          method: "GET", url: reconciliationPath, headers: { authorization: `Bearer ${fixture.token}` },
        });
        expect(response.statusCode).toBe(entry.status);
        expect(response.json()).toEqual({ error: entry.error });
        expect(await fixture.ledger.listEvents(scope)).toHaveLength(1);
      } finally {
        await fixture.app.close();
      }
    }
  });
});
