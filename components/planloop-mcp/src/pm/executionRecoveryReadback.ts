import * as z from "zod";

const uuid = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/iu);
const head = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu);
const timestamp = z.string().datetime({ offset: true });
const safeCode = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/u);
const relativePath = z.string().min(1).max(512);
const intentId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const recoveryWriterLeaseSchema = z.object({
  contractVersion: z.literal(1),
  messageType: z.literal("writer.lease"),
  leaseId: uuid,
  ownerId: uuid,
  repositoryBindingId: uuid,
  executionRunId: uuid,
  scopeDigest: digest,
  expectedHead: head,
  allowedRelativePaths: z.array(relativePath).min(1).max(64),
  issuedAt: timestamp,
  expiresAt: timestamp,
  renewBy: timestamp,
  epoch: z.number().int().positive(),
  fencingToken: z.number().int().positive(),
}).strict();

const originalRepositoryObservationSchema = z.object({
  branch: z.string().min(1).max(255),
  head,
  statusDigest: digest,
  worktreeIdentity: z.object({
    pathDigest: digest,
    device: z.string().min(1).max(128),
    inode: z.string().min(1).max(128),
    locationRevision: z.number().int().positive(),
  }).strict(),
}).strict();

export const executionRecoveryReadbackSchema = z.union([
  z.object({
    contractVersion: z.literal(1),
    messageType: z.literal("execution.run.recovery.readback"),
    status: z.literal("RECOVERABLE"),
    observedAt: timestamp,
    identity: z.object({
      organizationId: uuid,
      workspaceId: uuid,
      sessionId: uuid,
      deviceId: uuid,
      membershipId: uuid,
      authorityRevision: z.number().int().positive(),
      sessionStatus: z.literal("ACTIVE"),
    }).strict(),
    binding: z.object({
      goalId: uuid,
      goalVersionId: uuid,
      repositoryId: uuid,
      repositoryBindingId: uuid,
      authorityRevision: z.number().int().positive(),
    }).strict(),
    rootIntentId: intentId,
    job: z.object({
      jobId: uuid,
      intentId,
      intentRevisionId: uuid,
      executionRunId: uuid,
      repositoryId: uuid,
      repositoryBindingId: uuid,
      deviceId: uuid,
      status: z.literal("RUNNING"),
      repositoryObservationId: uuid,
      repositoryObservationDigest: digest,
      repositoryObservationHead: head,
      repositoryObservationBranch: z.string().min(1).max(255),
      writerLeaseId: uuid,
    }).strict(),
    scopeApproval: z.object({
      id: uuid,
      planVersionId: uuid,
      planDigest: digest,
      scopeVersion: z.number().int().positive(),
      scopeDigest: digest,
      allowedRelativePaths: z.array(relativePath).min(1).max(64),
      status: z.literal("ACTIVE"),
    }).strict(),
    admission: z.object({
      contractVersion: z.literal(1),
      messageType: z.literal("execution.admission.result"),
      requestId: uuid,
      executionRunId: uuid,
      engineeringExecutionJobId: uuid,
      writerLease: recoveryWriterLeaseSchema,
      scopeApprovalId: uuid,
      scopeDigest: digest,
      reused: z.literal(true),
    }).strict(),
    originalRepositoryObservation: originalRepositoryObservationSchema.optional(),
    automaticDispatchPaths: z.array(relativePath).max(64).optional(),
    executionAuthority: z.literal(false),
    automaticContinuation: z.literal(false),
    noRunOrLeaseCreated: z.literal(true),
  }).strict(),
  z.object({
    contractVersion: z.literal(1),
    messageType: z.literal("execution.run.dispatched-reconciliation.readback"),
    observedAt: timestamp,
    jobId: uuid,
    executionRunId: uuid,
    goalId: uuid,
    goalVersionId: uuid,
    repositoryId: uuid,
    repositoryBindingId: uuid,
    deviceId: uuid,
    sessionId: uuid,
    authorityRevision: z.number().int().positive(),
    leaseId: uuid,
    leaseEpoch: z.number().int().positive(),
    leaseFencingToken: z.number().int().positive(),
    approvedRelativePath: relativePath,
    expectedHead: head,
    scopeDigest: digest,
    custody: z.object({
      status: z.enum(["FENCE_REQUIRED", "FENCED"]),
      currentEpoch: z.number().int().positive(),
      currentFencingToken: z.number().int().positive(),
      recoveryId: uuid.nullable(),
    }).strict(),
    executionAuthority: z.literal(false),
  }).strict(),
]);
export type ExecutionRecoveryReadback = z.infer<typeof executionRecoveryReadbackSchema>;

export function assertExecutionRecoveryReadbackIdentity(
  value: ExecutionRecoveryReadback,
  input: ExecutionRecoveryReadbackInput,
): void {
  if (value.messageType === "execution.run.recovery.readback") {
    if (value.identity.workspaceId !== input.workspaceId || value.identity.sessionId !== input.sessionId
        || value.job.jobId !== input.jobId || value.job.executionRunId !== input.executionRunId
        || value.binding.repositoryBindingId !== value.job.repositoryBindingId
        || value.binding.repositoryId !== value.job.repositoryId
        || value.binding.authorityRevision !== value.identity.authorityRevision
        || value.job.deviceId !== value.identity.deviceId
        || value.admission.engineeringExecutionJobId !== input.jobId
        || value.admission.executionRunId !== input.executionRunId
        || value.admission.writerLease.leaseId !== value.job.writerLeaseId
        || value.admission.writerLease.executionRunId !== input.executionRunId
        || value.admission.writerLease.ownerId !== value.job.deviceId
        || value.admission.writerLease.repositoryBindingId !== value.job.repositoryBindingId
        || value.admission.scopeApprovalId !== value.scopeApproval.id
        || value.admission.scopeDigest !== value.scopeApproval.scopeDigest
        || value.admission.writerLease.scopeDigest !== value.scopeApproval.scopeDigest
        || JSON.stringify(value.admission.writerLease.allowedRelativePaths) !== JSON.stringify(value.scopeApproval.allowedRelativePaths)) {
      throw new Error("RECOVERY_READBACK_IDENTITY_MISMATCH");
    }
    return;
  }
  if (value.jobId !== input.jobId || value.executionRunId !== input.executionRunId || value.sessionId !== input.sessionId) {
    throw new Error("RECOVERY_READBACK_IDENTITY_MISMATCH");
  }
}

const diagnosticRunInputSchema = z.object({
  authority: z.literal("NOT_PROVEN").optional(),
  executionAuthority: z.literal(false).optional(),
  automaticContinuation: z.literal(false).optional(),
  processTermination: z.literal("NOT_PROVEN").optional(),
  disposition: z.literal("NOT_EVALUATED").optional(),
  job: z.object({
    id: uuid,
    intentId,
    intentRevisionId: uuid,
    goalId: uuid,
    goalVersionId: uuid,
    repositoryBindingId: uuid,
    executionRunId: uuid.nullable(),
    writerLeaseId: uuid.nullable(),
    status: z.string().min(1).max(32),
    terminalAt: timestamp.nullable(),
  }).passthrough(),
  terminalResultPresent: z.boolean(),
  admission: z.object({
    matchingRequestCount: z.number().int().nonnegative().max(4),
    recordMatchesOriginalJob: z.boolean(),
    requestId: z.string().max(256).nullable(),
    requestDigest: digest.nullable(),
    sessionId: uuid.nullable(),
    scopeApprovalId: uuid.nullable(),
    scopeDigest: digest.nullable(),
    originalActorMatchesMembership: z.boolean(),
    issuedLeaseDigest: digest.nullable(),
  }).passthrough().optional(),
  custody: z.object({
    resolutionStatus: z.string().min(1).max(32),
    writerAuthority: z.string().min(1).max(32),
    reason: z.string().max(128).optional(),
    currentEpoch: z.number().int().nonnegative(),
    currentFencingToken: z.number().int().nonnegative(),
    renewalAfterRenewByObserved: z.boolean(),
    matchesJob: z.boolean(),
    matchesOriginalAdmission: z.boolean(),
    recoveryId: uuid.nullable(),
    lease: z.object({
      leaseId: uuid,
      executionRunId: uuid,
      epoch: z.number().int().positive(),
      fencingToken: z.number().int().positive(),
      digest,
      expectedHead: head,
      scopeDigest: digest,
      issuedAt: timestamp,
      renewBy: timestamp,
      expiresAt: timestamp,
    }).strict().nullable(),
  }).passthrough().optional(),
  evidence: z.object({
    dispatchedRunEvidenceClear: z.boolean().nullable().optional(),
    evidenceItemId: uuid.nullable().optional(),
    competingRunningJobId: uuid.nullable().optional(),
    terminalLedgerEventCount: z.number().int().nonnegative().max(256).optional(),
    terminalLedgerEvents: z.array(z.object({
      action: z.string().min(1).max(64),
      leaseId: uuid,
      terminalProofDigest: digest.nullable(),
      executionStatus: z.enum(["completed", "interrupted", "failed", "cancelled"]).nullable(),
      terminalAt: timestamp.nullable(),
    }).strict()).max(16).optional(),
    terminalEventsTruncated: z.boolean().optional(),
  }).passthrough(),
}).passthrough();

const diagnosticEnvelopeSchema = z.object({
  readback: z.unknown().nullable().optional(),
  goalAuthorityReadbackStatus: z.object({
    authority: z.literal("NOT_PROVEN"),
    executionAuthority: z.literal(false),
    failureCode: safeCode,
  }).strict().optional(),
}).passthrough();

export const executionRecoveryDiagnosticSchema = z.object({
  authority: z.literal("NOT_PROVEN"),
  source: z.literal("cloud_control_plane"),
  executionAuthority: z.literal(false),
  automaticContinuation: z.literal(false),
  diagnosticRequestId: uuid.nullable(),
  diagnosticObservedAt: timestamp.nullable(),
  jobId: uuid,
  executionRunId: uuid,
  observedAt: timestamp.nullable(),
  primaryFailureCode: safeCode,
  goalAuthorityFailureCode: safeCode.nullable(),
  staleBindingReason: safeCode.nullable(),
  coverage: z.object({
    jobsTruncated: z.boolean().nullable(),
    writerScope: z.string().max(128).nullable(),
    runningJobsTruncated: z.boolean().nullable(),
    bindingScope: z.string().max(128).nullable(),
  }).strict(),
  matchingRunCount: z.number().int().min(0).max(4),
  run: z.object({
    processTermination: z.literal("NOT_PROVEN"),
    disposition: z.literal("NOT_EVALUATED"),
    job: z.object({
      id: uuid,
      executionRunId: uuid,
      repositoryBindingId: uuid,
      writerLeaseId: uuid.nullable(),
      status: z.string().min(1).max(32),
      terminalAt: timestamp.nullable(),
    }).strict(),
    terminalResultPresent: z.boolean(),
    admission: z.object({
      matchingRequestCount: z.number().int().nonnegative().max(4),
      recordMatchesOriginalJob: z.boolean(),
      requestId: z.string().max(256).nullable(),
      requestDigest: digest.nullable(),
      sessionId: uuid.nullable(),
      scopeApprovalId: uuid.nullable(),
      scopeDigest: digest.nullable(),
      originalActorMatchesMembership: z.boolean(),
      issuedLeaseDigest: digest.nullable(),
    }).strict().nullable(),
    custody: z.object({
      resolutionStatus: z.string().min(1).max(32),
      writerAuthority: z.string().min(1).max(32),
      reason: z.string().max(128).nullable(),
      currentEpoch: z.number().int().nonnegative(),
      currentFencingToken: z.number().int().nonnegative(),
      renewalAfterRenewByObserved: z.boolean(),
      matchesJob: z.boolean(),
      matchesOriginalAdmission: z.boolean(),
      recoveryId: uuid.nullable(),
      lease: z.object({
        leaseId: uuid,
        executionRunId: uuid,
        epoch: z.number().int().positive(),
        fencingToken: z.number().int().positive(),
        digest,
        expectedHead: head,
        scopeDigest: digest,
        issuedAt: timestamp,
        renewBy: timestamp,
        expiresAt: timestamp,
      }).strict().nullable(),
    }).strict().nullable(),
    evidence: z.object({
      dispatchedRunEvidenceClear: z.boolean().nullable(),
      evidenceItemId: uuid.nullable(),
      competingRunningJobId: uuid.nullable(),
      terminalLedgerEventCount: z.number().int().nonnegative().max(256).nullable(),
      terminalLedgerEvents: z.array(z.object({
        action: z.string().min(1).max(64),
        leaseId: uuid,
        terminalProofDigest: digest.nullable(),
        executionStatus: z.enum(["completed", "interrupted", "failed", "cancelled"]).nullable(),
        terminalAt: timestamp.nullable(),
      }).strict()).max(16).nullable(),
      terminalEventsTruncated: z.boolean().nullable(),
    }).strict(),
  }).strict().nullable(),
}).strict();
export type ExecutionRecoveryDiagnostic = z.infer<typeof executionRecoveryDiagnosticSchema>;

export interface ExecutionRecoveryReadbackInput {
  workspaceId: string;
  sessionId: string;
  jobId: string;
  executionRunId: string;
  mode?: "dispatched-reconciliation";
}

export function projectExecutionRecoveryDiagnostic(
  value: unknown,
  input: ExecutionRecoveryReadbackInput,
  primaryFailureCode: string,
): ExecutionRecoveryDiagnostic {
  if (!safeCode.safeParse(primaryFailureCode).success) throw new Error("RECOVERY_PRIMARY_FAILURE_CODE_INVALID");
  const envelope = diagnosticEnvelopeSchema.safeParse(value);
  if (!envelope.success) throw new Error("RECOVERY_DIAGNOSTIC_ENVELOPE_INVALID");
  const readback = record(envelope.data.readback) ? envelope.data.readback : undefined;
  const stale = readback && record(readback.staleBindingDiagnostics) ? readback.staleBindingDiagnostics : undefined;
  const historical = stale && record(stale.historicalRunRecovery) ? stale.historicalRunRecovery : undefined;
  let matchingRuns: z.infer<typeof diagnosticRunInputSchema>[] = [];
  if (historical) {
    const parsedRuns = z.array(diagnosticRunInputSchema).max(4).safeParse(historical.runs);
    if (!parsedRuns.success) throw new Error("RECOVERY_DIAGNOSTIC_RUNS_INVALID");
    matchingRuns = parsedRuns.data.filter(run => run.job.id === input.jobId && run.job.executionRunId === input.executionRunId);
    if (matchingRuns.length > 1) throw new Error("RECOVERY_DIAGNOSTIC_RUN_AMBIGUOUS");
  }
  const matching = matchingRuns[0];
  const readbackReason = readback && typeof readback.reason === "string" && safeCode.safeParse(readback.reason).success
    ? readback.reason
    : null;
  const safeStaleReason = readbackReason ?? (stale && typeof stale.reason === "string" && safeCode.safeParse(stale.reason).success
    ? stale.reason
    : null);
  const safeValue = (object: unknown, key: string): unknown => record(object) ? object[key] : undefined;
  const coverage = stale ? safeValue(stale, "coverage") : undefined;
  const historicalCoverage = historical ? safeValue(historical, "coverage") : undefined;
  const managedAdmission = record(envelope.data.managedRepositoryAdmission) ? envelope.data.managedRepositoryAdmission : undefined;
  const diagnosticRequestId = safeValue(managedAdmission, "requestId");
  const diagnosticObservedAt = safeValue(managedAdmission, "observedAt");
  const safeCoverage = (object: unknown, key: string): boolean | null => typeof safeValue(object, key) === "boolean" ? safeValue(object, key) as boolean : null;
  const safeScope = (object: unknown, key: string): string | null => typeof safeValue(object, key) === "string" ? String(safeValue(object, key)).slice(0, 128) : null;
  const result = {
    authority: "NOT_PROVEN" as const,
    source: "cloud_control_plane" as const,
    executionAuthority: false as const,
    automaticContinuation: false as const,
    diagnosticRequestId: typeof diagnosticRequestId === "string" && uuid.safeParse(diagnosticRequestId).success ? diagnosticRequestId : null,
    diagnosticObservedAt: typeof diagnosticObservedAt === "string" && timestamp.safeParse(diagnosticObservedAt).success ? diagnosticObservedAt : null,
    jobId: input.jobId,
    executionRunId: input.executionRunId,
    observedAt: stale && typeof stale.observedAt === "string" && timestamp.safeParse(stale.observedAt).success ? stale.observedAt : null,
    primaryFailureCode,
    goalAuthorityFailureCode: envelope.data.goalAuthorityReadbackStatus?.failureCode ?? null,
    staleBindingReason: safeStaleReason,
    coverage: {
      jobsTruncated: safeCoverage(coverage, "jobsTruncated"),
      writerScope: safeScope(coverage, "writerScope"),
      runningJobsTruncated: safeCoverage(historicalCoverage, "runningJobsTruncated"),
      bindingScope: safeScope(historicalCoverage, "bindingScope"),
    },
    matchingRunCount: matchingRuns.length,
    run: matching ? {
      processTermination: "NOT_PROVEN" as const,
      disposition: "NOT_EVALUATED" as const,
      job: {
        id: matching.job.id,
        executionRunId: matching.job.executionRunId as string,
        repositoryBindingId: matching.job.repositoryBindingId,
        writerLeaseId: matching.job.writerLeaseId,
        status: matching.job.status,
        terminalAt: matching.job.terminalAt,
      },
      terminalResultPresent: matching.terminalResultPresent,
      admission: matching.admission ? {
        matchingRequestCount: matching.admission.matchingRequestCount,
        recordMatchesOriginalJob: matching.admission.recordMatchesOriginalJob,
        requestId: matching.admission.requestId,
        requestDigest: matching.admission.requestDigest,
        sessionId: matching.admission.sessionId,
        scopeApprovalId: matching.admission.scopeApprovalId,
        scopeDigest: matching.admission.scopeDigest,
        originalActorMatchesMembership: matching.admission.originalActorMatchesMembership,
        issuedLeaseDigest: matching.admission.issuedLeaseDigest,
      } : null,
      custody: matching.custody ? {
        resolutionStatus: matching.custody.resolutionStatus,
        writerAuthority: matching.custody.writerAuthority,
        reason: matching.custody.reason ?? null,
        currentEpoch: matching.custody.currentEpoch,
        currentFencingToken: matching.custody.currentFencingToken,
        renewalAfterRenewByObserved: matching.custody.renewalAfterRenewByObserved,
        matchesJob: matching.custody.matchesJob,
        matchesOriginalAdmission: matching.custody.matchesOriginalAdmission,
        recoveryId: matching.custody.recoveryId,
        lease: matching.custody.lease,
      } : null,
      evidence: {
        dispatchedRunEvidenceClear: matching.evidence.dispatchedRunEvidenceClear ?? null,
        evidenceItemId: matching.evidence.evidenceItemId ?? null,
        competingRunningJobId: matching.evidence.competingRunningJobId ?? null,
        terminalLedgerEventCount: matching.evidence.terminalLedgerEventCount ?? null,
        terminalLedgerEvents: matching.evidence.terminalLedgerEvents ?? null,
        terminalEventsTruncated: matching.evidence.terminalEventsTruncated ?? null,
      },
    } : null,
  };
  return executionRecoveryDiagnosticSchema.parse(result);
}
