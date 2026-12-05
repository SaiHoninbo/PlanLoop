import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  REGISTERED_CAPABILITY_IDS,
  canonicalJson,
  admitExecutionRequest,
  canonicalGoalVersionBytes,
  createTypedExecutionBoundaryV1,
  evaluateCapabilityPolicyV2,
  isRelativePathWithinAllowedPath,
  parseGoalContractV2Payload,
  parseExecutionRequestAdmissionInput,
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  parseGoalContinuationSuccessorLineageV1,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  goalContinuationOrphanAuthorizationDigestV2,
  parseOrphanGoalContinuationLineageV2,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  type ControlAuthoritySnapshotV2,
  type ExecutionRequestAdmissionInput,
  type GoalContinuationSuccessorLineageV1,
  type OrphanGoalContinuationLineageV2,
  type WriterLease,
} from "@planloop/shared-contracts";
import { readGoalClaimGraph } from "./claimEvidenceService.js";
import { readEngineeringIntent } from "./engineeringIntentService.js";
import { CloudDomainError } from "./errors.js";
import { parseExecutionPlanV1 } from "./executionPlanV1.js";
import { parseExecutionPlanV2 } from "./executionPlanV2.js";
import {
  canonicalizeApprovedRelativePaths,
  canonicalizeExecutionPlanPayload,
  executionPlanDigest,
  executionScopeDigest,
} from "./executionScopeApprovalService.js";
import {
  createWriterLeaseLedgerReaderInTransaction,
  readWriterLeaseCustody,
  type WriterLeaseCustodyStore,
  type WriterLeaseLedgerEvent,
} from "./writerLeaseRecoveryService.js";
import { verifyGoalContinuationOrphanSuccessorJobLineageV2 } from "./engineeringExecutionJobService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";

export const MAX_REQUESTED_PATHS = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

export interface TrustedExecutionIntentProjection {
  executionRunId: string;
  writerLeaseId: string;
  scopeApprovalId: string;
  scopeDigest: string;
  executionRequest: ExecutionRequestAdmissionInput;
  /** Present only for a semantically explicit V2 plan; this is a verified
   * Cloud projection for an owner-side compiler, not a wire authority claim. */
  directiveIntent?: TrustedDirectiveIntentV2;
}

export interface TrustedGoalDagCompilerInputEnvelopeV1 {
  contractVersion: 1;
  payloadDigest: string;
  payloadBase64: string;
}

export interface TrustedSuccessorLineageEnvelopeV1 {
  contractVersion: 1;
  payloadDigest: string;
  payloadBase64: string;
}

export interface TrustedDirectiveIntentV2 {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  planVersionId: string;
  repositoryBindingId: string;
  executionRunId: string;
  writerLeaseId: string;
  scopeApprovalId: string;
  scopeDigest: string;
  expectedHead: string;
  approvedRelativePaths: readonly string[];
  requestedPaths: readonly string[];
  action: string;
  operationClass: "SOURCE_MUTATION";
  executionRequest: ExecutionRequestAdmissionInput;
  /** Optional owner-side continuation seed derived from the persisted human
   * scope approval and its exact immutable GoalVersion. */
  continuationAuthority?: {
    contractVersion: 1;
    approvedByUserId: string;
    approvedAt: string;
    goalVersionId: string;
    goalVersionDigest: string;
    acceptanceCriteria: readonly { criterionId: string; required: boolean }[];
    goalDagCompilerInput?: TrustedGoalDagCompilerInputEnvelopeV1;
    successorLineageV1?: TrustedSuccessorLineageEnvelopeV1;
    orphanSuccessorLineageV2?: TrustedSuccessorLineageEnvelopeV1;
  };
}

export interface ProjectTrustedExecutionIntentInput {
  prisma: PrismaClient;
  engineeringIntentPrisma?: PrismaClient;
  writerLeaseCustody: WriterLeaseCustodyStore;
  orphanDispositionSupervisorVerifier?: OrphanDispositionSupervisorVerifier | null;
  organizationId: string;
  actorUserId: string;
  actorMembershipId?: string;
  admissionRequestId: string;
  requestedPaths: readonly string[];
  capabilityPolicyV2?: ControlAuthoritySnapshotV2;
  now?: number;
}

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function projectGoalDagCompilerInputV1(input: {
  request: ProjectTrustedExecutionIntentInput;
  issue: WriterLeaseLedgerEvent & { admission: NonNullable<WriterLeaseLedgerEvent["admission"]> };
  scope: any;
  lease: WriterLease;
  goalVersion: any;
  goalContract: ReturnType<typeof parseGoalContractV2Payload>;
  controlSession: any;
  repositoryBinding: any;
  executionRequest: ExecutionRequestAdmissionInput;
  action: string;
  capabilityPolicy: ControlAuthoritySnapshotV2;
  now: number;
}): Promise<{ goalDagCompilerInput: TrustedGoalDagCompilerInputEnvelopeV1; successorLineageV1?: TrustedSuccessorLineageEnvelopeV1; orphanSuccessorLineageV2?: TrustedSuccessorLineageEnvelopeV1 } | undefined> {
  const engineeringPrisma = input.request.engineeringIntentPrisma as (PrismaClient & Record<string, any>) | undefined;
  const membershipId = input.request.actorMembershipId;
  if (!engineeringPrisma || !membershipId) return undefined;
  try {
    const job = await engineeringPrisma.engineeringExecutionJob?.findUnique?.({ where: { executionRunId: input.lease.executionRunId } });
    if (!job
      || job.status !== "RUNNING"
      || job.executionRunId !== input.lease.executionRunId
      || job.writerLeaseId !== input.lease.leaseId
      || job.organizationId !== input.scope.organizationId
      || job.workspaceId !== input.scope.workspaceId
      || job.goalId !== input.scope.goalId
      || job.goalVersionId !== input.scope.goalVersionId
      || job.repositoryBindingId !== input.scope.repositoryBindingId
      || job.repositoryId !== input.repositoryBinding.repositoryId
      || job.targetDeviceId !== input.lease.ownerId
      || job.intentRevisionId === undefined
      || job.intentId === undefined) return undefined;

    const intentReadback = await readEngineeringIntent(
      engineeringPrisma,
      job.intentId,
      input.scope.organizationId,
      input.scope.workspaceId,
    );
    const intent = intentReadback.intent.payload;
    if (intentReadback.authority !== "CLOUD_AUTHORITATIVE"
      || intentReadback.intent.revisionId !== job.intentRevisionId
      || intentReadback.intent.state !== "INTENT_READY"
      || intent.state !== "INTENT_READY"
      || intent.intentId !== job.intentId
      || intent.revisionIdentity.revisionId !== job.intentRevisionId
      || intentReadback.goal.authority !== "CLOUD_AUTHORITATIVE"
      || intentReadback.goal.linkedGoalId !== input.scope.goalId
      || !Array.isArray(intent.requestedPaths)
      || canonicalizeApprovedRelativePaths(intent.requestedPaths).join("\n") !== canonicalizeApprovedRelativePaths(input.request.requestedPaths).join("\n")) return undefined;
    const successorLineageV1: GoalContinuationSuccessorLineageV1 | undefined = intent.version === 3 && intent.successorV1
      ? parseGoalContinuationSuccessorLineageV1(intent.successorV1)
      : undefined;
    const orphanSuccessorLineageV2: OrphanGoalContinuationLineageV2 | undefined = intent.version === 3 && intent.orphanSuccessorV2
      ? parseOrphanGoalContinuationLineageV2(intent.orphanSuccessorV2)
      : undefined;
    if (successorLineageV1 && orphanSuccessorLineageV2) return undefined;
    if (successorLineageV1) {
      const successorAuthorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(input.goalVersion.contractPayload, 2);
      const plannedPaths = [...new Set(successorLineageV1.dispatchPlan.flatMap(lane => lane.scope))].sort();
      if (successorLineageV1.successorIntentId !== job.intentId
        || successorLineageV1.rootIntentId !== input.controlSession.projectRef
        || successorLineageV1.goalId !== input.scope.goalId
        || successorLineageV1.goalVersionId !== input.goalVersion.id
        || successorLineageV1.goalVersionDigest.toLowerCase() !== input.goalVersion.contractDigest.toLowerCase()
        || successorLineageV1.repositoryId !== input.repositoryBinding.repositoryId
        || successorLineageV1.repositoryBindingId !== input.repositoryBinding.id
        || successorLineageV1.authorityRevision !== input.controlSession.authorityRevision
        || successorLineageV1.executionScopeApprovalId !== input.scope.id
        || successorLineageV1.scopeDigest !== input.scope.scopeDigest
        || successorLineageV1.predecessorJobId === job.id
        || successorLineageV1.predecessorRunId === input.lease.executionRunId
        || plannedPaths.join("\n") !== canonicalizeApprovedRelativePaths(intent.requestedPaths).join("\n")
        || goalContinuationSuccessorAuthorizationDigestV1(successorAuthorization) !== successorLineageV1.authorizationDigest
        || successorLineageV1.dispatchPlan.some(lane => lane.requiredCapabilities.some(capability => !successorAuthorization.allowedCapabilities.includes(capability)))) {
        return undefined;
      }
    }
    if (orphanSuccessorLineageV2) {
      if (!input.request.orphanDispositionSupervisorVerifier || typeof engineeringPrisma.$transaction !== "function") return undefined;
      const verifiedRoot = await engineeringPrisma.$transaction(async (tx: any) => {
        const currentSession = await tx.controlSession.findUnique({ where: { id: input.controlSession.id } });
        const currentBinding = await tx.goalRepoBinding.findUnique({ where: { id: input.repositoryBinding.id } });
        const currentJob = await tx.engineeringExecutionJob.findUnique({ where: { id: job.id } });
        const currentRevision = await tx.engineeringIntentRevision.findUnique({ where: { id: job.intentRevisionId } });
        if (!currentSession || !currentBinding || !currentJob || !currentRevision) return null;
        return verifyGoalContinuationOrphanSuccessorJobLineageV2({ tx, organizationId: input.scope.organizationId,
          workspaceId: input.scope.workspaceId, session: currentSession, binding: currentBinding, job: currentJob,
          revision: currentRevision, writerLeaseCustody: createWriterLeaseLedgerReaderInTransaction(tx),
          supervisorVerifier: input.request.orphanDispositionSupervisorVerifier ?? null, now: new Date(input.now ?? Date.now()) });
      }, { isolationLevel: "Serializable" });
      const orphanAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(input.goalVersion.contractPayload, 2);
      const plannedPaths = [...new Set(orphanSuccessorLineageV2.dispatchPlan.flatMap(lane => lane.scope))].sort();
      if (verifiedRoot !== input.controlSession.projectRef || orphanSuccessorLineageV2.successorIntentId !== job.intentId
        || orphanSuccessorLineageV2.rootIntentId !== input.controlSession.projectRef
        || orphanSuccessorLineageV2.goalId !== input.scope.goalId || orphanSuccessorLineageV2.goalVersionId !== input.goalVersion.id
        || orphanSuccessorLineageV2.goalVersionDigest.toLowerCase() !== input.goalVersion.contractDigest.toLowerCase()
        || orphanSuccessorLineageV2.repositoryId !== input.repositoryBinding.repositoryId
        || orphanSuccessorLineageV2.successorBindingId !== input.repositoryBinding.id
        || orphanSuccessorLineageV2.authorityRevision !== input.controlSession.authorityRevision
        || orphanSuccessorLineageV2.executionScopeApprovalId !== input.scope.id
        || orphanSuccessorLineageV2.scopeDigest !== input.scope.scopeDigest
        || orphanSuccessorLineageV2.predecessorJobId === job.id || orphanSuccessorLineageV2.predecessorRunId === input.lease.executionRunId
        || plannedPaths.join("\n") !== canonicalizeApprovedRelativePaths(intent.requestedPaths).join("\n")
        || orphanAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION"
        || goalContinuationOrphanAuthorizationDigestV2(orphanAuthorization) !== orphanSuccessorLineageV2.authorizationDigest
        || goalContinuationSuccessorPlanDigestV1(orphanSuccessorLineageV2.dispatchPlan) !== orphanSuccessorLineageV2.dispatchPlanDigest
        || orphanSuccessorLineageV2.dispatchPlan.some(lane => lane.requiredCapabilities.some(capability => !orphanAuthorization.allowedCapabilities.includes(capability)))) {
        return undefined;
      }
    }

    const receiptSessionId = input.issue.admission.sessionId;
    if (!receiptSessionId) return undefined;
    const graph = await readGoalClaimGraph(input.request.prisma, {
      organizationId: input.scope.organizationId,
      workspaceId: input.scope.workspaceId,
      goalId: input.scope.goalId,
      goalVersionId: input.scope.goalVersionId,
      sessionId: receiptSessionId,
      actorMembershipId: membershipId,
      jobId: job.id,
      executionRunId: input.lease.executionRunId,
      now: input.now,
    });
    const coverage = graph.goalClaimCoverage;
    if (coverage.state !== "PROJECTED"
      || coverage.goalVersionId !== input.goalVersion.id
      || coverage.goalVersionDigest.toLowerCase() !== input.goalVersion.contractDigest.toLowerCase()
      || !Number.isSafeInteger(coverage.semanticRevision)) return undefined;

    const claimBindings = input.goalContract.acceptanceClaims
      .filter(claim => claim.applicability === "APPLICABLE")
      .map(claim => {
        const matches = graph.claims.filter((item: any) => item.claimKey === claim.claimId);
        if (matches.length !== 1) throw new Error("TRUSTED_CONTINUATION_CLAIM_BINDING_AMBIGUOUS");
        const persisted = matches[0];
        if (persisted.proposition !== claim.proposition
          || canonicalJson(persisted.scope) !== canonicalJson(claim.scope)
          || persisted.required !== claim.required
          || persisted.criticality !== claim.criticality
          || persisted.applicability !== claim.applicability) throw new Error("TRUSTED_CONTINUATION_CLAIM_BINDING_MISMATCH");
        return { contractClaimId: claim.claimId, persistedClaimId: persisted.id };
      });

    const obligationEvidence: Record<string, unknown>[] = [];
    for (const obligation of input.goalContract.proofObligations) {
      const claimBinding = claimBindings.find(binding => binding.contractClaimId === obligation.claimId);
      if (!claimBinding) continue;
      const claimApplicability = graph.claimEvidenceApplicability.find((item: any) => item.claimId === claimBinding.persistedClaimId);
      if (!claimApplicability
        || claimApplicability.applicability !== "REUSABLE"
        || !claimApplicability.obligationIds.includes(obligation.obligationId)
        || claimApplicability.evidenceIds.length !== 1) continue;
      const verifications = graph.verifications
        .filter((item: any) => item.claimId === claimBinding.persistedClaimId)
        .sort((left: any, right: any) => Date.parse(right.evaluatedAt) - Date.parse(left.evaluatedAt));
      const latest = verifications[0];
      if (!latest
        || verifications.filter((item: any) => item.evaluatedAt === latest.evaluatedAt).length !== 1
        || latest.epistemicState !== "SUPPORTED"
        || latest.fresh !== true
        || latest.complete !== true
        || !latest.obligationIds.includes(obligation.obligationId)
        || latest.evidenceItemIds.length !== 1
        || latest.evidenceItemIds[0] !== claimApplicability.evidenceIds[0]) continue;
      const evidence = graph.evidenceItems.find((item: any) => item.id === latest.evidenceItemIds[0]);
      if (!evidence || !/^[a-f0-9]{64}$/iu.test(evidence.payloadDigest)) continue;
      obligationEvidence.push({
        obligationId: obligation.obligationId,
        contractClaimId: obligation.claimId,
        persistedClaimId: claimBinding.persistedClaimId,
        evidenceItemId: evidence.id,
        evidenceDigest: evidence.payloadDigest.toLowerCase(),
        verificationId: latest.id,
        verificationClaimId: latest.claimId,
        verificationEvidenceItemIds: [...latest.evidenceItemIds],
        verificationObligationIds: [...latest.obligationIds],
        verificationDigest: digest(canonicalJson(latest)),
        latestForClaim: true,
        applicability: {
          applicability: claimApplicability.applicability,
          reasons: [...claimApplicability.reasons],
          contentDigest: claimApplicability.contentDigest,
        },
      });
    }

    const activeCapabilities = REGISTERED_CAPABILITY_IDS.filter(capability => evaluateCapabilityPolicyV2(input.capabilityPolicy, {
      capabilityId: capability,
      workspaceId: input.controlSession.workspaceId,
      sessionId: input.controlSession.id,
      deviceId: input.controlSession.deviceId,
      repositoryId: input.controlSession.repositoryId,
      goalRef: input.capabilityPolicy.activeGoalRef,
      authorityRevision: input.controlSession.authorityRevision,
    }, input.now).allowed);
    const successorAuthorization = successorLineageV1
      ? readGoalContinuationSuccessorAuthorizationFromGoalContractV1(input.goalVersion.contractPayload, 2)
      : null;
    const orphanAuthorization = orphanSuccessorLineageV2
      ? readGoalContinuationOrphanAuthorizationFromGoalContractV2(input.goalVersion.contractPayload, 2)
      : null;
    const allowedCapabilities = successorAuthorization
      ? activeCapabilities.filter(capability => successorAuthorization.allowedCapabilities.includes(capability))
      : orphanAuthorization
        ? activeCapabilities.filter(capability => orphanAuthorization.allowedCapabilities.includes(capability))
        : activeCapabilities;
    const boundary = createTypedExecutionBoundaryV1({
      goal: {
        goalId: input.scope.goalId,
        goalVersionId: input.goalVersion.id,
        goalVersionDigest: input.goalVersion.contractDigest,
        contractSchemaVersion: input.goalVersion.contractSchemaVersion,
        contractPayload: input.goalVersion.contractPayload,
      },
      intent,
      admissionInput: input.executionRequest,
      admission: admitExecutionRequest(input.executionRequest),
      execution: {
        executionClass: "WRITER",
        reviewDepth: "STANDARD",
        deliverable: input.action,
        sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL",
        mutationAllowed: true,
        materialActionAllowed: false,
      },
    });
    const compilerInput = {
      boundary,
      goalVersion: {
        goalId: input.scope.goalId,
        goalVersionId: input.goalVersion.id,
        contractDigest: input.goalVersion.contractDigest.toLowerCase(),
        contractSchemaVersion: input.goalVersion.contractSchemaVersion,
      },
      repositoryIdentity: {
        repositoryId: input.repositoryBinding.repositoryId,
        repositoryBindingId: input.repositoryBinding.id,
        expectedHead: input.lease.expectedHead,
      },
      contractPayload: input.goalVersion.contractPayload,
      coverageIdentity: {
        goalVersionId: coverage.goalVersionId,
        goalVersionDigest: coverage.goalVersionDigest,
        semanticRevision: coverage.semanticRevision,
      },
      coverage: coverage.projection,
      claimBindings,
      obligationEvidence,
      repairableClaimIds: [],
      authority: {
        valid: input.controlSession.status === "ACTIVE"
          && input.controlSession.currentGoalRepoBindingId === input.repositoryBinding.id,
        authorityRevision: input.controlSession.authorityRevision,
        sourceWriterId: input.lease.leaseId,
        allowedScope: [...input.scope.allowedRelativePaths],
        allowedCapabilities,
        materialOperation: null,
      },
      sourceReadbackV1: {
        contractVersion: 1 as const,
        source: "CLOUD_GOAL_CLAIM_GRAPH" as const,
        observedAt: new Date(input.now).toISOString(),
        organizationId: input.scope.organizationId,
        workspaceId: input.scope.workspaceId,
        sessionId: receiptSessionId,
        deviceId: input.controlSession.deviceId,
        repositoryId: input.repositoryBinding.repositoryId,
        goalId: input.scope.goalId,
        goalVersionId: input.goalVersion.id,
        goalVersionDigest: input.goalVersion.contractDigest.toLowerCase(),
        repositoryBindingId: input.repositoryBinding.id,
        executionJobId: job.id,
        executionRunId: input.lease.executionRunId,
        writerLeaseId: input.lease.leaseId,
        authorityRevision: input.controlSession.authorityRevision,
      },
      ...(successorLineageV1 ? { successorV1: successorLineageV1 } : {}),
      ...(orphanSuccessorLineageV2 ? { orphanSuccessorV2: orphanSuccessorLineageV2 } : {}),
    };
    const payload = canonicalJson(compilerInput);
    const payloadBytes = Buffer.from(payload, "utf8");
    if (payloadBytes.length > 1_048_576) return undefined;
    const result = {
      goalDagCompilerInput: { contractVersion: 1 as const, payloadDigest: digest(payload), payloadBase64: payloadBytes.toString("base64") },
      ...(successorLineageV1 ? {
        successorLineageV1: {
          contractVersion: 1 as const,
          payloadDigest: digest(canonicalJson(successorLineageV1)),
          payloadBase64: Buffer.from(canonicalJson(successorLineageV1), "utf8").toString("base64"),
        },
      } : {}),
      ...(orphanSuccessorLineageV2 ? {
        orphanSuccessorLineageV2: {
          contractVersion: 1 as const,
          payloadDigest: digest(canonicalJson(orphanSuccessorLineageV2)),
          payloadBase64: Buffer.from(canonicalJson(orphanSuccessorLineageV2), "utf8").toString("base64"),
        },
      } : {}),
    };
    return result;
  } catch {
    return undefined;
  }
}

function requireAdmissionIssue(
  value: WriterLeaseLedgerEvent | null,
  organizationId: string,
  requestId: string,
): WriterLeaseLedgerEvent & { admission: NonNullable<WriterLeaseLedgerEvent["admission"]> } {
  if (
    !value
    || value.action !== "WRITER_LEASE_ISSUED"
    || value.organizationId !== organizationId
    || typeof value.actorUserId !== "string"
    || !value.admission
    || value.admission.requestId !== requestId
  ) fail("EXECUTION_ADMISSION_RECEIPT_NOT_FOUND", "a matching authenticated execution admission receipt is required", 404);
  return value as WriterLeaseLedgerEvent & { admission: NonNullable<WriterLeaseLedgerEvent["admission"]> };
}

/**
 * Projects persisted Cloud authority into the existing request-recognition
 * shape. It does not add authority to the bridge or accept action/authority
 * claims from the caller.
 */
export async function projectTrustedExecutionIntent(
  input: ProjectTrustedExecutionIntentInput,
): Promise<TrustedExecutionIntentProjection> {
  if (!UUID.test(input.organizationId)
    || !UUID.test(input.actorUserId)
    || !SAFE_REQUEST_ID.test(input.admissionRequestId)) {
    fail("TRUSTED_EXECUTION_INTENT_INPUT_INVALID", "execution intent identity is invalid", 400);
  }
  if (!Array.isArray(input.requestedPaths) || input.requestedPaths.length === 0 || input.requestedPaths.length > MAX_REQUESTED_PATHS) {
    fail("TRUSTED_EXECUTION_INTENT_SCOPE_INVALID", "requested execution paths exceed the bounded request scope", 400);
  }
  if (!input.writerLeaseCustody.findAdmissionIssue) {
    fail("RUNTIME_NOT_READY", "writer lease admission receipt readback is unavailable", 503);
  }

  const issue = requireAdmissionIssue(
    await input.writerLeaseCustody.findAdmissionIssue({ organizationId: input.organizationId, requestId: input.admissionRequestId }),
    input.organizationId,
    input.admissionRequestId,
  );
  const receipt = issue.admission;
  const lease = issue.lease;
  if (issue.actorUserId !== input.actorUserId) {
    fail("EXECUTION_ADMISSION_ACTOR_MISMATCH", "the authenticated user does not own this execution admission", 403);
  }
  if (
    !UUID.test(receipt.scopeApprovalId)
    || !/^[a-f0-9]{64}$/u.test(receipt.requestDigest)
    || !/^[a-f0-9]{64}$/u.test(receipt.scopeDigest)
    || issue.workspaceId.length === 0
    || issue.repositoryBindingId !== lease.repositoryBindingId
    || receipt.scopeDigest !== lease.scopeDigest
  ) fail("EXECUTION_ADMISSION_RECEIPT_INVALID", "execution admission receipt is not bound to its issued lease", 500);

  const tx: any = input.prisma;
  const scope = await tx.executionScopeApprovalVersion.findUnique({ where: { id: receipt.scopeApprovalId } });
  if (!scope) fail("EXECUTION_SCOPE_APPROVAL_NOT_FOUND", "the approved execution scope referenced by admission is unavailable", 409);

  // SUPERSEDED is allowed here: admission required ACTIVE when this receipt
  // was issued. Supersession alone does not revoke an already issued lease.
  if (scope.status !== "ACTIVE" && scope.status !== "SUPERSEDED") {
    fail("EXECUTION_SCOPE_APPROVAL_INVALID", "the referenced execution scope has an invalid lifecycle state", 409);
  }
  if (
    scope.id !== receipt.scopeApprovalId
    || scope.organizationId !== input.organizationId
    || scope.workspaceId !== issue.workspaceId
    || scope.repositoryBindingId !== issue.repositoryBindingId
    || scope.scopeDigest !== receipt.scopeDigest
    || scope.scopeDigest !== lease.scopeDigest
    || !UUID.test(scope.goalId)
    || !UUID.test(scope.goalVersionId)
    || !UUID.test(scope.repositoryBindingId)
    || !UUID.test(scope.approvedByUserId)
    || typeof scope.planVersionId !== "string"
    || !Number.isSafeInteger(scope.scopeVersion)
    || scope.scopeVersion < 1
  ) fail("EXECUTION_SCOPE_APPROVAL_BINDING_MISMATCH", "approved scope identity does not match the admission receipt and lease", 409);

  let approvedPaths: string[];
  let canonicalPlan: { bytes: string; payload: Record<string, unknown> };
  try {
    approvedPaths = canonicalizeApprovedRelativePaths(scope.allowedRelativePaths);
    canonicalPlan = canonicalizeExecutionPlanPayload(scope.planPayload);
  } catch {
    fail("EXECUTION_SCOPE_APPROVAL_INTEGRITY_FAILURE", "approved scope content is not canonicalizable", 500);
  }
  if (
    JSON.stringify(approvedPaths) !== JSON.stringify(scope.allowedRelativePaths)
    || executionPlanDigest(canonicalPlan.bytes) !== scope.planDigest
    || executionScopeDigest({
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      goalId: scope.goalId,
      goalVersionId: scope.goalVersionId,
      repositoryBindingId: scope.repositoryBindingId,
      planVersionId: scope.planVersionId,
      planDigest: scope.planDigest,
      scopeVersion: scope.scopeVersion,
      allowedRelativePaths: approvedPaths,
    }) !== scope.scopeDigest
  ) fail("EXECUTION_SCOPE_APPROVAL_INTEGRITY_FAILURE", "approved scope digest does not match its persisted content", 500);

  if (JSON.stringify(approvedPaths) !== JSON.stringify(lease.allowedRelativePaths)) {
    fail("EXECUTION_LEASE_SCOPE_MISMATCH", "issued lease paths do not exactly project the approved scope", 409);
  }

  const requestedPaths = canonicalizeApprovedRelativePaths(input.requestedPaths);
  if (requestedPaths.length !== input.requestedPaths.length) {
    fail("TRUSTED_EXECUTION_INTENT_SCOPE_INVALID", "requested execution paths contain duplicate canonical paths", 400);
  }
  const requestsUnapprovedPath = issue.replacement
    ? requestedPaths.some(path => !approvedPaths.includes(path))
    : requestedPaths.some(path =>
      !approvedPaths.some(approved => isRelativePathWithinAllowedPath(path, approved))
      || !lease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)));
  if (requestsUnapprovedPath) {
    fail("EXECUTION_SCOPE_EXPANSION_REQUIRED", "requested execution paths exceed the human-approved writer scope", 409);
  }

  const custody = await readWriterLeaseCustody(input.writerLeaseCustody, {
    organizationId: input.organizationId,
    workspaceId: issue.workspaceId,
    repositoryBindingId: issue.repositoryBindingId,
  }, input.now ?? Date.now());
  if (
    custody.resolutionStatus !== "ACTIVE"
    || custody.writerAuthority !== "ACTIVE"
    || !custody.lease
    || custody.lease.leaseId !== lease.leaseId
    || custody.lease.executionRunId !== lease.executionRunId
    || custody.lease.scopeDigest !== receipt.scopeDigest
    || custody.lease.fencingToken !== lease.fencingToken
    || custody.lease.epoch !== lease.epoch
  ) fail("WRITER_LEASE_NOT_CURRENT", "the admitted writer lease is expired, fenced, released, or superseded", 409);

  let action: string;
  let operationClass: string | undefined;
  let directiveIntent: TrustedDirectiveIntentV2 | undefined;
  try {
    if (canonicalPlan.payload.version === 1) {
      action = parseExecutionPlanV1(canonicalPlan.payload).action;
    } else if (canonicalPlan.payload.version === 2) {
      const plan = parseExecutionPlanV2(canonicalPlan.payload);
      action = plan.action;
      operationClass = plan.operationClass;
    } else {
      fail("EXECUTION_PLAN_SEMANTICS_UNAVAILABLE", "the human-approved plan has no supported versioned action semantics", 409);
    }
  } catch {
    fail("EXECUTION_PLAN_SEMANTICS_UNAVAILABLE", "the human-approved plan has no supported versioned action semantics", 409);
  }
  if (operationClass !== undefined && operationClass !== "SOURCE_MUTATION") {
    fail("EXECUTION_PLAN_OPERATION_UNSUPPORTED", "the approved V2 operation class is not supported by this execution slice", 409);
  }

  let continuationAuthority: TrustedDirectiveIntentV2["continuationAuthority"];
  let continuationSource: {
    goalVersion: any;
    goalContract: ReturnType<typeof parseGoalContractV2Payload>;
    controlSession: any;
    repositoryBinding: any;
  } | undefined;
  if (canonicalPlan.payload.version === 2) {
    try {
      const receiptSessionId = issue.admission.sessionId;
      if (!receiptSessionId) throw new Error("TRUSTED_CONTINUATION_SESSION_NOT_BOUND");
      const [goal, goalVersion, repositoryBinding, controlSession] = await Promise.all([
        tx.goal.findUnique({ where: { id: scope.goalId } }),
        tx.goalVersion.findUnique({ where: { id: scope.goalVersionId } }),
        tx.goalRepoBinding.findUnique({ where: { id: scope.repositoryBindingId } }),
        tx.controlSession.findUnique({ where: { id: receiptSessionId } }),
      ]);
      if (goalVersion
        && goal
        && repositoryBinding
        && controlSession
        && goal.status === "ACTIVE"
        && goal.runtimeDisposition == null
        && goal.id === scope.goalId
        && goal.organizationId === scope.organizationId
        && goal.workspaceId === scope.workspaceId
        && goalVersion.id === scope.goalVersionId
        && goalVersion.goalId === scope.goalId
        && goalVersion.organizationId === scope.organizationId
        && goalVersion.workspaceId === scope.workspaceId
        && goalVersion.status === "ACTIVE"
        && goalVersion.contractSchemaVersion === 2
        && typeof goalVersion.contractDigest === "string"
        && /^[a-f0-9]{64}$/iu.test(goalVersion.contractDigest)) {
        if (repositoryBinding.id !== scope.repositoryBindingId
          || repositoryBinding.organizationId !== scope.organizationId
          || repositoryBinding.workspaceId !== scope.workspaceId
          || repositoryBinding.goalId !== scope.goalId
          || repositoryBinding.goalVersionId !== scope.goalVersionId
          || repositoryBinding.id !== issue.repositoryBindingId
          || repositoryBinding.sessionId !== receiptSessionId
          || controlSession.id !== receiptSessionId
          || controlSession.status !== "ACTIVE"
          || controlSession.organizationId !== scope.organizationId
          || controlSession.workspaceId !== scope.workspaceId
          || controlSession.deviceId !== lease.ownerId
          || controlSession.currentGoalRepoBindingId !== repositoryBinding.id
          || controlSession.repositoryId !== repositoryBinding.repositoryId) {
          throw new Error("TRUSTED_CONTINUATION_REPOSITORY_BINDING_NOT_CURRENT");
        }
        const goalContract = parseGoalContractV2Payload(goalVersion.contractPayload);
        const contractDigest = createHash("sha256")
          .update(canonicalGoalVersionBytes(goalContract, goalVersion.contractSchemaVersion))
          .digest("hex");
        if (contractDigest === goalVersion.contractDigest.toLowerCase()
          && goalContract.acceptanceClaims.some(claim => claim.required)
          && scope.approvedByUserId === input.actorUserId
          && scope.approvedAt instanceof Date
          && Number.isFinite(scope.approvedAt.getTime())) {
          continuationAuthority = {
            contractVersion: 1,
            approvedByUserId: scope.approvedByUserId,
            approvedAt: scope.approvedAt.toISOString(),
            goalVersionId: goalVersion.id,
            goalVersionDigest: contractDigest,
            acceptanceCriteria: goalContract.acceptanceClaims.map(claim => ({
              criterionId: claim.claimId,
              required: claim.required,
            })),
          };
          continuationSource = { goalVersion, goalContract, controlSession, repositoryBinding };
        }
      }
    } catch {
      // Existing V2 source mutation remains available, but invalid or missing
      // GoalVersion proof cannot seed Continuation Coordinator authority.
    }
  }

  // Construct the existing recognition input only after all persisted scope,
  // receipt, and live lease checks have succeeded. `verified: true` is the
  // result of these checks; the recognition parser does not establish it.
  const executionRequest = parseExecutionRequestAdmissionInput({
    goal: scope.goalId,
    action,
    scope: requestedPaths,
    source: "USER",
    authority: {
      kind: "USER_DELEGATION",
      authorityRef: scope.id,
      verified: true,
    },
  });
  const recognized = admitExecutionRequest(executionRequest);
  if (recognized.executionRequest !== "YES") {
    fail("EXECUTION_PLAN_ACTION_NOT_RECOGNIZED", "the approved action is not a recognized bounded imperative", 409);
  }

  if (continuationAuthority && continuationSource && input.capabilityPolicyV2) {
    const goalDagProjection = await projectGoalDagCompilerInputV1({
      request: input,
      issue,
      scope,
      lease,
      ...continuationSource,
      executionRequest,
      action,
      capabilityPolicy: input.capabilityPolicyV2,
      now: input.now ?? Date.now(),
    });
    if (goalDagProjection) continuationAuthority = { ...continuationAuthority, ...goalDagProjection };
  }

  if (canonicalPlan.payload.version === 2) {
    const plan = parseExecutionPlanV2(canonicalPlan.payload);
    directiveIntent = {
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      goalId: scope.goalId,
      goalVersionId: scope.goalVersionId,
      planVersionId: scope.planVersionId,
      repositoryBindingId: scope.repositoryBindingId,
      executionRunId: lease.executionRunId,
      writerLeaseId: lease.leaseId,
      scopeApprovalId: scope.id,
      scopeDigest: scope.scopeDigest,
      expectedHead: lease.expectedHead,
      approvedRelativePaths: approvedPaths,
      requestedPaths,
      action: plan.action,
      operationClass: "SOURCE_MUTATION",
      executionRequest,
      ...(continuationAuthority ? { continuationAuthority } : {}),
    };
  }

  return {
    executionRunId: lease.executionRunId,
    writerLeaseId: lease.leaseId,
    scopeApprovalId: scope.id,
    scopeDigest: scope.scopeDigest,
    executionRequest,
    ...(directiveIntent ? { directiveIntent } : {}),
  };
}
