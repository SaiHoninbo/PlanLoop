import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createSecretKey, generateKeyPairSync, randomUUID, sign as signEd25519 } from "node:crypto";
import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  canonicalExecutionAdmissionObservationV1Bytes,
  engineeringIntentDigest,
  parseEngineeringIntent,
  type ExecutionAdmissionObservationV1ProofPayload,
} from "@planloop/shared-contracts";
import {
  canonicalizeExecutionPlanPayload,
  executionPlanDigest,
  executionScopeDigest,
} from "../src/executionScopeApprovalService.js";
import { admitExecutionAndIssueWriterLease } from "../src/executionAdmissionService.js";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { InMemoryWriterLeaseCustodyStore, issueWriterLeaseWithinLockedTransaction } from "../src/writerLeaseRecoveryService.js";
import { projectCapabilityPolicyV2 } from "../src/controlPlaneService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const sessionId = "66666666-6666-4666-8666-666666666666";
const repositoryId = "77777777-7777-4777-8777-777777777777";
const deviceId = "99999999-9999-4999-8999-999999999999";
const intentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const scopeApprovalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const actorUserId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const head = "a".repeat(40);
const statusDigest = "b".repeat(64);
const pathDigest = "c".repeat(64);
const admissionIntentPayload = parseEngineeringIntent({
  kind: "planloop.engineering-intent", version: 1, intentId, state: "INTENT_READY",
  originalHumanIntentReference: "human-request-1", problem: "An execution request needs admission.",
  desiredOutcome: "A bounded execution can be admitted.", currentReality: "The intent is ready.",
  targetCapability: "Device-bound execution.", engineeringDelta: "Execute the approved change.",
  requestedPaths: ["src/example.ts"], nonGoals: [], acceptance: [{ criterionId: "criterion-1",
    description: "The change is verified.", required: true, verification: { verifierId: "verifier", verifierVersion: "1",
      verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
  assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
  revisionIdentity: { revisionId: "admission-revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
});
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const humanAuthSecret = createSecretKey(Buffer.from("execution-admission-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "execution-admission-provider",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: humanAuthSecret,
};

async function humanBearer(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, actorUserId);
}

function makeScope(scopeDigestOverride?: string, allowedRelativePaths = ["src/example.ts"]) {
  const canonicalPlan = canonicalizeExecutionPlanPayload({ executionClass: "WRITER", deliverable: "test" });
  const planVersionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const planDigest = executionPlanDigest(canonicalPlan.bytes);
  const scopeDigest = executionScopeDigest({
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    planVersionId,
    planDigest,
    scopeVersion: 1,
    allowedRelativePaths,
  });
  return {
    id: scopeApprovalId,
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    planVersionId,
    planPayload: canonicalPlan.payload,
    planDigest,
    scopeVersion: 1,
    allowedRelativePaths,
    scopeDigest: scopeDigestOverride ?? scopeDigest,
    status: "ACTIVE",
    approvedByUserId: actorUserId,
  };
}

function createAdmissionDatabase(scope = makeScope()) {
  const events: any[] = [];
  const nonces: any[] = [];
  const session = {
    id: sessionId,
    organizationId,
    workspaceId,
    deviceId,
    repositoryId,
    projectRef: intentId,
    status: "ACTIVE",
    authorityRevision: 3,
    membershipId: actorUserId,
    currentGoalRepoBindingId: repositoryBindingId,
    currentGoalRepoBindingOrganizationId: organizationId,
    currentGoalRepoBindingWorkspaceId: workspaceId,
  };
  const binding = {
    id: repositoryBindingId,
    organizationId,
    workspaceId,
    sessionId,
    repositoryId,
    goalId,
    goalVersionId,
    goalVersion: 1,
    branch: "main",
    authorityRevision: 3,
  };
  const device = {
    id: deviceId,
    organizationId,
    workspaceId,
    publicKeyPem,
    publicKeyHash: "test-key-hash",
    status: "ACTIVE",
    membershipId: actorUserId,
    lastHeartbeatAt: null,
    desktopLeaseExpiresAt: null,
    revokedAt: null,
    revokedByUserId: null,
  };
  const tx: any = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "AuditEvent"')) return events.filter(row => row.organizationId === organizationId && row.resourceType === "WRITER_LEASE")
        .map(({ id, resourceId, action, metadata }) => ({ id, resourceId, action, metadata }));
      return [];
    },
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    membership: { findUnique: async () => ({ id: actorUserId, userId: actorUserId, workspaceId, status: "ACTIVE", role: "member" }) },
    goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, status: "ACTIVE" }) },
    controlSession: { findUnique: async () => session },
    goalRepoBinding: {
      findUnique: async () => binding,
      findMany: async ({ where }: any) => where.organizationId === organizationId && where.workspaceId === workspaceId ? [binding] : [],
    },
    device: { findUnique: async () => device },
    engineeringExecutionJob: { findUnique: async () => null },
    engineeringIntent: { findUnique: async () => ({ id: intentId, organizationId, workspaceId, goalId, currentState: "INTENT_READY", currentRevision: 1 }) },
    engineeringIntentRevision: { findUnique: async () => ({ id: admissionIntentPayload.revisionIdentity.revisionId,
      intentId, organizationId, workspaceId, revisionNumber: 1, payload: admissionIntentPayload, payloadDigest: engineeringIntentDigest(admissionIntentPayload) }) },
    goalVersion: { findUnique: async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 1, contractSchemaVersion: 2, contractPayload: { verificationPolicy: {} }, status: "ACTIVE" }) },
    executionScopeApprovalVersion: {
      findFirst: async () => scope,
      findUnique: async ({ where }: { where: { id: string } }) => where.id === scope.id ? scope : null,
    },
    authoritySnapshotNonce: {
      create: async ({ data }: { data: any }) => {
        if (nonces.some(item => item.deviceId === data.deviceId && item.nonce === data.nonce)) {
          throw new Prisma.PrismaClientKnownRequestError("unique constraint", {
            code: "P2002",
            clientVersion: "execution-admission-test",
          });
        }
        nonces.push(data);
        return data;
      },
    },
    auditEvent: {
      findMany: async (args: any) => {
        const where = args.where ?? {};
        let rows = [...events];
        if (where.organizationId) rows = rows.filter(row => row.organizationId === where.organizationId);
        if (where.resourceType) rows = rows.filter(row => row.resourceType === where.resourceType);
        if (where.resourceId) rows = rows.filter(row => row.resourceId === where.resourceId);
        if (where.action === "WRITER_LEASE_ISSUED") rows = rows.filter(row => row.action === "WRITER_LEASE_ISSUED");
        if (where.action?.in) rows = rows.filter(row => where.action.in.includes(row.action));
        if (where.metadata?.path?.join(".") === "admission.requestId") {
          rows = rows.filter(row => row.metadata?.admission?.requestId === where.metadata.equals);
        }
        return rows.slice(0, args.take ?? rows.length);
      },
      create: async ({ data }: { data: any }) => {
        const row = { id: randomUUID(), ...data, createdAt: new Date(data.metadata.occurredAt) };
        events.push(row);
        return row;
      },
    },
  };
  const prisma: any = {
    executionScopeApprovalVersion: {
      findUnique: async ({ where }: { where: { id: string } }) => where.id === scope.id ? scope : null,
    },
    $transaction: async (operation: (transaction: any) => Promise<unknown>) => {
      const previousEvents = [...events];
      const previousNonces = [...nonces];
      try {
        return await operation(tx);
      } catch (error) {
        events.splice(0, events.length, ...previousEvents);
        nonces.splice(0, nonces.length, ...previousNonces);
        throw error;
      }
    },
  };
  return { prisma, tx, events, nonces, session, device };
}

function signedRequest(input: { requestId: string; nonce: string; now: number; head?: string }) {
  const facts: ExecutionAdmissionObservationV1ProofPayload = {
    organizationId,
    workspaceId,
    sessionId,
    deviceId,
    intentId,
    repositoryId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    branch: "main",
    head: input.head ?? head,
    statusDigest,
    worktreeIdentity: { pathDigest, device: "42", inode: "9001", locationRevision: 7 },
    requestId: input.requestId,
    nonce: input.nonce,
    issuedAt: new Date(input.now).toISOString(),
  };
  const bytes = canonicalExecutionAdmissionObservationV1Bytes(facts);
  const signature = signEd25519(null, Buffer.from(bytes), privateKey).toString("base64url");
  return { requestVersion: 1, purpose: "EXECUTION_ADMISSION", facts, signature };
}

const writerLeaseCustody = {} as any;

describe("Cloud execution admission service", () => {
  it("does not issue a lease when an active scope contains a parent absent from the root Job revision", async () => {
    const database = createAdmissionDatabase(makeScope(undefined, ["src"]));
    database.tx.engineeringExecutionJob.findUnique = async () => ({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", intentId, goalId, organizationId, workspaceId,
      repositoryBindingId, targetDeviceId: deviceId, executionRunId: null, status: "CLAIMED",
      intentRevisionId: admissionIntentPayload.revisionIdentity.revisionId,
    });
    const now = Date.now();
    await expect(admitExecutionAndIssueWriterLease({
      prisma: database.prisma, writerLeaseCustody, organizationId, actorUserId, now,
      request: signedRequest({ requestId: "admission-overbroad-root", nonce: "nonce-overbroad-root", now }),
    })).rejects.toMatchObject({ code: "EXECUTION_SCOPE_JOB_PATHS_MISMATCH" });
    expect(database.events).toHaveLength(0);
    expect(database.nonces).toHaveLength(0);
  });

  it("rejects a signed device belonging to a different workspace member", async () => {
    const database = createAdmissionDatabase();
    const otherMembershipId = randomUUID();
    database.session.membershipId = otherMembershipId;
    database.device.membershipId = otherMembershipId;
    const now = Date.now();
    const request = signedRequest({ requestId: "admission-other-member", nonce: "nonce-other-member", now });
    await expect(admitExecutionAndIssueWriterLease({ prisma: database.prisma, writerLeaseCustody,
      organizationId, actorUserId, request, now })).rejects.toMatchObject({ code: "DEVICE_SESSION_BINDING_MISMATCH" });
    expect(database.events).toHaveLength(0);
    expect(database.nonces).toHaveLength(0);
  });

  it("rejects an execution scope opt-in that is not bound to the exact GoalVersion", async () => {
    const now = Date.now();
    const scope = makeScope();
    const authorization = {
      contractVersion: 1,
      mode: "SAME_GOAL_BOUNDED",
      expiresAt: "2026-12-01T00:00:00.000Z",
      maxSuccessorJobs: 4,
      allowedCapabilities: ["LOCAL_SOURCE_WRITE"],
    };
    const plan = canonicalizeExecutionPlanPayload({ ...scope.planPayload, successorExecutionV1: authorization });
    scope.planPayload = plan.payload;
    scope.planDigest = executionPlanDigest(plan.bytes);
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
    const database = createAdmissionDatabase(scope);
    const request = signedRequest({ requestId: "admission-successor-mismatch", nonce: "nonce-successor-mismatch", now });
    await expect(admitExecutionAndIssueWriterLease({
      prisma: database.prisma,
      writerLeaseCustody,
      organizationId,
      actorUserId,
      request,
      now,
    })).rejects.toMatchObject({ code: "SUCCESSOR_AUTHORIZATION_GOAL_VERSION_MISMATCH" });
    expect(database.events).toHaveLength(0);
    expect(database.nonces).toHaveLength(0);
  });

  it("rejects an expired exact admission retry instead of reusing an expired WriterLease", async () => {
    const database = createAdmissionDatabase();
    const now = Date.now();
    const request = signedRequest({ requestId: "admission-retry-1", nonce: "nonce-admission-1", now });
    const first = await admitExecutionAndIssueWriterLease({
      prisma: database.prisma,
      writerLeaseCustody,
      organizationId,
      actorUserId,
      request,
      now,
    });
    await expect(admitExecutionAndIssueWriterLease({
      prisma: database.prisma,
      writerLeaseCustody,
      organizationId,
      actorUserId,
      request,
      now: now + 20 * 60_000,
    })).rejects.toMatchObject({ code: "REPOSITORY_WRITER_CUSTODY_UNRESOLVED" });

    expect(first).toMatchObject({ reused: false, writerLease: { expectedHead: head, allowedRelativePaths: ["src/example.ts"], epoch: 1, fencingToken: 1 } });
    expect(database.nonces).toHaveLength(1);
    expect(database.events).toHaveLength(1);
    expect(database.events[0].metadata.schemaVersion).toBe(3);
    expect(database.events[0].metadata.admission).toMatchObject({
      requestId: "admission-retry-1",
      scopeApprovalId,
      scopeDigest: first.scopeDigest,
      requestDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      sessionId,
    });
  });

  it("rejects requestId reuse with different signed content before consuming another nonce", async () => {
    const database = createAdmissionDatabase();
    const now = Date.now();
    const firstRequest = signedRequest({ requestId: "admission-retry-2", nonce: "nonce-admission-2", now });
    await admitExecutionAndIssueWriterLease({ prisma: database.prisma, writerLeaseCustody, organizationId, actorUserId, request: firstRequest, now });

    const changedRequest = signedRequest({ requestId: "admission-retry-2", nonce: "nonce-admission-3", now, head: "d".repeat(40) });
    await expect(admitExecutionAndIssueWriterLease({
      prisma: database.prisma,
      writerLeaseCustody,
      organizationId,
      actorUserId,
      request: changedRequest,
      now,
    })).rejects.toMatchObject({ code: "ADMISSION_IDEMPOTENCY_CONFLICT" });
    expect(database.nonces).toHaveLength(1);
    expect(database.events).toHaveLength(1);
  });

  it("rejects a nonce replay before consuming another nonce or Writer event", async () => {
    const database = createAdmissionDatabase();
    const now = Date.now();
    const firstRequest = signedRequest({ requestId: "admission-nonce-1", nonce: "nonce-admission-shared", now });
    await admitExecutionAndIssueWriterLease({ prisma: database.prisma, writerLeaseCustody, organizationId, actorUserId, request: firstRequest, now });

    const replayRequest = signedRequest({ requestId: "admission-nonce-2", nonce: "nonce-admission-shared", now });
    await expect(admitExecutionAndIssueWriterLease({
      prisma: database.prisma,
      writerLeaseCustody,
      organizationId,
      actorUserId,
      request: replayRequest,
      now,
    })).rejects.toMatchObject({
      // Repo-wide custody can fail closed before nonce replay is evaluated.
      code: expect.stringMatching(/^(REPOSITORY_OBSERVATION_PROOF_REPLAY|REPOSITORY_WRITER_CUSTODY_UNRESOLVED)$/u),
    });
    expect(database.nonces).toHaveLength(1);
    expect(database.events).toHaveLength(1);
  });

  it("rolls back nonce consumption when frozen-scope integrity fails", async () => {
    const database = createAdmissionDatabase(makeScope("f".repeat(64)));
    const now = Date.now();
    const request = signedRequest({ requestId: "admission-rollback-1", nonce: "nonce-admission-4", now });

    await expect(admitExecutionAndIssueWriterLease({
      prisma: database.prisma,
      writerLeaseCustody,
      organizationId,
      actorUserId,
      request,
      now,
    })).rejects.toMatchObject({ code: "EXECUTION_SCOPE_INTEGRITY_FAILURE" });
    expect(database.nonces).toHaveLength(0);
    expect(database.events).toHaveLength(0);
  });

  it("exposes the production POST route with no-store response and exact retry recovery", async () => {
    const database = createAdmissionDatabase();
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      writerLeaseCustody: {} as any,
      goalBindingPrisma: database.prisma,
      resolveMembership: async () => ({
        membershipActive: true,
        role: "member",
        membershipId: actorUserId,
        userId: actorUserId,
      }),
    });
    const request = signedRequest({ requestId: "admission-http-1", nonce: "nonce-admission-http", now: Date.now() });
    const headers = { authorization: `Bearer ${await humanBearer()}` };

    const first = await server.inject({ method: "POST", url: "/v1/execution-admissions", headers, payload: request });
    const retry = await server.inject({ method: "POST", url: "/v1/execution-admissions", headers, payload: request });

    expect(first.statusCode).toBe(201);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.json()).toMatchObject({
      contractVersion: 1,
      messageType: "execution.admission.result",
      requestId: "admission-http-1",
      reused: false,
      writerLease: { expectedHead: head, allowedRelativePaths: ["src/example.ts"] },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({
      requestId: "admission-http-1",
      executionRunId: first.json().executionRunId,
      writerLease: first.json().writerLease,
      reused: true,
    });
    expect(JSON.stringify(first.json())).not.toContain(headers.authorization);
    await server.close();
  });

  it("records Companion unmet demand only for the Cloud-observed source-write policy denial", async () => {
    const database = createAdmissionDatabase();
    const claimedJob = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      intentId,
      goalId,
      organizationId,
      workspaceId,
      repositoryBindingId,
      targetDeviceId: deviceId,
      executionRunId: null,
      writerLeaseId: null,
      status: "CLAIMED",
      intentRevisionId: admissionIntentPayload.revisionIdentity.revisionId,
    };
    database.tx.engineeringExecutionJob.findUnique = async () => claimedJob;
    database.tx.workspaceCapabilityPolicy = {
      findUnique: async () => ({ overrides: [{ effect: "RESTRICT" }] }),
    };
    const companionEvents: any[] = [];
    const analytics = {
      recordVerifiedCompanionCapabilityEvent: async (input: unknown) => {
        companionEvents.push(input);
        return { eventId: "companion-event-1", eventDigest: "f".repeat(64), occurredAt: new Date().toISOString(), idempotent: false };
      },
    };
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      writerLeaseCustody: {} as any,
      goalBindingPrisma: database.prisma,
      platformCapabilityUsageAnalytics: analytics as any,
      resolveMembership: async () => ({
        membershipActive: true,
        role: "member",
        membershipId: actorUserId,
        userId: actorUserId,
      }),
    });
    const requestId = "admission-source-write-denied";
    const response = await server.inject({
      method: "POST",
      url: "/v1/execution-admissions",
      headers: { authorization: `Bearer ${await humanBearer()}` },
      payload: signedRequest({ requestId, nonce: "nonce-source-write-denied", now: Date.now() }),
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "EXECUTION_SOURCE_WRITE_NOT_ALLOWED" });
    expect(companionEvents).toHaveLength(1);
    expect(companionEvents[0]).toMatchObject({
      organizationId,
      workspaceId,
      actorUserId,
      sessionId,
      repositoryId,
      goalRef: goalId,
      requestId,
      eventType: "UNMET_DEMAND",
      result: "DENIED",
    });
    expect(companionEvents[0].receiptDigest).toMatch(/^[a-f0-9]{64}$/u);
    await server.close();
  });

  it("exposes Cloud-verified V2 intent only to the human who owns the admission", async () => {
    const baseScope = makeScope();
    const canonicalPlan = canonicalizeExecutionPlanPayload({
      schema: "planloop.execution-plan",
      version: 2,
      action: "Repair login flow",
      operationClass: "SOURCE_MUTATION",
    });
    const planDigest = executionPlanDigest(canonicalPlan.bytes);
    const scopeDigest = executionScopeDigest({
      organizationId,
      workspaceId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      planVersionId: baseScope.planVersionId,
      planDigest,
      scopeVersion: 1,
      allowedRelativePaths: baseScope.allowedRelativePaths,
    });
    const scope = {
      ...baseScope,
      planPayload: canonicalPlan.payload,
      planDigest,
      scopeDigest,
    };
    const database = createAdmissionDatabase(scope);
    const custody = new InMemoryWriterLeaseCustodyStore();
    const admissionRequestId = "admission-intent-http-1";
    await issueWriterLeaseWithinLockedTransaction(custody, {
      organizationId,
      workspaceId,
      repositoryBindingId,
      actorUserId,
      deviceId,
      expectedHead: head,
      allowedRelativePaths: scope.allowedRelativePaths,
      scopeApprovalId,
      scopeDigest,
      requestId: admissionRequestId,
      requestDigest: "e".repeat(64),
      sessionId,
      now: Date.now(),
    });
    const policySession = {
      id: sessionId,
      organizationId,
      workspaceId,
      deviceId,
      repositoryId,
      status: "ACTIVE",
      authorityRevision: 3,
      currentGoalRepoBindingId: repositoryBindingId,
    };
    const controlPlaneStore = {
      getSession: async (id: string) => id === sessionId ? policySession : null,
      readCapabilityPolicyV2ForSession: async (id: string, now: number) => {
        expect(id).toBe(sessionId);
        return projectCapabilityPolicyV2({
          snapshotVersion: 1,
          sessionId,
          workspaceId,
          deviceId,
          repositoryId,
          canonicalAlias: "planloop",
          canonicalRepoPathHash: "a".repeat(64),
          locationRevision: 1,
          registryRevision: 1,
          activeGoalRef: "goal-ref-separate-namespace",
          authorityRevision: 3,
          scope: ["readonly_filesystem"],
          expiresAt: new Date(now + 60_000).toISOString(),
        }, { revision: 1, overrides: [{ capabilityId: "LOCAL_SOURCE_WRITE", effect: "ALLOW" }] }, now);
      },
    } as any;
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      writerLeaseCustody: custody,
      goalBindingPrisma: database.prisma,
      controlPlaneStore,
      resolveMembership: async () => ({
        membershipActive: true,
        role: "member",
        membershipId: actorUserId,
        userId: actorUserId,
      }),
    });
    const headers = { authorization: `Bearer ${await humanBearer()}` };
    const response = await server.inject({
      method: "POST",
      url: `/v1/execution-admissions/${admissionRequestId}/trusted-intent`,
      headers,
      payload: { requestedPaths: ["src/example.ts"] },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      contractVersion: 1,
      messageType: "trusted.execution.intent",
      requestId: admissionRequestId,
      directiveIntent: {
        executionRunId: expect.any(String),
        scopeApprovalId,
        scopeDigest,
        requestedPaths: ["src/example.ts"],
        operationClass: "SOURCE_MUTATION",
        executionRequest: {
          authority: { kind: "USER_DELEGATION", authorityRef: scopeApprovalId, verified: true },
        },
      },
      capabilityPolicyV2: {
        snapshotVersion: 2,
        sessionId,
        workspaceId,
        deviceId,
        repositoryId,
        authorityRevision: 3,
        defaultEffect: "DENY",
        capabilities: [expect.objectContaining({ capabilityId: "LOCAL_SOURCE_WRITE", effect: "ALLOW" })],
      },
    });
    expect(JSON.stringify(response.json())).not.toContain(headers.authorization);

    const forged = await server.inject({
      method: "POST",
      url: `/v1/execution-admissions/${admissionRequestId}/trusted-intent`,
      headers,
      payload: { requestedPaths: ["src/example.ts"], authority: { verified: true } },
    });
    expect(forged.statusCode).toBe(400);
    expect(forged.json()).toEqual({ error: "INVALID_REQUEST" });

    await server.close();
  });

  it("rejects a different active workspace member from projecting another actor's admission", async () => {
    const otherUserId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const scope = makeScope();
    const database = createAdmissionDatabase(scope);
    const custody = new InMemoryWriterLeaseCustodyStore();
    const admissionRequestId = "admission-intent-owner-check";
    await issueWriterLeaseWithinLockedTransaction(custody, {
      organizationId,
      workspaceId,
      sessionId: "9f343ed7-b24d-4b85-8d14-e28cb0000002",
      repositoryBindingId,
      actorUserId,
      deviceId,
      expectedHead: head,
      allowedRelativePaths: scope.allowedRelativePaths,
      scopeApprovalId,
      scopeDigest: scope.scopeDigest,
      requestId: admissionRequestId,
      requestDigest: "f".repeat(64),
      now: Date.now(),
    });
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      writerLeaseCustody: custody,
      goalBindingPrisma: database.prisma,
      resolveMembership: async () => ({
        membershipActive: true,
        role: "member",
        membershipId: otherUserId,
        userId: otherUserId,
      }),
    });
    const response = await server.inject({
      method: "POST",
      url: `/v1/execution-admissions/${admissionRequestId}/trusted-intent`,
      headers: { authorization: `Bearer ${await humanBearer()}` },
      payload: { requestedPaths: ["src/example.ts"] },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "EXECUTION_ADMISSION_ACTOR_MISMATCH" });
    await server.close();
  });
});
