import { afterAll, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  canonicalExecutionAdmissionObservationV1Bytes,
  type ExecutionAdmissionObservationV1ProofPayload,
  canonicalGoalVersionBytes,
  canonicalOrphanDispositionEvidenceBytesV1,
  canonicalOrphanDispositionSupervisorBytesV1,
  computePayloadDigest,
  computeWriterLeaseDigest,
  disabledGoalContinuationSuccessorAuthorizationV1,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  orphanDispositionRepositoryBaselineDigestV1,
  orphanDispositionSupervisorDigestV1,
  parseEngineeringIntentV3,
  parseGoalContractPayloadByVersion,
  type OrphanDispositionEvidenceV1,
  type OrphanDispositionSupervisorObservationV1,
} from "@planloop/shared-contracts";
import { createGoalClaim, readGoalClaimGraphInTransaction } from "../src/claimEvidenceService.js";
import { declareRepositoryForDevice } from "../src/repoLocalAuthorityService.js";
import { admitExecutionAndIssueWriterLease, assertRepoWideWriterCustodyInTransaction } from "../src/executionAdmissionService.js";
import { claimPendingEngineeringExecutionJob } from "../src/engineeringExecutionJobService.js";
import { appendEngineeringIntentRevision, linkEngineeringIntentGoal } from "../src/engineeringIntentService.js";
import { createGoalContinuationOrphanSuccessorForCurrentSession } from "../src/goalContinuationOrphanSuccessorDispatchService.js";
import { canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "../src/executionScopeApprovalService.js";
import { createGoalVersion, bindGoalRepository, transitionGoalVersion } from "../src/goalBindingService.js";
import { recordGoalGitCustodyRevision } from "../src/goalGitCustodyService.js";
import { createEd25519OrphanDispositionSupervisorVerifier } from "../src/orphanDispositionSupervisorVerifier.js";
import { applyOrphanExecutionDispositionV1 } from "../src/orphanExecutionDispositionService.js";
import {
  issueWriterLeaseWithinLockedTransaction,
  PrismaWriterLeaseCustodyStore,
  readWriterLeaseCustody,
  recoverOrphanedWriter,
  withWriterLeaseScopeLockInTransaction,
} from "../src/writerLeaseRecoveryService.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";
import { runPrismaMigrateDeploy } from "./helpers/freshPrismaTestDatabase.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const clients: PrismaClient[] = [];
const createdChildDatabaseNames: string[] = [];
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const iso = (milliseconds: number) => new Date(milliseconds).toISOString();

async function createDisposableChildDatabase(parentUrl: string): Promise<{ prisma: PrismaClient; url: string }> {
  const url = new URL(parentUrl);
  if (url.hostname !== "127.0.0.1" || url.port !== "15432"
    || !/^\/planloop_m2c_test_[a-z0-9_]+$/u.test(url.pathname)) {
    throw new Error("orphan continuation integration tests require the authorized loopback PG16 disposable database");
  }
  const name = "planloop_m2c_test_" + randomUUID().replaceAll("-", "");
  createdChildDatabaseNames.push(name);
  console.info("M2C isolated PG16 child database:", name);
  const admin = new PrismaClient({ datasources: { db: { url: parentUrl } } });
  try {
    await admin.$executeRawUnsafe('CREATE DATABASE "' + name + '"');
  } finally {
    await admin.$disconnect();
  }
  url.pathname = "/" + name;
  const childUrl = url.toString();
  await runPrismaMigrateDeploy(childUrl, 120_000);
  const prisma = new PrismaClient({ datasources: { db: { url: childUrl } } });
  clients.push(prisma);
  return { prisma, url: childUrl };
}

function v2Authorization() {
  return {
    contractVersion: 2 as const,
    mode: "SAME_GOAL_ORPHAN_DISPOSITION" as const,
    expiresAt: "2099-01-01T00:00:00.000Z",
    maxSuccessorJobs: 1,
    allowedCapabilities: ["AUTO_REPAIR", "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD"] as const,
  };
}

function signedDispositionEvidence(input: {
  ids: {
    organizationId: string; workspaceId: string; goalVersionId: string; intentRevisionId: string;
    goalId: string; jobId: string; intentId: string; executionRunId: string; writerLeaseId: string;
    repositoryBindingId: string; repositoryId: string; deviceId: string; sessionId: string;
    authorityRevision: number; leaseEpoch: number; fencingToken: number; scopeDigest: string;
    allowedPathsDigest: string; pathDigest: string; canonicalRemoteDigest: string; branch: string; head: string; statusDigest: string;
  };
  devicePrivateKey: any;
  supervisorPrivateKey: any;
  fenceTime: number;
}) {
  const { ids } = input;
  const supervisorId = "isolated-test-supervisor";
  const hostBootId = "isolated-test-boot";
  const pid = 8123;
  const processGroupId = 8123;
  const processGroupIdentityDigest = sha("isolated-test-process-group");
  const pathDigest = ids.pathDigest;
  const snapshotDigest = sha("isolated-test-snapshot");
  const processObservedAt = input.fenceTime - 300;
  const observedAt = input.fenceTime - 200;
  const issuedAt = input.fenceTime - 100;
  const baseline = {
    observedAt: iso(observedAt),
    repositoryBindingId: ids.repositoryBindingId,
    repositoryId: ids.repositoryId,
    canonicalRemoteDigest: ids.canonicalRemoteDigest,
    branch: ids.branch,
    head: ids.head,
    statusDigest: ids.statusDigest,
  };
  const observationBase: OrphanDispositionSupervisorObservationV1 = {
    contractVersion: 1,
    attestationDigest: "0".repeat(64),
    attestationKeyId: "isolated-test-supervisor-key",
    attestationSignature: Buffer.alloc(64).toString("base64url"),
    observedAt: iso(observedAt),
    supervisorId,
    deviceId: ids.deviceId,
    sessionId: ids.sessionId,
    hostBootId,
    jobId: ids.jobId,
    executionRunId: ids.executionRunId,
    writerLeaseId: ids.writerLeaseId,
    repositoryBindingId: ids.repositoryBindingId,
    repositoryBaselineDigest: orphanDispositionRepositoryBaselineDigestV1(baseline),
    processState: "ABSENT",
    pid,
    processGroupId,
    processGroupIdentityDigest,
    observedProcessStartIdentityDigest: null,
    processGroupState: "EMPTY",
    workspace: {
      pathDigest,
      device: "100",
      inode: "200",
      writeCapability: "REVOKED",
      writeRevocationDigest: sha("isolated-test-write-revocation"),
      enumerationComplete: true,
      activeWriterProcessCount: 0,
      snapshotDigest,
      durablePreservationDigest: snapshotDigest,
    },
  };
  const attestationDigest = orphanDispositionSupervisorDigestV1(observationBase);
  const unsignedObservation = { ...observationBase, attestationDigest };
  const supervisorObservation = {
    ...unsignedObservation,
    attestationSignature: sign(null, Buffer.from(canonicalOrphanDispositionSupervisorBytesV1(unsignedObservation)), input.supervisorPrivateKey).toString("base64url"),
  };
  const savedExecutorEvidence = {
    contractVersion: 1 as const,
    phase: "IDENTITY_RECORDED" as const,
    goalId: ids.goalId,
    jobId: ids.jobId,
    intentId: ids.intentId,
    executionRunId: ids.executionRunId,
    writerLeaseId: ids.writerLeaseId,
    repositoryBindingId: ids.repositoryBindingId,
    repositoryId: ids.repositoryId,
    deviceId: ids.deviceId,
    sessionId: ids.sessionId,
    executorId: "isolated-test-executor",
    authorityRevision: ids.authorityRevision,
    leaseEpoch: ids.leaseEpoch,
    fencingToken: ids.fencingToken,
    supervisorId,
    hostBootId,
    scopeDigest: ids.scopeDigest,
    allowedPathsDigest: ids.allowedPathsDigest,
    workspace: {
      pathDigest,
      device: "100",
      inode: "200",
      canonicalRemoteDigest: ids.canonicalRemoteDigest,
      branch: ids.branch,
      baselineHead: ids.head,
      baselineStatusDigest: ids.statusDigest,
    },
    process: {
      contractVersion: 1 as const,
      pid,
      processGroupId,
      processStartIdentityDigest: sha("isolated-test-process-start"),
      processGroupIdentityDigest,
      hostBootId,
      supervisorId,
      attestationDigest: sha("isolated-test-process-attestation"),
      observedAt: iso(processObservedAt),
    },
    recordedAt: iso(processObservedAt),
  };
  const base: OrphanDispositionEvidenceV1 = {
    contractVersion: 1,
    source: "PLANLOOP_ORPHAN_RUN_DISPOSITION",
    dispositionId: randomUUID(),
    issuedAt: iso(issuedAt),
    expiresAt: iso(issuedAt + 90_000),
    jobAuthority: {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalVersionId: ids.goalVersionId,
      intentRevisionId: ids.intentRevisionId,
    },
    savedExecutorEvidence,
    supervisorObservation,
    repositoryBaseline: baseline,
    deviceSignature: Buffer.alloc(64).toString("base64url"),
  };
  const deviceSignature = sign(null, Buffer.from(canonicalOrphanDispositionEvidenceBytesV1(base)), input.devicePrivateKey).toString("base64url");
  return { evidence: { ...base, deviceSignature } as OrphanDispositionEvidenceV1, appliedAt: issuedAt + 200 };
}

describe.skipIf(!databaseUrl)("PostgreSQL orphan disposition, V1→V2 Binding, and continuation", () => {
  afterAll(async () => {
    await Promise.all(clients.map(client => client.$disconnect()));
    for (const name of createdChildDatabaseNames) {
      const parent = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
      try {
        await parent.$executeRawUnsafe('DROP DATABASE IF EXISTS "' + name + '" WITH (FORCE)');
        const remaining = await parent.$queryRaw<Array<{ datname: string }>>`SELECT datname FROM pg_database WHERE datname = ${name}`;
        if (remaining.length !== 0) throw new Error(`isolated PostgreSQL child database cleanup was not confirmed: ${name}`);
      } finally { await parent.$disconnect(); }
    }
  });

  it("reapplies Migration 0037 over an existing RUNNING Job, verifies signed history, binds V2, and creates one custody-isolated PENDING successor", async () => {
    const isolated = await createDisposableChildDatabase(databaseUrl!);
    let prisma = isolated.prisma;
    const fixture = await createPrismaFixture(prisma);
    const organizationId = fixture.organizationId;
    const workspaceId = fixture.workspaceId;
    const userId = fixture.userId;
    const membershipId = fixture.membershipId;
    const deviceId = randomUUID();
    const repositoryId = randomUUID();
    const sessionId = randomUUID();
    const goalId = randomUUID();
    const rootIntentId = "intent-" + randomUUID();
    let rootRevisionId = "revision-" + randomUUID();
    let jobId = "";
    let runId = "";
    const requestId = randomUUID();
    const remote = "https://example.test/" + repositoryId;
    const branch = "main";
    const head = "a".repeat(40);
    const statusDigest = sha("initial-test-repository-status");
    const locationHash1 = sha("source-location");
    const paths = ["apps/cloud/src"];
    const deviceKeys = generateKeyPairSync("ed25519");
    const supervisorKeys = generateKeyPairSync("ed25519");
    const devicePublicKeyPem = deviceKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const supervisorPublicKeyPem = supervisorKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const verifier = createEd25519OrphanDispositionSupervisorVerifier({
      "isolated-test-supervisor-key": { supervisorId: "isolated-test-supervisor", publicKeyPem: supervisorPublicKeyPem },
    });

    await prisma.device.create({ data: {
      id: deviceId, organizationId, workspaceId, membershipId,
      publicKeyPem: devicePublicKeyPem, publicKeyHash: sha(deviceId), status: "ACTIVE",
      desktopLeaseExpiresAt: new Date(Date.now() + 60 * 60_000),
    } });
    await prisma.logicalRepository.create({ data: {
      id: repositoryId, organizationId, workspaceId, logicalKey: "orphan-" + repositoryId,
      displayName: "Orphan V1 to V2 PostgreSQL fixture", normalizedRemoteIdentity: remote,
      defaultBranch: branch, status: "ACTIVE",
    } });
    await prisma.membershipRepositoryAssignment.create({ data: {
      id: randomUUID(), organizationId, workspaceId, membershipId, repositoryId,
    } });
    await prisma.repositoryAlias.create({ data: {
      id: randomUUID(), organizationId, workspaceId, repositoryId,
      kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop",
    } });
    const workspaceBeforeLocationDeclaration = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { registryRevision: true } });
    const initialLocation = await declareRepositoryForDevice(prisma, {
      organizationId, workspaceId, membershipId, deviceId, actorUserId: userId,
      logicalKey: "orphan-" + repositoryId, displayName: "Orphan V1 to V2 PostgreSQL fixture", canonicalAlias: "planloop",
      normalizedRemoteIdentity: remote, defaultBranch: branch, canonicalRepoPathHash: locationHash1,
      repositoryId, initialLocationOnly: true, expectedRegistryRevision: workspaceBeforeLocationDeclaration.registryRevision,
    });
    expect(initialLocation).toMatchObject({ logicalRepositoryId: repositoryId, canonicalRepoPathHash: locationHash1, locationRevision: 1 });
    await prisma.goal.create({ data: {
      id: goalId, organizationId, workspaceId, codexGoalId: "orphan-goal-" + goalId, createdByUserId: userId,
    } });

    const rootV2 = {
      kind: "planloop.engineering-intent" as const,
      version: 2 as const,
      intentId: rootIntentId,
      state: "INTENT_READY" as const,
      originalHumanIntentReference: "isolated-orphan-v1-v2",
      problem: "A prior M2-C Run is isolated.",
      desiredOutcome: "Continue the exact same Goal after verified orphan disposition.",
      currentReality: "Cloud preserves the original V1 Job and the Supervisor attests zero active writers.",
      targetCapability: "Bounded same-Goal V2 continuation.",
      engineeringDelta: "Re-evaluate the same Goal and materialize one pending successor.",
      requestedPaths: ["apps/cloud/src"],
      nonGoals: [],
      acceptance: [{
        criterionId: "orphan-acceptance",
        description: "The current Goal acceptance claim remains required and independently verifiable.",
        required: true,
        verification: {
          verifierId: "isolated-postgres",
          verifierVersion: "1",
          verifierPolicyVersion: "1",
          typedParameters: {},
          expectedResult: { outcome: "PASS" },
          freeFormCommand: false,
        },
      }],
      assumptions: [],
      unresolvedMaterialDecisions: [],
      engineeringQuestions: [],
      revisionIdentity: { revisionId: rootRevisionId, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" as const },
      semanticRequirements: [{
        semanticId: "m2c.orphan-continuation",
        statement: "Preserve the root Goal while fencing historical Writer custody.",
        semanticClass: "INVARIANT" as const,
        closureBlocking: true,
      }],
    };
    const rootV3 = parseEngineeringIntentV3({
      ...rootV2,
      version: 3,
      successorExecutionV1: disabledGoalContinuationSuccessorAuthorizationV1(),
    });
    const initialRootDigest = engineeringIntentDigest(rootV3);
    const initialRootRevisionId = rootRevisionId;
    await prisma.engineeringIntent.create({ data: {
      id: rootIntentId, organizationId, workspaceId, currentRevision: 1, currentState: "INTENT_READY",
      frozenScopeDigest: initialRootDigest, goalId: null, createdByUserId: userId,
    } });
    await prisma.engineeringIntentRevision.create({ data: {
      id: initialRootRevisionId, intentId: rootIntentId, organizationId, workspaceId, revisionNumber: 1,
      payload: rootV3 as any, payloadDigest: initialRootDigest, reason: "HUMAN_REQUIREMENT_CHANGED", recordedByUserId: userId,
    } });
    // This isolated test uses the existing PM evidence/decision contract so
    // Product Contract V2 activation does not bypass proposal authority.
    const proposalEvidenceId = randomUUID();
    await prisma.auditEvent.create({ data: { id: proposalEvidenceId, organizationId, actorUserId: userId,
      action: "ENGINEERING_ACCEPTANCE_GAP_RECORDED", resourceType: "ENGINEERING_INTENT", resourceId: rootIntentId,
      metadata: { testFixture: "isolated PostgreSQL acceptance gap evidence" } } });
    const revisedRootRevisionId = "revision-" + randomUUID();
    const revisedRoot = parseEngineeringIntentV3({ ...rootV3,
      originalHumanIntentReference: "isolated-orphan-v1-v2-owner-confirmed-revision",
      revisionIdentity: { revisionId: revisedRootRevisionId, revisionNumber: 2, reason: "HUMAN_REQUIREMENT_CHANGED" },
    });
    const revisedRootDigest = engineeringIntentDigest(revisedRoot);
    await appendEngineeringIntentRevision(prisma, userId, {
      intentId: rootIntentId, organizationId, workspaceId, expectedCurrentRevision: 1,
      payload: revisedRoot, payloadDigest: revisedRootDigest,
      proposalDecision: { baseRevision: 1, frozenScopeDigest: initialRootDigest, requestedDisposition: "REQUIRED_CHANGE",
        promotionBasis: "ACCEPTANCE_GAP", evidenceReferences: [proposalEvidenceId], materiality: "MATERIAL" },
    });
    rootRevisionId = revisedRootRevisionId;
    const baseContract = engineeringIntentToGoalContractPayloadV2(revisedRoot);
    await prisma.controlSession.create({ data: {
      id: sessionId, organizationId, workspaceId, deviceId, membershipId,
      projectRef: rootIntentId, activeGoalRef: rootIntentId, repositoryId,
      authorityRevision: 1, status: "ACTIVE",
    } });
    const sourceVersion = await createGoalVersion(prisma, {
      goalId, workspaceId, actorUserId: userId, version: 1, contractSchemaVersion: 2, contractPayload: baseContract,
    });
    await transitionGoalVersion(prisma, { goalVersionId: sourceVersion.id, workspaceId, actorUserId: userId,
      toStatus: "ACTIVE", changeReason: "activate isolated V1", diffDigest: sha("activate-v1"),
      evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
    const sourceBinding = await bindGoalRepository(prisma, userId, {
      workspaceId, sessionId, goalId, goalVersionId: sourceVersion.id, expectedAuthorityRevision: 1,
      repositoryId, canonicalRemoteIdentity: remote, branch, inheritedHead: head, inheritedStatusDigest: statusDigest,
    });
    const sourcePlan = canonicalizeExecutionPlanPayload({
      schema: "planloop.execution-plan", version: 2, operationClass: "SOURCE_MUTATION",
      action: "Run the original source task",
    });
    const sourcePlanVersionId = randomUUID();
    const sourceScopeDigest = executionScopeDigest({
      organizationId, workspaceId, goalId, goalVersionId: sourceVersion.id, repositoryBindingId: sourceBinding.bindingId,
      planVersionId: sourcePlanVersionId, planDigest: executionPlanDigest(sourcePlan.bytes), scopeVersion: 1,
      allowedRelativePaths: paths,
    });
    const sourceScopeId = randomUUID();
    await prisma.executionScopeApprovalVersion.create({ data: {
      id: sourceScopeId, organizationId, workspaceId, goalId, goalVersionId: sourceVersion.id,
      repositoryBindingId: sourceBinding.bindingId, planVersionId: sourcePlanVersionId,
      planPayload: sourcePlan.payload as any, planDigest: executionPlanDigest(sourcePlan.bytes), scopeVersion: 1,
      allowedRelativePaths: paths, scopeDigest: sourceScopeDigest, status: "ACTIVE", approvedByUserId: userId,
    } });
    const workspacePolicyId = randomUUID();
    await prisma.workspaceCapabilityPolicy.create({ data: {
      id: workspacePolicyId, organizationId, workspaceId, revision: 1,
    } });
    await prisma.workspaceCapabilityPolicyOverride.create({ data: {
      id: randomUUID(), policyId: workspacePolicyId, organizationId, workspaceId,
      capabilityId: "LOCAL_SOURCE_WRITE", effect: "ALLOW",
    } });
    await linkEngineeringIntentGoal(prisma, userId, {
      intentId: rootIntentId, organizationId, workspaceId, actorMembershipId: membershipId,
      expectedCurrentRevision: 2, goalId,
    });
    const claimed = await claimPendingEngineeringExecutionJob({ prisma, organizationId, workspaceId, sessionId, deviceId });
    if (!claimed) throw new Error("the linked root Job was not claimable through the existing Cloud path");
    jobId = String((claimed as any).id);
    const admissionNow = Date.now() - 15 * 60_000 + 15_000;
    const facts = {
      organizationId, workspaceId, sessionId, deviceId, intentId: rootIntentId, repositoryId, goalId,
      goalVersionId: sourceVersion.id, repositoryBindingId: sourceBinding.bindingId,
      branch, head, statusDigest,
      worktreeIdentity: { pathDigest: locationHash1, device: "100", inode: "200", locationRevision: 1 },
      requestId, nonce: randomUUID(), issuedAt: iso(admissionNow),
    };
    const request = { requestVersion: 1, purpose: "EXECUTION_ADMISSION", facts,
      signature: sign(null, Buffer.from(canonicalExecutionAdmissionObservationV1Bytes(facts)), deviceKeys.privateKey).toString("base64url") };
    let custodyStore = new PrismaWriterLeaseCustodyStore(prisma);
    const admission = await admitExecutionAndIssueWriterLease({
      prisma, writerLeaseCustody: custodyStore, organizationId, actorUserId: userId,
      request, now: admissionNow,
    });
    if (!admission.executionJobId) throw new Error("the existing Cloud admission did not bind the root Run to a Job");
    jobId = admission.executionJobId;
    runId = admission.executionRunId;
    const issued = { lease: admission.writerLease };
    const sourceJob = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } });
    const writerIssueAudit = await prisma.auditEvent.findFirst({ where: {
      organizationId, action: "WRITER_LEASE_ISSUED", resourceType: "WRITER_LEASE",
      resourceId: sourceBinding.bindingId, metadata: { path: ["admission", "requestId"], equals: requestId },
    } });
    if (!writerIssueAudit) throw new Error("the signed Admission did not persist its Writer Lease audit receipt");
    const acceptedCandidate = { baselineCommit: head, escrowDigest: sha("isolated-accepted-escrow"),
      diffSha256: sha("isolated-accepted-diff"), changedPathsDigest: sha("isolated-accepted-paths") };
    const leaseDigest = computeWriterLeaseDigest(issued.lease);
    const predecessorCustody = await recordGoalGitCustodyRevision(prisma, {
      organizationId, workspaceId, idempotencyKey: "isolated-v1-source-change-anchor",
      writerLeaseAuditEventId: writerIssueAudit.id, recordedByUserId: userId,
      evaluation: {
        mode: "SOURCE_CHANGE",
        acceptedIdentity: { repositoryBindingId: sourceBinding.bindingId, goalId, goalVersionId: sourceVersion.id,
          custodyRevision: 1, writerLease: { leaseId: issued.lease.leaseId, epoch: issued.lease.epoch,
            fencingToken: issued.lease.fencingToken, leaseDigest }, acceptedCandidate },
        currentAuthorityReadback: { repositoryBindingId: sourceBinding.bindingId, goalId, goalVersionId: sourceVersion.id,
          custodyRevision: 1, acceptedCandidate },
        currentWriterAuthority: { status: "ACTIVE", referencedLeaseId: issued.lease.leaseId,
          referencedLeaseDigest: leaseDigest, currentEpoch: issued.lease.epoch,
          currentFencingToken: issued.lease.fencingToken,
          transitionProof: { valid: false, transition: "NONE", referencesAcceptedLease: false, occurredAfterIntegration: false },
          supersedingWriterActive: false },
        observation: { branchRef: branch, worktreeRealpath: "/isolated/orphan-v1-source",
          worktreeStatusDigest: statusDigest, worktreeState: "CLEAN", indexState: "EMPTY", currentHead: head,
          canonicalHead: head, remoteHead: head, committedSha: null, containment: "NOT_PROVEN",
          uniqueCommits: [], untrackedState: "NONE" },
        proofs: { pmAcceptance: "VALID", verifier: "PASS", durableEscrowVerified: true,
          currentCandidateBytesMatchEscrow: true, observedGoalOwnedDeltaMatches: true, outOfScopeBytes: false,
          overlappingWriter: false, canonicalAncestryAdmissible: true, matchingCommitObserved: false,
          commitTreeMatchesAcceptedRevision: true, expectedParentMatches: true, extraLocalCommits: false,
          freshRemoteReadback: true, remoteContainsMatchingCommit: false, forcePushRequired: false,
          explicitPushAuthority: true, canonicalLineageAdvanced: false, remoteLineageAdvanced: false,
          integrationContainmentProven: false, remoteContainmentProven: false, ambiguousUniqueSourceBytes: false,
          childGoalReferencesCustody: false, durableEscrowOutsideDisposableWorkspace: true, retirementObserved: false },
      },
    });
    const anchor = {
      kind: "SAME_GOAL_PREDECESSOR_ANCHOR" as const,
      version: 1 as const,
      predecessorGoalVersionId: sourceVersion.id,
      predecessorGoalRepoBindingId: sourceBinding.bindingId,
      custodyId: predecessorCustody.custodyId,
      revision: predecessorCustody.revision,
      identityDigest: predecessorCustody.identityDigest,
    };

    const beforeMigration = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: sourceJob.id } });
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "EngineeringExecutionJob_orphan_disposition_immutable_trg" ON "EngineeringExecutionJob"');
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS "planloop_enforce_engineering_execution_job_orphan_disposition_immutable"()');
    await prisma.$executeRawUnsafe('ALTER TABLE "EngineeringExecutionJob" DROP CONSTRAINT IF EXISTS "EngineeringExecutionJob_orphanDisposition_identity_check"');
    await prisma.$executeRawUnsafe('ALTER TABLE "EngineeringExecutionJob" DROP COLUMN IF EXISTS "orphanDisposition"');
    await prisma.$executeRawUnsafe('DELETE FROM "_prisma_migrations" WHERE "migration_name" = $1', "0037_orphan_run_disposition_evidence");
    await prisma.$disconnect();
    await runPrismaMigrateDeploy(isolated.url, 120_000);
    prisma = new PrismaClient({ datasources: { db: { url: isolated.url } } });
    clients.push(prisma);
    const afterMigration = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: sourceJob.id } });
    expect(afterMigration).toMatchObject({
      id: beforeMigration.id,
      organizationId: beforeMigration.organizationId,
      workspaceId: beforeMigration.workspaceId,
      intentId: beforeMigration.intentId,
      intentRevisionId: beforeMigration.intentRevisionId,
      goalId: beforeMigration.goalId,
      goalVersionId: beforeMigration.goalVersionId,
      repositoryBindingId: beforeMigration.repositoryBindingId,
      repositoryId: beforeMigration.repositoryId,
      targetDeviceId: beforeMigration.targetDeviceId,
      executionRunId: beforeMigration.executionRunId,
      writerLeaseId: beforeMigration.writerLeaseId,
      status: "RUNNING",
      terminalAt: null,
      terminalResult: null,
      orphanDisposition: null,
    });
    custodyStore = new PrismaWriterLeaseCustodyStore(prisma);

    const leaseWaitMs = Math.max(0, Date.parse(issued.lease.expiresAt) - Date.now() + 150);
    if (leaseWaitMs > 0) await new Promise(resolve => setTimeout(resolve, leaseWaitMs));
    const fenceTime = Date.now();
    const signed = signedDispositionEvidence({
      ids: {
        organizationId, workspaceId, goalVersionId: sourceVersion.id, intentRevisionId: rootRevisionId,
        goalId, jobId, intentId: rootIntentId, executionRunId: runId, writerLeaseId: issued.lease.leaseId,
        repositoryBindingId: sourceBinding.bindingId, repositoryId, deviceId, sessionId,
        authorityRevision: sourceBinding.authorityRevision, leaseEpoch: issued.lease.epoch,
        fencingToken: issued.lease.fencingToken, scopeDigest: sourceScopeDigest,
        allowedPathsDigest: computePayloadDigest([...paths].sort()), pathDigest: locationHash1,
        canonicalRemoteDigest: sha(remote), branch, head, statusDigest,
      },
      devicePrivateKey: deviceKeys.privateKey,
      supervisorPrivateKey: supervisorKeys.privateKey,
      fenceTime,
    });
    const invalidBindingDisposition = {
      contractVersion: 1,
      source: "PLANLOOP_ORPHAN_DISPOSITION_APPLIED",
      dispositionId: signed.evidence.dispositionId,
      organizationId, workspaceId, intentId: rootIntentId, intentRevisionId: rootRevisionId,
      goalId, goalVersionId: sourceVersion.id, jobId, executionRunId: runId,
      repositoryId, repositoryBindingId: randomUUID(), deviceId, writerLeaseId: issued.lease.leaseId,
      writerEpoch: issued.lease.epoch, writerFencingToken: issued.lease.fencingToken,
      currentEpoch: issued.lease.epoch + 1, currentFencingToken: issued.lease.fencingToken + 1,
      fenceRecoveryId: randomUUID(), fenceEventDigest: sha("invalid-binding-fence"),
      dispositionDigest: sha("invalid-binding-disposition"), appliedAt: iso(signed.appliedAt),
      evidence: signed.evidence,
    };
    await expect(prisma.engineeringExecutionJob.update({ where: { id: jobId },
      data: { orphanDisposition: invalidBindingDisposition as any } })).rejects.toThrow();
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } }))
      .resolves.toMatchObject({ orphanDisposition: null, status: "RUNNING" });
    await recoverOrphanedWriter(custodyStore, {
      organizationId, workspaceId, repositoryBindingId: sourceBinding.bindingId, actorUserId: userId,
      leaseId: issued.lease.leaseId, expectedEpoch: issued.lease.epoch,
      expectedFencingToken: issued.lease.fencingToken, expectedLeaseDigest: computeWriterLeaseDigest(issued.lease),
      canonicalHead: head, canonicalStatusDigest: statusDigest,
      fencedWorktreeDigests: [sha("isolated-test-snapshot")], overlappingPaths: [],
      idempotencyKey: "isolated-orphan-fence-" + jobId, now: fenceTime + 10,
    });
    const otherUserId = randomUUID();
    const otherMembershipId = randomUUID();
    await prisma.user.create({ data: { id: otherUserId, subjectHash: sha(otherUserId) } });
    await prisma.membership.create({ data: { id: otherMembershipId, userId: otherUserId, workspaceId,
      role: "workspace_member", status: "ACTIVE" } });
    const writerEventsBeforeDeniedApply = await custodyStore.listEvents({
      organizationId, workspaceId, repositoryBindingId: sourceBinding.bindingId,
    });
    await expect(applyOrphanExecutionDispositionV1({
      prisma, organizationId, workspaceId, actorUserId: otherUserId, actorMembershipId: otherMembershipId,
      evidence: signed.evidence, supervisorVerifier: verifier, now: new Date(signed.appliedAt),
    })).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } }))
      .resolves.toMatchObject({ status: "RUNNING", orphanDisposition: null });
    await expect(custodyStore.listEvents({ organizationId, workspaceId, repositoryBindingId: sourceBinding.bindingId }))
      .resolves.toEqual(writerEventsBeforeDeniedApply);

    const wrongPath = signedDispositionEvidence({
      ids: {
        organizationId, workspaceId, goalVersionId: sourceVersion.id, intentRevisionId: rootRevisionId,
        goalId, jobId, intentId: rootIntentId, executionRunId: runId, writerLeaseId: issued.lease.leaseId,
        repositoryBindingId: sourceBinding.bindingId, repositoryId, deviceId, sessionId,
        authorityRevision: sourceBinding.authorityRevision, leaseEpoch: issued.lease.epoch,
        fencingToken: issued.lease.fencingToken, scopeDigest: sourceScopeDigest,
        allowedPathsDigest: computePayloadDigest([...paths].sort()), pathDigest: sha("mismatched-executor-path"),
        canonicalRemoteDigest: sha(remote), branch, head, statusDigest,
      },
      devicePrivateKey: deviceKeys.privateKey, supervisorPrivateKey: supervisorKeys.privateKey, fenceTime,
    });
    await expect(applyOrphanExecutionDispositionV1({
      prisma, organizationId, workspaceId, actorUserId: userId, actorMembershipId: membershipId,
      evidence: wrongPath.evidence, supervisorVerifier: verifier, now: new Date(wrongPath.appliedAt),
    })).rejects.toMatchObject({ code: "ORPHAN_EXECUTOR_PATH_HISTORY_MISMATCH" });
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } }))
      .resolves.toMatchObject({ orphanDisposition: null, status: "RUNNING" });

    const applied = await applyOrphanExecutionDispositionV1({
      prisma, organizationId, workspaceId, actorUserId: userId, actorMembershipId: membershipId,
      evidence: signed.evidence, supervisorVerifier: verifier, now: new Date(signed.appliedAt),
    });
    expect(applied).toMatchObject({ state: "APPLIED", executionAuthority: false, jobId, executionRunId: runId });
    const sourceAfterDisposition = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(sourceAfterDisposition).toMatchObject({
      status: "RUNNING", executionRunId: runId, writerLeaseId: issued.lease.leaseId, terminalAt: null, terminalResult: null,
    });
    expect(sourceAfterDisposition.orphanDisposition).toMatchObject({
      source: "PLANLOOP_ORPHAN_DISPOSITION_APPLIED", dispositionId: signed.evidence.dispositionId,
      currentEpoch: applied.currentEpoch, currentFencingToken: applied.currentFencingToken,
    });
    const originalWriterEventCount = await prisma.auditEvent.count({
      where: { organizationId, resourceType: "WRITER_LEASE", resourceId: sourceBinding.bindingId },
    });
    await expect(applyOrphanExecutionDispositionV1({
      prisma, organizationId, workspaceId, actorUserId: userId, actorMembershipId: membershipId,
      evidence: signed.evidence, supervisorVerifier: verifier, now: new Date(signed.appliedAt),
    })).resolves.toMatchObject({ state: "REUSED", executionAuthority: false, dispositionId: signed.evidence.dispositionId });
    await expect(prisma.auditEvent.count({
      where: { organizationId, resourceType: "WRITER_LEASE", resourceId: sourceBinding.bindingId },
    })).resolves.toBe(originalWriterEventCount);
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } }))
      .resolves.toMatchObject({ status: "RUNNING", terminalAt: null, terminalResult: null });
    await expect(prisma.engineeringExecutionJob.update({ where: { id: jobId },
      data: { orphanDisposition: { ...(sourceAfterDisposition.orphanDisposition as any), dispositionDigest: sha("changed") } as any },
    })).rejects.toThrow(/immutable/i);
    await expect(prisma.auditEvent.count({
      where: { organizationId, resourceType: "WRITER_LEASE", resourceId: sourceBinding.bindingId },
    })).resolves.toBe(originalWriterEventCount);

    const authorization = v2Authorization();
    const targetContract = parseGoalContractPayloadByVersion({
      ...baseContract,
      verificationPolicy: { ...baseContract.verificationPolicy, predecessorAnchor: anchor, orphanContinuationV2: authorization },
    }, 2);
    const targetVersion = await createGoalVersion(prisma, {
      goalId, workspaceId, actorUserId: userId, version: 2, contractSchemaVersion: 2, contractPayload: targetContract,
    });
    await transitionGoalVersion(prisma, { goalVersionId: sourceVersion.id, workspaceId, actorUserId: userId,
      toStatus: "SUPERSEDED", changeReason: "preserve the isolated V1 source", diffDigest: sha("supersede-v1"),
      evidenceValidityImpact: "historical V1 Job and lease remain immutable", planInvalidationAssessment: "V2 requires a new Binding and Scope" });
    await transitionGoalVersion(prisma, { goalVersionId: targetVersion.id, workspaceId, actorUserId: userId,
      toStatus: "ACTIVE", changeReason: "activate bounded V2 orphan continuation", diffDigest: sha("activate-v2"),
      evidenceValidityImpact: "source V1 remains unresolved and fenced", planInvalidationAssessment: "successor receives no Run or Writer Lease at dispatch" });

    const currentLocationBeforeFault = await prisma.deviceRepositoryLocation.findUniqueOrThrow({
      where: { deviceId_repositoryId: { deviceId, repositoryId } },
    });
    const registryBeforeSupportedPathAttempt = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId }, select: { registryRevision: true },
    });
    // The supported declaration path cannot create the legacy stale-revision
    // state while preserving this exact orphan Binding: after V1 is superseded,
    // it rejects because the current formal Binding's GoalVersion is inactive.
    await expect(declareRepositoryForDevice(prisma, {
      organizationId, workspaceId, membershipId, deviceId, actorUserId: userId,
      logicalKey: "orphan-" + repositoryId, displayName: "Orphan V1 to V2 PostgreSQL fixture", canonicalAlias: "planloop",
      normalizedRemoteIdentity: remote, defaultBranch: branch, canonicalRepoPathHash: sha("successor-repository-location"),
      repositoryId, expectedRegistryRevision: registryBeforeSupportedPathAttempt.registryRevision,
      expectedLocationRevision: currentLocationBeforeFault.locationRevision,
    })).rejects.toMatchObject({ code: "ATTESTATION_STALE" });
    await expect(prisma.deviceRepositoryLocation.findUniqueOrThrow({
      where: { deviceId_repositoryId: { deviceId, repositoryId } },
    })).resolves.toMatchObject({ canonicalRepoPathHash: locationHash1, locationRevision: 1 });
    await expect(prisma.goalRepoBinding.count({ where: { sessionId } })).resolves.toBe(1);
    // Explicit legacy stale-state fault injection: current supported APIs
    // intentionally cannot produce this exact same predecessor-preserving gap.
    await prisma.deviceRepositoryLocation.update({
      where: { deviceId_repositoryId: { deviceId, repositoryId } },
      data: { canonicalRepoPathHash: sha("successor-repository-location"), locationRevision: 2, observedAt: new Date() },
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    const sessionBeforeRebind = await prisma.controlSession.findUniqueOrThrow({ where: { id: sessionId } });
    await prisma.controlSession.update({ where: { id: sessionId },
      data: { authorityRevision: sourceBinding.authorityRevision + 1 } });
    const targetBinding = await bindGoalRepository(prisma, userId, {
      workspaceId, sessionId, goalId, goalVersionId: targetVersion.id,
      expectedAuthorityRevision: sessionBeforeRebind.authorityRevision + 1,
      repositoryId, canonicalRemoteIdentity: remote, branch, inheritedHead: head, inheritedStatusDigest: statusDigest,
    }, sourceBinding.bindingId, verifier);
    expect(targetBinding).toMatchObject({
      goalVersionId: targetVersion.id, goalVersion: 2,
      authorityRevision: sourceBinding.authorityRevision + 2,
    });
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } }))
      .resolves.toMatchObject({ status: "RUNNING", goalVersionId: sourceVersion.id,
        repositoryBindingId: sourceBinding.bindingId, executionRunId: runId, writerLeaseId: issued.lease.leaseId });

    const plan = canonicalizeExecutionPlanPayload({
      schema: "planloop.execution-plan", version: 2, operationClass: "SOURCE_MUTATION",
      action: "Continue the exact same Goal under V2.", orphanContinuationV2: authorization,
    });
    const planVersionId = randomUUID();
    const scopeDigest = executionScopeDigest({
      organizationId, workspaceId, goalId, goalVersionId: targetVersion.id, repositoryBindingId: targetBinding.bindingId,
      planVersionId, planDigest: executionPlanDigest(plan.bytes), scopeVersion: 1, allowedRelativePaths: paths,
    });
    const scopeId = randomUUID();
    await prisma.executionScopeApprovalVersion.create({ data: {
      id: scopeId, organizationId, workspaceId, goalId, goalVersionId: targetVersion.id,
      repositoryBindingId: targetBinding.bindingId, planVersionId, planPayload: plan.payload as any,
      planDigest: executionPlanDigest(plan.bytes), scopeVersion: 1, allowedRelativePaths: paths,
      scopeDigest, status: "ACTIVE", approvedByUserId: userId,
    } });
    for (const acceptanceClaim of (targetContract as any).acceptanceClaims) {
      await createGoalClaim(prisma, {
        organizationId, workspaceId, goalId, claimKey: acceptanceClaim.claimId,
        proposition: acceptanceClaim.proposition, scope: acceptanceClaim.scope,
        required: acceptanceClaim.required, criticality: acceptanceClaim.criticality,
        applicability: acceptanceClaim.applicability, epistemicState: "UNVERIFIED",
      });
    }

    const dispatchNow = new Date(signed.appliedAt + 1_000);
    // The production dispatch invokes the same independently exported V1→V2
    // edge verifier again before materializing a child. A PENDING Job below is
    // the observable proof that the persisted PostgreSQL edge was accepted.
    const graph = await prisma.$transaction(tx => readGoalClaimGraphInTransaction(tx, {
      organizationId, workspaceId, goalId, sessionId, actorMembershipId: membershipId,
      goalVersionId: targetVersion.id, jobId, executionRunId: runId, now: dispatchNow,
    }, { goalVersionId: targetVersion.id, repositoryBindingId: targetBinding.bindingId }));
    expect(graph.goalClaimCoverage, JSON.stringify({ coverage: graph.goalClaimCoverage,
      accepted: (targetContract as any).acceptanceClaims,
      claims: graph.claims.map(claim => ({ claimKey: claim.claimKey, proposition: claim.proposition, scope: claim.scope,
        required: claim.required, criticality: claim.criticality, applicability: claim.applicability })) }))
      .toMatchObject({ state: "PROJECTED", goalVersionId: targetVersion.id });
    const parallelPrisma = new PrismaClient({ datasources: { db: { url: isolated.url } } });
    clients.push(parallelPrisma);
    const dispatch = (db: PrismaClient = prisma, now: Date = dispatchNow) => createGoalContinuationOrphanSuccessorForCurrentSession({
      prisma: db, writerLeaseCustody: new PrismaWriterLeaseCustodyStore(db), supervisorVerifier: verifier,
      organizationId, workspaceId, actorUserId: userId, actorMembershipId: membershipId, sessionId, deviceId, now,
    });
    const concurrentDispatches = await Promise.all([dispatch(prisma), dispatch(parallelPrisma)]);
    expect(concurrentDispatches.map(result => result.state).sort()).toEqual(["CREATED", "REUSED"]);
    const created = concurrentDispatches.find(result => result.state === "CREATED");
    const reusedConcurrent = concurrentDispatches.find(result => result.state === "REUSED");
    if (!created || !reusedConcurrent) throw new Error("concurrent dispatch did not yield one durable winner and one exact replay");
    expect(reusedConcurrent).toMatchObject({ jobId: created.jobId, successorIntentId: created.successorIntentId });
    expect(created, JSON.stringify(created)).toMatchObject({ contractVersion: 2, state: "CREATED", executionAuthority: false,
      jobId: expect.any(String), successorIntentId: expect.any(String) });
    const child = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: created.jobId! } });
    expect(child).toMatchObject({
      status: "PENDING", intentId: created.successorIntentId, goalId, goalVersionId: targetVersion.id,
      repositoryBindingId: targetBinding.bindingId, repositoryId, executionRunId: null, writerLeaseId: null,
    });
    const sourceEventsBeforeSuccessorAdmission = await new PrismaWriterLeaseCustodyStore(prisma).listEvents({
      organizationId, workspaceId, repositoryBindingId: sourceBinding.bindingId,
    });
    const beforeDispatchReplay = await prisma.engineeringExecutionJob.count({ where: { repositoryId } });
    await expect(dispatch()).resolves.toMatchObject({ state: "REUSED", jobId: child.id, successorIntentId: child.intentId });
    await expect(prisma.engineeringExecutionJob.count({ where: { repositoryId } })).resolves.toBe(beforeDispatchReplay);

    // The pending child now goes through the existing current-Session Claim and
    // signed Execution Admission. Concurrent exact retries must allocate one
    // new Run/WriterLease and return the same receipt to the retry.
    const claimNow = new Date();
    const successorClaimed = await claimPendingEngineeringExecutionJob({
      prisma, organizationId, workspaceId, sessionId, deviceId,
      writerLeaseCustody: new PrismaWriterLeaseCustodyStore(prisma),
      orphanDispositionSupervisorVerifier: verifier, now: claimNow,
    });
    expect(successorClaimed).toMatchObject({ id: child.id, status: "CLAIMED", executionRunId: null, writerLeaseId: null });
    const successorAdmissionNow = Date.now();
    const admittedLocation = await prisma.deviceRepositoryLocation.findUniqueOrThrow({
      where: { deviceId_repositoryId: { deviceId, repositoryId } },
    });
    const admissionFacts: ExecutionAdmissionObservationV1ProofPayload = {
      organizationId, workspaceId, sessionId, deviceId,
      intentId: child.intentId, repositoryId, goalId, goalVersionId: targetVersion.id,
      repositoryBindingId: targetBinding.bindingId, branch, head, statusDigest,
      worktreeIdentity: { pathDigest: admittedLocation.canonicalRepoPathHash, device: "101", inode: "201",
        locationRevision: admittedLocation.locationRevision },
      requestId: randomUUID(), nonce: randomUUID(), issuedAt: new Date(successorAdmissionNow).toISOString(),
    };
    const admissionRequest = { requestVersion: 1, purpose: "EXECUTION_ADMISSION", facts: admissionFacts,
      signature: sign(null, Buffer.from(canonicalExecutionAdmissionObservationV1Bytes(admissionFacts)), deviceKeys.privateKey).toString("base64url") };
    const admitOn = (db: PrismaClient) => admitExecutionAndIssueWriterLease({
      prisma: db, writerLeaseCustody: new PrismaWriterLeaseCustodyStore(db),
      orphanDispositionSupervisorVerifier: verifier, organizationId, actorUserId: userId,
      request: admissionRequest, now: successorAdmissionNow,
    });
    const concurrentAdmissions = await Promise.all([admitOn(prisma), admitOn(parallelPrisma)]);
    expect(concurrentAdmissions.map(result => result.reused).sort()).toEqual([false, true]);
    expect(concurrentAdmissions[0].writerLease).toEqual(concurrentAdmissions[1].writerLease);
    expect(concurrentAdmissions[0].executionRunId).toBe(concurrentAdmissions[1].executionRunId);
    const newAdmission = concurrentAdmissions.find(result => !result.reused)!;
    expect(newAdmission.executionJobId).toBe(child.id);
    expect(newAdmission.executionRunId).not.toBe(runId);
    expect(newAdmission.writerLease.leaseId).not.toBe(issued.lease.leaseId);
    const admittedChild = await prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: child.id } });
    expect(admittedChild).toMatchObject({ status: "RUNNING", executionRunId: newAdmission.executionRunId,
      writerLeaseId: newAdmission.writerLease.leaseId, repositoryBindingId: targetBinding.bindingId,
      goalVersionId: targetVersion.id, terminalAt: null, terminalResult: null });
    const targetEventsAfterAdmission = await new PrismaWriterLeaseCustodyStore(prisma).listEvents({
      organizationId, workspaceId, repositoryBindingId: targetBinding.bindingId,
    });
    expect(targetEventsAfterAdmission.filter(event => event.action === "WRITER_LEASE_ISSUED"
      && event.lease.executionRunId === newAdmission.executionRunId && event.lease.leaseId === newAdmission.writerLease.leaseId)).toHaveLength(1);
    await expect(new PrismaWriterLeaseCustodyStore(prisma).listEvents({
      organizationId, workspaceId, repositoryBindingId: sourceBinding.bindingId,
    })).resolves.toEqual(sourceEventsBeforeSuccessorAdmission);
    const sourceCustodyAfterAdmission = await readWriterLeaseCustody(new PrismaWriterLeaseCustodyStore(prisma), {
      organizationId, workspaceId, repositoryBindingId: sourceBinding.bindingId,
    }, Date.now());
    expect(sourceCustodyAfterAdmission).toMatchObject({ resolutionStatus: "FENCED", writerAuthority: "RELEASED",
      lease: { leaseId: issued.lease.leaseId, executionRunId: runId },
      currentEpoch: applied.currentEpoch, currentFencingToken: applied.currentFencingToken });
    expect(targetEventsAfterAdmission.filter(event => event.lease.executionRunId === runId)).toHaveLength(0);

    const siblingSessionId = randomUUID();
    const siblingScopeId = randomUUID();
    const siblingPlanVersionId = randomUUID();
    const siblingPlan = canonicalizeExecutionPlanPayload({
      schema: "planloop.execution-plan", version: 2, operationClass: "SOURCE_MUTATION",
      action: "Test a competing Binding Writer", orphanContinuationV2: authorization,
    });
    await prisma.controlSession.create({ data: {
      id: siblingSessionId, organizationId, workspaceId, deviceId, membershipId,
      projectRef: null, activeGoalRef: null, repositoryId, authorityRevision: 1, status: "ACTIVE",
    } });
    const siblingBinding = await bindGoalRepository(prisma, userId, {
      workspaceId, sessionId: siblingSessionId, goalId, goalVersionId: targetVersion.id,
      expectedAuthorityRevision: 1, repositoryId, canonicalRemoteIdentity: remote, branch,
      inheritedHead: head, inheritedStatusDigest: statusDigest,
    });
    const siblingBindingId = siblingBinding.bindingId;
    const siblingScopeDigest = executionScopeDigest({
      organizationId, workspaceId, goalId, goalVersionId: targetVersion.id, repositoryBindingId: siblingBindingId,
      planVersionId: siblingPlanVersionId, planDigest: executionPlanDigest(siblingPlan.bytes),
      scopeVersion: 1, allowedRelativePaths: paths,
    });
    await prisma.executionScopeApprovalVersion.create({ data: {
      id: siblingScopeId, organizationId, workspaceId, goalId, goalVersionId: targetVersion.id,
      repositoryBindingId: siblingBindingId, planVersionId: siblingPlanVersionId,
      planPayload: siblingPlan.payload as any, planDigest: executionPlanDigest(siblingPlan.bytes),
      scopeVersion: 1, allowedRelativePaths: paths, scopeDigest: siblingScopeDigest,
      status: "ACTIVE", approvedByUserId: userId,
    } });
    const siblingLeaseStore = new PrismaWriterLeaseCustodyStore(prisma);
    const siblingIssueNow = Date.now();
    const siblingLease = await siblingLeaseStore.withScopeLock({
      organizationId, workspaceId, repositoryBindingId: siblingBindingId, actorUserId: userId,
    }, locked => issueWriterLeaseWithinLockedTransaction(locked, {
      organizationId, workspaceId, repositoryBindingId: siblingBindingId, actorUserId: userId,
      deviceId, executionRunId: randomUUID(), expectedHead: head, allowedRelativePaths: paths,
      scopeApprovalId: siblingScopeId, scopeDigest: siblingScopeDigest,
      requestId: randomUUID(), requestDigest: sha("sibling-writer"),
      sessionId: siblingSessionId, now: siblingIssueNow, leaseTtlMs: 60 * 60_000,
    }));
    expect(siblingLease.lease.leaseId).toBeTruthy();
    const beforeCrossBindingBlock = await prisma.engineeringExecutionJob.count({ where: { repositoryId } });
    await expect(prisma.$transaction(tx => withWriterLeaseScopeLockInTransaction(tx, {
      organizationId, workspaceId, repositoryBindingId: targetBinding.bindingId, actorUserId: userId,
    }, ledger => assertRepoWideWriterCustodyInTransaction({
      tx, ledger, organizationId, workspaceId, repositoryId, now: Date.now(),
      allowAppliedOrphanBindingId: sourceBinding.bindingId,
      allowExistingAdmission: { bindingId: targetBinding.bindingId, leaseId: newAdmission.writerLease.leaseId,
        executionRunId: newAdmission.executionRunId },
    })))).rejects.toMatchObject({ code: "REPOSITORY_WRITER_CUSTODY_UNRESOLVED" });
    await expect(prisma.engineeringExecutionJob.count({ where: { repositoryId } })).resolves.toBe(beforeCrossBindingBlock);
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: jobId } }))
      .resolves.toMatchObject({ status: "RUNNING", terminalAt: null, terminalResult: null, writerLeaseId: issued.lease.leaseId });
    await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: child.id } }))
      .resolves.toMatchObject({ status: "RUNNING", executionRunId: newAdmission.executionRunId,
        writerLeaseId: newAdmission.writerLease.leaseId, terminalAt: null, terminalResult: null });
  }, 120_000);
});
