import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createHash, createSecretKey, generateKeyPairSync, randomUUID, sign as signBytes } from "node:crypto";
import fs from "node:fs/promises";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SignJWT } from "jose";
import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { candidateContentIdentityV1Digest, canonicalEngineeringWorkStatusObservationBytes, canonicalEngineeringWorkStatusObservationV2Bytes, canonicalExecutionAdmissionObservationV1Bytes, canonicalGoalVersionBytes, computePayloadDigest, computeWriterLeaseDigest, engineeringIntentDigest, engineeringIntentToGoalContractPayloadV2, GOAL_CONTRACT_SCHEMA_VERSION_V2, type ExecutionAdmissionObservationV1ProofPayload, type GoalContractPayload, type EngineeringWorkStatusObservationV2ProofPayload } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryAuthoritySnapshotStore } from "../src/authoritySnapshotService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { createEngineeringIntent, linkEngineeringIntentGoal } from "../src/engineeringIntentService.js";
import { admitExecutionAndIssueWriterLease } from "../src/executionAdmissionService.js";
import { canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "../src/executionScopeApprovalService.js";
import { claimPendingEngineeringExecutionJob, persistEngineeringExecutionTerminalResult } from "../src/engineeringExecutionJobService.js";
import { PrismaWriterLeaseCustodyStore, recordWriterLeaseTerminal } from "../src/writerLeaseRecoveryService.js";
import {
  InMemoryControlPlaneStore,
  bindRepository,
  createControlSession,
  issueReadonlyCapability,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { HttpControlPlaneClient } from "../../../components/planloop-mcp/src/controlPlaneClient.js";
import { createReadonlyApp } from "../../../components/planloop-mcp/src/index.js";
import { parseConfig } from "../../../components/planloop-mcp/src/config.js";
import { computeMappingFingerprint } from "../../../components/planloop-mcp/src/localRootApprovals.js";
import { createPolicyContext } from "../../../components/planloop-mcp/src/policy.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const sessionId = "44444444-4444-4444-8444-444444444444";
const deviceId = "55555555-5555-4555-8555-555555555555";
const secret = createSecretKey(Buffer.from("engineering-work-status-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "provider-engineering-work-status",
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

async function parseMcpResponse(response: Response): Promise<{ result?: Record<string, any>; error?: unknown }> {
  const raw = await response.text();
  try { return JSON.parse(raw) as { result?: Record<string, any>; error?: unknown }; }
  catch {
    const line = raw.split(/\r?\n/).filter(candidate => candidate.startsWith("data:")).at(-1);
    if (!line) throw new Error(`MCP response did not contain JSON: ${raw}`);
    return JSON.parse(line.slice(5).trim()) as { result?: Record<string, any>; error?: unknown };
  }
}

async function token(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, actorUserId);
}

function persistence() {
  const state: any = {
    heads: new Map<string, any>(),
    revisions: new Map<string, any>(),
    decisions: new Map<string, any>(),
    audits: [] as any[],
    goals: new Map<string, any>(),
    goalVersions: new Map<string, any>(),
    controlSessions: [] as any[],
    goalRepoBindings: new Map<string, any>(),
    executionJobs: new Map<string, any>(),
    executionScopeApprovalVersions: new Map<string, any>(),
    workspaceCapabilityPolicies: new Map<string, { capabilityId: string; effect: "ALLOW" | "DENY" }[]>(),
    authoritySnapshotNonces: [] as any[],
  };
  const findExecutionJob = (where: Record<string, unknown>) => {
    if (typeof where.id === "string") return [...state.executionJobs.values()].find((row: any) => row.id === where.id) ?? null;
    if (typeof where.intentId === "string") return state.executionJobs.get(where.intentId) ?? null;
    return null;
  };
  const tx: any = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "EngineeringExecutionJob"') && sql.includes("FOR UPDATE SKIP LOCKED")) {
        const row = findExecutionJob({ id: values[0] });
        return row && (row.status === "PENDING" || row.status === "CLAIMED") ? [{ id: row.id }] : [];
      }
      if (sql.includes('FROM "AuditEvent"')) return state.audits.filter((row: any) => row.organizationId === organizationId && row.resourceType === "WRITER_LEASE")
        .map(({ id, resourceId, action, metadata }: any) => ({ id, resourceId, action, metadata }));
      return [];
    },
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    workspaceCapabilityPolicy: {
      findUnique: async ({ where, select }: any) => {
        const scope = where.workspaceId_organizationId;
        const overrides = state.workspaceCapabilityPolicies.get(`${scope.workspaceId}:${scope.organizationId}`);
        return overrides ? { overrides: overrides.filter((entry: { capabilityId: string }) =>
          entry.capabilityId === select.overrides.where.capabilityId) } : null;
      },
    },
    membership: { findUnique: async ({ where }: any) => where.userId_workspaceId?.userId === actorUserId && where.userId_workspaceId?.workspaceId === workspaceId ? { id: state.membershipId, userId: actorUserId, workspaceId, status: "ACTIVE", role: "workspace_owner" } : null },
    engineeringIntent: { findUnique: async ({ where }: any) => state.heads.get(where.id) ?? null, create: async ({ data }: any) => { state.heads.set(data.id, { ...data }); return data; }, update: async ({ where, data }: any) => Object.assign(state.heads.get(where.id), data) },
    engineeringIntentRevision: { findUnique: async ({ where }: any) => where.id
      ? [...state.revisions.values()].find((revision: any) => revision.id === where.id) ?? null
      : state.revisions.get(`${where.intentId_revisionNumber.intentId}:${where.intentId_revisionNumber.revisionNumber}`) ?? null,
      create: async ({ data }: any) => { state.revisions.set(`${data.intentId}:${data.revisionNumber}`, { ...data }); return data; } },
    engineeringProposalDecision: { findFirst: async ({ where }: any) => [...state.decisions.values()].find((row: any) => row.intentId === where.intentId && row.intentRevision === where.intentRevision) ?? null },
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    goalVersion: {
      findUnique: async ({ where }: any) => state.goalVersions.get(where.id) ?? null,
      findFirst: async ({ where }: any) => [...state.goalVersions.values()].find((row: any) =>
        row.goalId === where.goalId && row.organizationId === where.organizationId && row.workspaceId === where.workspaceId && row.status === where.status,
      ) ?? null,
    },
    controlSession: {
      findUnique: async ({ where }: any) => state.controlSessions.find((row: any) => row.id === where.id) ?? null,
      findMany: async ({ where }: any) => state.controlSessions.filter((row: any) =>
        row.organizationId === where.organizationId && row.workspaceId === where.workspaceId && row.projectRef === where.projectRef
          && row.membershipId === where.membershipId && row.status === where.status && row.currentGoalRepoBindingId !== null,
      ),
    },
    goalRepoBinding: {
      findUnique: async ({ where }: any) => state.goalRepoBindings.get(where.id) ?? null,
      findMany: async ({ where }: any) => [...state.goalRepoBindings.values()].filter((binding: any) =>
        binding.organizationId === where.organizationId && binding.workspaceId === where.workspaceId),
    },
    device: { findUnique: async ({ where }: any) => state.devices?.get(where.id) ?? null },
    executionScopeApprovalVersion: {
      findUnique: async ({ where }: any) => state.executionScopeApprovalVersions.get(where.id) ?? null,
      findFirst: async ({ where }: any) => [...state.executionScopeApprovalVersions.values()].find((row: any) =>
        row.repositoryBindingId === where.repositoryBindingId && row.status === where.status,
      ) ?? null,
    },
    workspaceCapabilityPolicy: {
      findUnique: async () => state.workspaceCapabilityPolicy ?? null,
    },
    authoritySnapshotNonce: {
      create: async ({ data }: any) => { state.authoritySnapshotNonces.push(data); return data; },
    },
    engineeringExecutionJob: {
      findUnique: async ({ where }: any) => findExecutionJob(where),
      findFirst: async ({ where }: any) => {
        const row = [...state.executionJobs.values()].find((job: any) => (!where.id || job.id === where.id) && job.organizationId === where.organizationId
          && job.workspaceId === where.workspaceId && job.intentId === where.intentId && job.targetDeviceId === where.targetDeviceId
          && job.repositoryBindingId === where.repositoryBindingId && (where.status?.in?.includes(job.status) ?? job.status === where.status));
        if (!row) return null;
        const revision = state.revisions.get(`${row.intentId}:1`);
        return { ...row, intentRevision: revision ? { id: revision.id, intentId: revision.intentId, payload: revision.payload, payloadDigest: revision.payloadDigest } : null };
      },
      create: async ({ data }: any) => {
        const row = { ...data, createdAt: new Date(), claimedAt: null, startedAt: null, terminalAt: null, terminalResult: null, updatedAt: new Date() };
        state.executionJobs.set(row.intentId, row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        const row = findExecutionJob(where);
        if (!row) return { count: 0 };
        for (const [key, expected] of Object.entries(where)) {
          if (key === "status" && typeof expected === "object" && expected !== null && "in" in expected) {
            if (!(expected as any).in.includes(row.status)) return { count: 0 };
          } else if (key === "terminalResult" && typeof expected === "object" && expected !== null
              && "equals" in expected && expected.equals === Prisma.DbNull) {
            if (row.terminalResult !== null) return { count: 0 };
          } else if (row[key] !== expected) return { count: 0 };
        }
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    auditEvent: {
      findUnique: async ({ where }: any) => state.audits.find((row: any) => row.id === where.id) ?? null,
      findMany: async ({ where = {}, take }: any) => {
        let rows = [...state.audits];
        if (where.organizationId) rows = rows.filter(row => row.organizationId === where.organizationId);
        if (where.resourceType) rows = rows.filter(row => row.resourceType === where.resourceType);
        if (where.resourceId) rows = rows.filter(row => row.resourceId === where.resourceId);
        if (typeof where.action === "string") rows = rows.filter(row => row.action === where.action);
        if (where.action?.in) rows = rows.filter(row => where.action.in.includes(row.action));
        if (where.metadata?.path) {
          const key = where.metadata.path.join(".");
          rows = rows.filter(row => key.split(".").reduce((value: any, part: string) => value?.[part], row.metadata) === where.metadata.equals);
        }
        return rows.slice(0, take ?? rows.length);
      },
      create: async ({ data }: any) => {
        const row = { id: randomUUID(), ...data, createdAt: new Date(data.metadata?.occurredAt ?? Date.now()) };
        state.audits.push(row);
        return row;
      },
    },
  };
  state.devices = new Map<string, any>();
  return { ...tx, state, $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

function draftPayload() {
  return {
    kind: "planloop.engineering-intent",
    version: 1,
    intentId: "intent-work-status-1",
    state: "INTENT_DRAFT",
    originalHumanIntentReference: "human-request-work-status-1",
    problem: "A Desktop session needs authoritative work status.",
    desiredOutcome: "The Desktop can safely display Cloud composition.",
    currentReality: "Only bounded readback facts are available.",
    targetCapability: "Authoritative engineering work status.",
    engineeringDelta: "Compose existing authority and evidence readbacks.",
    nonGoals: ["execution"],
    acceptance: [],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-work-status-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  };
}

function observationProof(input: {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  intentId: string;
  currentBranch: string;
  currentHead: string;
  currentStatusDigest: string;
  issuedAt?: string;
}) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const requestId = `observation-${randomUUID()}`;
  const nonce = `nonce-${randomUUID()}`;
  const issuedAt = input.issuedAt ?? new Date().toISOString();
  const payload = { ...input, requestId, nonce, issuedAt };
  const signature = signBytes(null, Buffer.from(canonicalEngineeringWorkStatusObservationBytes(payload)), privateKey).toString("base64url");
  return {
    device: {
      id: input.deviceId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      status: "ACTIVE" as const,
      membershipId: null,
      lastHeartbeatAt: null,
    },
    query: { ...payload, observationRequestId: requestId, observationNonce: nonce, observationIssuedAt: issuedAt, observationDeviceKeySignature: signature },
  };
}

function observationProofV2(input: Omit<EngineeringWorkStatusObservationV2ProofPayload, "requestId" | "nonce" | "issuedAt" | "proofVersion"> & { issuedAt?: string }) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const requestId = `observation-${randomUUID()}`;
  const nonce = `nonce-${randomUUID()}`;
  const issuedAt = input.issuedAt ?? new Date().toISOString();
  const payload: EngineeringWorkStatusObservationV2ProofPayload = { ...input, proofVersion: "V2", requestId, nonce, issuedAt };
  const signature = signBytes(null, Buffer.from(canonicalEngineeringWorkStatusObservationV2Bytes(payload)), privateKey).toString("base64url");
  return {
    device: {
      id: input.deviceId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      status: "ACTIVE" as const,
      membershipId: null,
      lastHeartbeatAt: null,
    },
    query: {
      ...payload,
      proofVersion: "V2" as const,
      observationRequestId: requestId,
      observationNonce: nonce,
      observationIssuedAt: issuedAt,
      observationDeviceKeySignature: signature,
      worktreePathDigest: payload.worktreeIdentity.pathDigest as string,
      worktreeDevice: payload.worktreeIdentity.device as string,
      worktreeInode: payload.worktreeIdentity.inode as string,
      worktreeLocationRevision: payload.worktreeIdentity.locationRevision as number,
    },
  };
}

describe("Engineering Work Status read-only API", () => {
  it("reads Cloud-authoritative work status through one bound MCP HTTP identity", async () => {
    const persistenceStore = persistence();
    persistenceStore.state.workspaceCapabilityPolicy = { overrides: [{ effect: "ALLOW" }] };
    const payload = {
      ...draftPayload(),
      state: "INTENT_READY" as const,
      requestedPaths: ["src/fixture.ts"],
      nonGoals: ["new execution runtime"],
      acceptance: [{
        criterionId: "criterion-work-status-e2e",
        description: "The terminal result reads back through the same Cloud-authoritative identity.",
        required: true,
        verification: {
          verifierId: "planloop.verifier",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: { mode: "bounded" },
          expectedResult: { outcome: "PASS" },
          freeFormCommand: false as const,
        },
      }],
    };
    await createEngineeringIntent(persistenceStore, actorUserId, {
      organizationId,
      workspaceId,
      payload,
      payloadDigest: engineeringIntentDigest(payload as any),
    });

    const membershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    persistenceStore.state.membershipId = membershipId;
    const repositoryId = "99999999-9999-4999-8999-999999999999";
    const endpointIdentity = "endpoint_identity_work_status_mcp_e2e";
    const remoteIdentity = "https://example.invalid/planloop.git";
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-work-status-mcp-"));
    const repositoryRoot = path.join(tempDir, "planloop");
    await fs.mkdir(repositoryRoot);
    await fs.writeFile(path.join(repositoryRoot, "IDENTITY.txt"), "planloop-work-status-mcp\n", "utf8");
    const canonicalRoot = await fs.realpath(repositoryRoot);
    const canonicalRepoPathHash = createHash("sha256").update(canonicalRoot).digest("hex");
    const rootStats = statSync(canonicalRoot, { bigint: true });
    const locationObservedAt = new Date();
    const mapping = {
      deviceId,
      workspaceId,
      logicalRepoId: repositoryId,
      alias: "planloop",
      absolutePath: canonicalRoot,
      status: "ACTIVE" as const,
      updatedAt: "2026-09-01T00:00:00.000Z",
      canonicalRepoPathHash,
      locationRevision: 1,
      registryRevision: 1,
      filesystemDeviceId: rootStats.dev.toString(),
      filesystemInode: rootStats.ino.toString(),
    };
    const mappingsFile = path.join(tempDir, "device-repo-mappings.json");
    const approvalsFile = path.join(tempDir, "local-root-approvals.json");
    await fs.writeFile(mappingsFile, `${JSON.stringify({ schemaVersion: 1, mappings: [mapping] })}\n`, "utf8");
    await fs.writeFile(approvalsFile, `${JSON.stringify({ schemaVersion: 1, approvals: [{
      deviceId: mapping.deviceId,
      workspaceId: mapping.workspaceId,
      logicalRepoId: mapping.logicalRepoId,
      alias: mapping.alias,
      mappingFingerprint: computeMappingFingerprint(mapping),
      mappingUpdatedAt: mapping.updatedAt,
      approvedAt: "2026-09-01T00:00:01.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    }] })}\n`, "utf8");

    const accessSecret = createSecretKey(Buffer.from("planloop-work-status-mcp-e2e-secret-32"));
    const accessProvider: ProviderCandidate = {
      id: "provider-engineering-work-status-cloudflare",
      organizationId,
      normalizedIssuer: "https://team.cloudflareaccess.com",
      canonicalAudience: "planloop-work-status-mcp-e2e",
      resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
      tenantClaimName: null,
      canonicalTenantClaimValue: null,
      jwksUri: "https://team.cloudflareaccess.com/.well-known/jwks.json",
      allowedAlgorithms: ["HS256"],
      enabled: true,
      verificationKey: accessSecret,
    };
    const assertion = await new SignJWT({ sub: actorUserId, type: "app" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(accessProvider.normalizedIssuer)
      .setAudience(accessProvider.canonicalAudience)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(accessSecret);

    const { privateKey: admissionPrivateKey, publicKey: admissionPublicKey } = generateKeyPairSync("ed25519");
    const admissionPublicKeyPem = admissionPublicKey.export({ type: "spki", format: "pem" }).toString();
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: deviceId, organizationId, workspaceId, membershipId, publicKeyPem: admissionPublicKeyPem, status: "ACTIVE", lastHeartbeatAt: null });
    persistenceStore.state.devices.set(deviceId, {
      id: deviceId,
      organizationId,
      workspaceId,
      membershipId,
      publicKeyPem: admissionPublicKeyPem,
      status: "ACTIVE",
      lastHeartbeatAt: null,
      desktopLeaseExpiresAt: null,
      revokedAt: null,
      revokedByUserId: null,
    });
    await devices.registerEndpointAtomically({ deviceId, organizationId, workspaceId, endpointIdentity });

    const controlPlane = new InMemoryControlPlaneStore();
    controlPlane.addMembership(membershipId);
    controlPlane.addRepository({
      id: repositoryId,
      organizationId,
      workspaceId,
      logicalKey: "planloop",
      displayName: "PlanLoop",
      normalizedRemoteIdentity: remoteIdentity,
      status: "ACTIVE",
    });
    controlPlane.addMembershipRepositoryAssignment(membershipId, repositoryId);
    controlPlane.addDeviceRepositoryDeclaration(membershipId, repositoryId, workspaceId, deviceId, {
      canonicalAlias: "planloop",
      canonicalRepoPathHash,
      locationRevision: 1,
      registryRevision: 1,
    });
    const human = {
      subject: actorUserId,
      normalizedIssuer: accessProvider.normalizedIssuer,
      organizationId,
      membershipId,
      membershipActive: true,
      providerBindingId: accessProvider.id,
      tenantClaimValue: null,
      claims: {},
    };
    const session = await createControlSession(
      human,
      { workspaceId, deviceId, membershipId, projectRef: "intent-work-status-1" },
      controlPlane,
      devices,
    );
    await bindRepository(session.id, repositoryId, controlPlane);
    await setActiveGoal(session.id, "intent-work-status-1", controlPlane);

    const goalId = "66666666-6666-4666-8666-666666666666";
    const goalVersionId = "77777777-7777-4777-8777-777777777777";
    const repositoryBindingId = "88888888-8888-4888-8888-888888888888";
    const activeSession = await controlPlane.getSession(session.id);
    expect(activeSession).toMatchObject({ workspaceId, deviceId, repositoryId, activeGoalRef: "intent-work-status-1", projectRef: "intent-work-status-1" });
    const goalContract = engineeringIntentToGoalContractPayloadV2(payload as any);
    const goalVersion = {
      id: goalVersionId,
      goalId,
      organizationId,
      workspaceId,
      status: "ACTIVE",
      version: 1,
      contractPayload: goalContract,
      contractDigest: createHash("sha256").update(canonicalGoalVersionBytes(goalContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex"),
      contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
    };
    persistenceStore.state.goals.set(goalId, { id: goalId, organizationId, workspaceId, status: "ACTIVE", codexGoalId: activeSession!.activeGoalRef });
    persistenceStore.state.goalVersions.set(goalVersionId, goalVersion);
    const repositoryBinding = {
      id: repositoryBindingId,
      organizationId,
      workspaceId,
      sessionId: session.id,
      repositoryId,
      goalId,
      goalVersionId,
      goalVersion: 1,
      branch: "main",
      authorityRevision: activeSession!.authorityRevision,
    };
    persistenceStore.state.goalRepoBindings.set(repositoryBindingId, repositoryBinding);
    persistenceStore.state.controlSessions.push({
      ...activeSession,
      currentGoalRepoBindingId: repositoryBindingId,
      currentGoalRepoBindingOrganizationId: organizationId,
      currentGoalRepoBindingWorkspaceId: workspaceId,
    });

    const linked = await linkEngineeringIntentGoal(persistenceStore, actorUserId, {
      intentId: payload.intentId,
      organizationId,
      workspaceId,
      actorMembershipId: membershipId,
      expectedCurrentRevision: 1,
      goalId,
    });
    expect(linked.goal).toMatchObject({ linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION" });
    const pendingJob = persistenceStore.state.executionJobs.get(payload.intentId);
    expect(pendingJob).toMatchObject({
      organizationId,
      workspaceId,
      intentId: payload.intentId,
      goalId,
      repositoryBindingId,
      repositoryId,
      targetDeviceId: deviceId,
      executionRunId: null,
      status: "PENDING",
    });

    const claimed = await claimPendingEngineeringExecutionJob({
      prisma: persistenceStore,
      organizationId,
      workspaceId,
      sessionId: session.id,
      deviceId,
    });
    expect(claimed).toMatchObject({ id: pendingJob.id, status: "CLAIMED", executionRunId: null, targetDeviceId: deviceId });

    const canonicalPlan = canonicalizeExecutionPlanPayload({ executionClass: "WRITER", deliverable: "one controlled work-status terminal result" });
    const planVersionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const planDigest = executionPlanDigest(canonicalPlan.bytes);
    const allowedRelativePaths = ["src/fixture.ts"];
    const scopeVersion = {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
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
      scopeDigest: executionScopeDigest({ organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, planVersionId, planDigest, scopeVersion: 1, allowedRelativePaths }),
      status: "ACTIVE",
      approvedByUserId: actorUserId,
    };
    persistenceStore.state.executionScopeApprovalVersions.set(scopeVersion.id, scopeVersion);
    persistenceStore.state.workspaceCapabilityPolicies.set(`${workspaceId}:${organizationId}`, [
      { capabilityId: "LOCAL_SOURCE_WRITE", effect: "ALLOW" },
    ]);

    const observationRequestId = "repo-observation-work-status-1";
    const repositoryHead = "a".repeat(40);
    const repositoryStatusDigest = "b".repeat(64);
    const issuedAtMs = Date.now();
    const admissionFacts: ExecutionAdmissionObservationV1ProofPayload = {
      organizationId,
      workspaceId,
      sessionId: session.id,
      deviceId,
      intentId: payload.intentId,
      repositoryId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      branch: "main",
      head: repositoryHead,
      statusDigest: repositoryStatusDigest,
      worktreeIdentity: { pathDigest: canonicalRepoPathHash, device: rootStats.dev.toString(), inode: rootStats.ino.toString(), locationRevision: 1 },
      requestId: observationRequestId,
      nonce: "repo-observation-nonce-1",
      issuedAt: new Date(issuedAtMs).toISOString(),
    };
    const admissionRequest = {
      requestVersion: 1,
      purpose: "EXECUTION_ADMISSION" as const,
      facts: admissionFacts,
      signature: signBytes(null, Buffer.from(canonicalExecutionAdmissionObservationV1Bytes(admissionFacts)), admissionPrivateKey).toString("base64url"),
    };
    const writerLeaseCustody = new PrismaWriterLeaseCustodyStore(persistenceStore);
    const admission = await admitExecutionAndIssueWriterLease({
      prisma: persistenceStore,
      writerLeaseCustody,
      organizationId,
      actorUserId,
      request: admissionRequest,
      now: issuedAtMs,
    });
    expect(admission).toMatchObject({ executionJobId: pendingJob.id, reused: false, writerLease: { repositoryBindingId, executionRunId: expect.any(String), expectedHead: repositoryHead, allowedRelativePaths } });
    const runningJob = persistenceStore.state.executionJobs.get(payload.intentId);
    expect(runningJob).toMatchObject({
      id: pendingJob.id,
      status: "RUNNING",
      executionRunId: admission.executionRunId,
      targetDeviceId: deviceId,
      repositoryId,
      repositoryBindingId,
      repositoryObservationId: observationRequestId,
      repositoryObservationDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      repositoryObservationHead: repositoryHead,
      repositoryObservationBranch: "main",
      writerLeaseId: admission.writerLease.leaseId,
    });

    const changedPaths = ["src/fixture.ts"];
    const changedPathsDigest = computePayloadDigest({ changedPaths: [...changedPaths].sort() });
    const testSummary = "Controlled verifier: 1 passed, 0 failed.";
    const buildSummary = "Controlled fixture build: passed.";
    const terminalProofDigest = createHash("sha256").update(JSON.stringify({
      jobId: pendingJob.id,
      executionRunId: admission.executionRunId,
      deviceId,
      repositoryBindingId,
      head: repositoryHead,
      changedPaths,
      testSummary,
      buildSummary,
    })).digest("hex");
    const terminalAt = new Date(issuedAtMs + 1_000).toISOString();
    const candidateBytes = Buffer.from("export const fixture = true;\n");
    const candidatePatch = Buffer.from([
      "diff --git a/src/fixture.ts b/src/fixture.ts",
      "--- a/src/fixture.ts",
      "+++ b/src/fixture.ts",
      "@@ -1 +1 @@",
      "-export const fixture = false;",
      "+export const fixture = true;",
      "",
    ].join("\n"));
    const candidateContentDigest = candidateContentIdentityV1Digest({
      baselineCommit: repositoryHead,
      binaryPatch: candidatePatch,
      files: [{ path: "src/fixture.ts", bytes: candidateBytes }],
    });
    const terminalCustody = await recordWriterLeaseTerminal(writerLeaseCustody, {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: admission.writerLease.leaseId,
      expectedEpoch: admission.writerLease.epoch,
      expectedFencingToken: admission.writerLease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(admission.writerLease),
      terminalProofDigest,
      canonicalHead: repositoryHead,
      changedPathsDigest,
      terminalAt,
      occurredAt: terminalAt,
      executionStatus: "completed",
      candidateContentDigest,
      testSummary,
      buildSummary,
      now: Date.parse(terminalAt),
    });
    expect(terminalCustody).toMatchObject({ writerAuthority: "ACTIVE", lease: { leaseId: admission.writerLease.leaseId, executionRunId: admission.executionRunId } });
    const persistedResult = await persistEngineeringExecutionTerminalResult({
      prisma: persistenceStore,
      writerLeaseCustody,
      now: new Date(terminalAt),
      result: {
        jobId: pendingJob.id,
        organizationId,
        workspaceId,
        deviceId,
        repositoryBindingId,
        executionRunId: admission.executionRunId,
        writerLeaseId: admission.writerLease.leaseId,
        status: "COMPLETED",
        finalHead: repositoryHead,
        changedPaths,
        changedPathsDigest,
        terminalProofDigest,
        candidateContentDigest,
        testSummary,
        buildSummary,
        failureReason: null,
      },
    });
    expect(persistedResult).toMatchObject({ id: pendingJob.id, executionRunId: admission.executionRunId, status: "COMPLETED" });
    expect(persistedResult.terminalResult).toMatchObject({ candidateContentDigest });

    const repoLocalAuthorityPrisma = {
      $transaction: async (callback: (tx: any) => unknown) => callback({
        device: {
          findUnique: async () => ({
            id: deviceId,
            organizationId,
            workspaceId,
            membershipId,
            status: "ACTIVE",
            desktopLeaseExpiresAt: new Date(Date.now() + 300_000),
            workspace: { active: true, registryRevision: 1, organization: { active: true } },
          }),
        },
        membership: { findUnique: async () => ({ id: membershipId, status: "ACTIVE" }) },
        deviceRepositoryLocation: {
          findMany: async () => [{
            id: "device-repository-location-1",
            workspaceId,
            membershipId,
            deviceId,
            repositoryId,
            canonicalRepoPathHash,
            locationRevision: 1,
            observedAt: locationObservedAt,
            repository: {
              normalizedRemoteIdentity: remoteIdentity,
              defaultBranch: "main",
              displayName: "PlanLoop",
              repositoryAliases: [{ kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop" }],
            },
          }],
        },
      }),
    } as any;

    const cloud = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(accessProvider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([accessProvider]),
      deviceStore: devices,
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: controlPlane,
      repoLocalAuthorityPrisma,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId, userId: actorUserId }),
    });
    const cloudRequests: string[] = [];
    cloud.addHook("onRequest", async request => {
      cloudRequests.push(`${request.method} ${request.url.split("?")[0]}`);
    });
    let mcpServer: import("node:http").Server | undefined;
    try {
      const cloudUrl = await cloud.listen({ host: "127.0.0.1", port: 0 });
      const config = parseConfig([
        "--root", canonicalRoot,
        "--cloudflare-access-exchange",
        "--endpoint-identity", endpointIdentity,
        "--device-repo-mappings-file", mappingsFile,
        "--local-root-approvals-file", approvalsFile,
        "--control-plane-url", "https://cloud.example",
      ]);
      const mcpApp = createReadonlyApp(await createPolicyContext(config), {
        controlPlaneClient: new HttpControlPlaneClient(cloudUrl),
      });
      mcpServer = await new Promise<import("node:http").Server>((resolve, reject) => {
        const server = mcpApp.listen(0, "127.0.0.1", () => resolve(server));
        server.once("error", reject);
      });
      const address = mcpServer.address();
      expect(address && typeof address !== "string").toBeTruthy();
      const mcpUrl = `http://127.0.0.1:${(address as import("node:net").AddressInfo).port}/mcp`;
      const response = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "cf-access-jwt-assertion": assertion,
          "x-planloop-repository-alias": "planloop",
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "same-bound-work-status-identity",
          method: "tools/call",
          params: {
            name: "planloop_engineering_work_status_get",
            arguments: { repository_alias: "planloop", workspace_id: workspaceId, intent_id: "intent-work-status-1" },
          },
        }),
      });
      const rpc = await parseMcpResponse(response);
      expect(response.status).toBe(200);
      expect(rpc.error).toBeUndefined();
      const readback = rpc.result?.structuredContent as Record<string, any> | undefined;
      expect(readback).toMatchObject({
        tool: "planloop_engineering_work_status_get",
        authority: "CLOUD_AUTHORITATIVE",
        source: "CLOUD_CONTROL_PLANE",
        errors: [],
        data: {
          identity: {
            workspaceId,
            sessionId: session.id,
            deviceId,
            authorityRevision: expect.any(Number),
          },
          repository: { repositoryId },
          goal: { intentId: "intent-work-status-1" },
        },
      });
      const sessionAfterReadback = await controlPlane.getSession(session.id);
      expect(readback?.data.identity.authorityRevision).toBe(sessionAfterReadback?.authorityRevision);
      expect(readback?.data.executionJob).toMatchObject({
        jobId: pendingJob.id,
        status: "COMPLETED",
        executionRunId: admission.executionRunId,
        deviceId,
        repositoryId,
        repositoryBindingId,
        repositoryObservation: {
          observationId: observationRequestId,
          digest: runningJob.repositoryObservationDigest,
          head: repositoryHead,
          branch: "main",
        },
        writerLeaseId: admission.writerLease.leaseId,
        terminalResult: {
          jobId: pendingJob.id,
          executionRunId: admission.executionRunId,
          deviceId,
          repositoryId,
          repositoryBindingId,
          status: "COMPLETED",
          finalHead: repositoryHead,
          changedPaths,
          changedPathsDigest,
          testSummary,
          buildSummary,
          failureReason: null,
          terminalProofDigest,
          evidenceReference: `writer-lease-release:${admission.writerLease.leaseId}:${terminalProofDigest}`,
          terminalAt,
        },
      });
      expect(readback?.data.executionJob.terminalResult).not.toHaveProperty("candidateContentDigest");

      const requiredCloudRequests = [
        "POST /v1/control-access/exchange",
        "POST /v1/control-capabilities/introspect",
        "GET /v1/control-capabilities/engineering-work-status",
      ];
      const orderedIndexes = requiredCloudRequests.map(route => cloudRequests.indexOf(route));
      expect(orderedIndexes.every(index => index >= 0)).toBe(true);
      expect(orderedIndexes).toEqual([...orderedIndexes].sort((left, right) => left - right));
    } finally {
      if (mcpServer?.listening) {
        await new Promise<void>(resolve => mcpServer!.close(() => resolve()));
      }
      await cloud.close();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("serves the same readback through the readonly capability route used by MCP", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, {
      organizationId,
      workspaceId,
      payload,
      payloadDigest: engineeringIntentDigest(payload as any),
    });
    const membershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const repositoryId = "99999999-9999-4999-8999-999999999999";
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: deviceId, organizationId, workspaceId, membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const controlPlane = new InMemoryControlPlaneStore();
    controlPlane.addMembership(membershipId);
    controlPlane.addRepository({ id: repositoryId, organizationId, workspaceId, logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    controlPlane.addMembershipRepositoryAssignment(membershipId, repositoryId);
    controlPlane.addDeviceRepositoryDeclaration(membershipId, repositoryId, workspaceId, deviceId);
    const human = { subject: actorUserId, normalizedIssuer: provider.normalizedIssuer, organizationId, membershipId, membershipActive: true, providerBindingId: provider.id, tenantClaimValue: null, claims: {} };
    const session = await createControlSession(human, { workspaceId, deviceId, membershipId, projectRef: "intent-work-status-1" }, controlPlane, devices);
    await bindRepository(session.id, repositoryId, controlPlane);
    await setActiveGoal(session.id, "intent-work-status-1", controlPlane);
    const issued = await issueReadonlyCapability(session.id, {}, controlPlane);
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: controlPlane,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId, userId: actorUserId }),
    });
    const response = await app.inject({
      method: "GET",
      url: `/v1/control-capabilities/engineering-work-status?workspaceId=${workspaceId}&sessionId=${session.id}&intentId=intent-work-status-1&deviceId=${deviceId}`,
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      identity: { workspaceId, sessionId: session.id, deviceId, authorityRevision: expect.any(Number) },
      goal: { intentId: "intent-work-status-1", goalRef: "intent-work-status-1" },
      repository: { repositoryId },
      executionAuthority: false,
      automaticContinuation: false,
    });
    await app.close();
  });

  it("composes authoritative Intent facts and fails closed when binding facts are absent", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: {
        getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }),
      } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({
      method: "GET",
      url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1&deviceId=${deviceId}&currentHead=${"a".repeat(40)}&currentStatusDigest=${"b".repeat(64)}&currentBranch=main`,
      headers: { authorization: `Bearer ${await token()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      contractVersion: 1,
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      goal: { intentId: "intent-work-status-1", intentRevision: 1, frozenScopeDigest: null },
      reconciliation: { decision: "PM_DECISION_REQUIRED" },
      localObservationAttestation: { status: "NOT_PROVEN" },
      evidence: { applicability: "NOT_PROVEN" },
      evidenceCeiling: { level: "PARTIAL_REPO_EVIDENCE" },
      executionAuthority: false,
      automaticContinuation: false,
    });
    expect(response.json().provenance).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "repository.currentHead", source: "DESKTOP_READONLY_OBSERVATION" }),
      expect.objectContaining({ field: "repository.currentStatusDigest", source: "DESKTOP_READONLY_OBSERVATION" }),
    ]));
    await app.close();
  });

  it("rejects a device binding that does not match the Cloud session", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1&deviceId=66666666-6666-4666-8666-666666666666`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "SESSION_BINDING_MISMATCH" });
    await app.close();
  });

  it("accepts an exact active-device observation proof but keeps the ceiling partial without a repository binding", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = {
      getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }),
      getRepository: async () => null,
    } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64) });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: controlPlane,
      authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ freshness: "PARTIAL", localObservationAttestation: { status: "ATTESTED", requestId: proof.query.observationRequestId }, evidenceCeiling: { level: "PARTIAL_REPO_EVIDENCE" } });
    expect(response.json().provenance).toEqual(expect.arrayContaining([expect.objectContaining({ field: "repository.currentHead", source: "DESKTOP_ATTESTED_OBSERVATION" })]));
    await app.close();
  });

  it("allows FRESH only when an exact active-device observation matches the Cloud repository binding", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const goalId = "66666666-6666-4666-8666-666666666666";
    const goalVersionId = "77777777-7777-4777-8777-777777777777";
    const bindingId = "88888888-8888-4888-8888-888888888888";
    const repositoryId = "99999999-9999-4999-8999-999999999999";
    const goalPayload: GoalContractPayload = { objective: "work-status", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const goalContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalPayload, 1)).digest("hex");
    const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 1, boundAt: new Date("2026-09-10T00:00:00.000Z") };
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null, projectRef: "intent-work-status-1", currentGoalRepoBinding: binding };
    const tx = {
      controlSession: { findUnique: async () => session },
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
      logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) },
      goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null }) },
      goalVersion: { findUnique: async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractPayload: goalPayload, contractDigest: goalContractDigest, contractSchemaVersion: 1 }) },
      goalLifecycleDisposition: { findUnique: async () => null },
      membership: { findUnique: async () => ({ id: session.membershipId, workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
      device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId: session.membershipId, status: "ACTIVE" }) },
    };
    const goalBindingPrisma = { $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => session } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: binding.inheritedHead, currentStatusDigest: binding.inheritedStatusDigest });
    await devices.saveDevice({ ...proof.device, membershipId: session.membershipId });
    const app = buildCloudApp({ nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, goalBindingPrisma, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: session.membershipId, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ freshness: "FRESH", localObservationAttestation: { status: "ATTESTED" }, evidenceCeiling: { level: "FRESH_REPO_EVIDENCE" }, executionAuthority: false, automaticContinuation: false });
    expect(response.json().provenance).toEqual(expect.arrayContaining([expect.objectContaining({ field: "repository.binding", source: "CLOUD_CONTROL_PLANE" }), expect.objectContaining({ field: "repository.currentHead", source: "DESKTOP_ATTESTED_OBSERVATION" })]));
    await app.close();
  });

  it("accepts a coherent explicitly discriminated V2 worktree observation", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const goalId = "66666666-6666-4666-8666-666666666666";
    const goalVersionId = "77777777-7777-4777-8777-777777777777";
    const bindingId = "88888888-8888-4888-8888-888888888888";
    const repositoryId = "99999999-9999-4999-8999-999999999999";
    const goalPayload: GoalContractPayload = { objective: "work-status", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const goalContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalPayload, 1)).digest("hex");
    const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 1, boundAt: new Date("2026-09-10T00:00:00.000Z") };
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null, projectRef: "intent-work-status-1", currentGoalRepoBinding: binding };
    const tx = {
      controlSession: { findUnique: async () => session },
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
      logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) },
      goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null }) },
      goalVersion: { findUnique: async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractPayload: goalPayload, contractDigest: goalContractDigest, contractSchemaVersion: 1 }) },
      goalLifecycleDisposition: { findUnique: async () => null },
      membership: { findUnique: async () => ({ id: session.membershipId, workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
      device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId: session.membershipId, status: "ACTIVE" }) },
    };
    const goalBindingPrisma = { $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => session } as any;
    const worktreePathDigest = "c".repeat(64);
    const proof = observationProofV2({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", repositoryId, goalId, goalVersionId, goalRepoBindingId: bindingId, currentBranch: "main", currentHead: binding.inheritedHead, currentStatusDigest: binding.inheritedStatusDigest, worktreeIdentity: { pathDigest: worktreePathDigest, device: "42", inode: "9001", locationRevision: 7 } });
    await devices.saveDevice({ ...proof.device, membershipId: session.membershipId });
    const app = buildCloudApp({ nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, goalBindingPrisma, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: session.membershipId, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, proofVersion: "V2", repositoryId, goalId, goalVersionId, goalRepoBindingId: bindingId, currentBranch: proof.query.currentBranch as string, currentHead: proof.query.currentHead as string, currentStatusDigest: proof.query.currentStatusDigest as string, worktreePathDigest, worktreeDevice: "42", worktreeInode: "9001", worktreeLocationRevision: "7", observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ freshness: "FRESH", localObservationAttestation: { status: "ATTESTED", proofVersion: "V2" }, localObservation: { worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN" }, executionAuthority: false, automaticContinuation: false });
    await app.close();
  });

  it("does not let V1 or unsigned worktree metadata satisfy a worktree proof", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }), getRepository: async () => null } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64) });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({ nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, worktreePathDigest: "c".repeat(64), worktreeDevice: "42", worktreeInode: "9001", worktreeLocationRevision: "7", observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    await app.close();
  });

  it("rejects a replayed observation proof and a signature bound to different repository facts", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }), getRepository: async () => null } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64) });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({ nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }) });
    const base = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const wrongKeyProof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest });
    const wrongKeyQuery = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: wrongKeyProof.query.currentBranch, currentHead: wrongKeyProof.query.currentHead, currentStatusDigest: wrongKeyProof.query.currentStatusDigest, observationRequestId: wrongKeyProof.query.observationRequestId, observationNonce: wrongKeyProof.query.observationNonce, observationIssuedAt: wrongKeyProof.query.observationIssuedAt, observationDeviceKeySignature: wrongKeyProof.query.observationDeviceKeySignature }).toString();
    const wrongKey = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${wrongKeyQuery}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(wrongKey.statusCode).toBe(401);
    expect(wrongKey.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    const first = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${base}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(first.statusCode).toBe(200);
    const replay = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${base}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toEqual({ error: "ENGINEERING_WORK_STATUS_PROOF_REPLAY" });

    const changedFacts = new URLSearchParams(base);
    changedFacts.set("currentHead", "c".repeat(40));
    const changed = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${changedFacts.toString()}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(changed.statusCode).toBe(401);
    expect(changed.json()).toEqual({ error: "INVALID_DEVICE_PROOF" });
    await app.close();
  });

  it("rejects stale observation proofs", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const devices = new InMemoryDeviceStore();
    const controlPlane = { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }), getRepository: async () => null } as any;
    const proof = observationProof({ organizationId, workspaceId, sessionId, deviceId, intentId: "intent-work-status-1", currentBranch: "main", currentHead: "a".repeat(40), currentStatusDigest: "b".repeat(64), issuedAt: new Date(Date.now() - 6 * 60_000).toISOString() });
    await devices.saveDevice(proof.device);
    const app = buildCloudApp({ nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: devices, engineeringIntentPrisma: persistenceStore, controlPlaneStore: controlPlane, authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices), resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, intentId: "intent-work-status-1", deviceId, currentBranch: proof.query.currentBranch, currentHead: proof.query.currentHead, currentStatusDigest: proof.query.currentStatusDigest, observationRequestId: proof.query.observationRequestId, observationNonce: proof.query.observationNonce, observationIssuedAt: proof.query.observationIssuedAt, observationDeviceKeySignature: proof.query.observationDeviceKeySignature }).toString();
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?${query}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "STALE_DEVICE_PROOF" });
    await app.close();
  });

  it("rejects an Intent that does not match the session project binding", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "different-intent", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "INTENT_SESSION_BINDING_MISMATCH" });
    await app.close();
  });

  it("keeps a closed session terminal without treating readback as resumable", async () => {
    const persistenceStore = persistence();
    const payload = draftPayload();
    await createEngineeringIntent(persistenceStore, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistenceStore,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-work-status-1", repositoryId: null, activeGoalRef: null, authorityRevision: 2, status: "CLOSED", createdByUserId: actorUserId, closedAt: Date.now() }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId: null, userId: actorUserId }),
    });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-status?workspaceId=${workspaceId}&sessionId=${sessionId}&intentId=intent-work-status-1`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ goal: { terminal: true }, reconciliation: { decision: "PM_DECISION_REQUIRED", reasons: ["TERMINAL_WORK_IDENTITY"] }, executionAuthority: false, automaticContinuation: false });
    await app.close();
  });
});
