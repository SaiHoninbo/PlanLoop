import { createHash } from "node:crypto";
import {
  engineeringEvidenceApplicabilityDigest,
  engineeringReconciliationDigest,
  type EngineeringEvidenceApplicabilityResult,
  type EngineeringReconciliationResult,
} from "@planloop/shared-contracts";

const TOP_LEVEL_KEYS = new Set([
  "contractVersion", "authority", "source", "observedAt", "freshness", "identity", "goal", "providerThread",
  "repositoryExecutions", "repositoryExecutionCoverage", "executionJob", "repository", "writer", "authorityRevision", "runtime",
  "localObservationAttestation", "localObservation", "evidence", "evidenceCeiling", "reconciliation", "provenance",
  "executionAuthority", "automaticContinuation", "contentDigest",
]);

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid engineering work status field: ${field}`);
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: readonly string[], field: string, requiredKeys: readonly string[] = keys): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`Invalid engineering work status ${field} shape`);
  for (const key of requiredKeys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`Invalid engineering work status ${field}.${key}`);
}
function text(value: unknown, field: string): void { if (typeof value !== "string" || value.trim().length === 0) throw new Error(`Invalid engineering work status field: ${field}`); }
function optionalText(value: unknown, field: string): void { if (value !== null && value !== undefined) text(value, field); }
function timestamp(value: unknown, field: string): void { if (value !== null && value !== undefined && (typeof value !== "string" || !Number.isFinite(Date.parse(value)))) throw new Error(`Invalid engineering work status timestamp: ${field}`); }
function positive(value: unknown, field: string): void { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid engineering work status field: ${field}`); }
function booleanValue(value: unknown, field: string): void { if (typeof value !== "boolean") throw new Error(`Invalid engineering work status field: ${field}`); }

function executionTuple(item: Record<string, unknown>, field: string, repository: boolean, observedMs: number): void {
  exact(item, repository
    ? ["goalId", "goalRef", "goalRepoBindingId", "providerGoalId", "providerThreadBindingId", "providerThreadId", "reusable", "objective", "executionState", "observedAt", "expiresAt", "terminalDisposition", "terminalAt"]
    : ["providerGoalId", "providerThreadId", "reusable", "objective", "executionState", "observedAt", "expiresAt", "terminalDisposition", "terminalAt"], field);
  if (!["ACTIVE_ATTESTED", "TERMINAL", "BOUND_NOT_PROVEN"].includes(String(item.executionState))) throw new Error(`Invalid engineering work status ${field}.executionState`);
  booleanValue(item.reusable, `${field}.reusable`);
  for (const key of ["objective", "observedAt", "expiresAt", "terminalDisposition", "terminalAt"]) optionalText(item[key], `${field}.${key}`);
  timestamp(item.observedAt, `${field}.observedAt`); timestamp(item.expiresAt, `${field}.expiresAt`); timestamp(item.terminalAt, `${field}.terminalAt`);
  if (item.observedAt && item.expiresAt && Date.parse(String(item.observedAt)) > Date.parse(String(item.expiresAt))) throw new Error(`Invalid engineering work status ${field} timestamp order`);
  if (item.executionState === "ACTIVE_ATTESTED" && (typeof item.observedAt !== "string" || typeof item.expiresAt !== "string" || Date.parse(item.observedAt) > observedMs || observedMs >= Date.parse(item.expiresAt) || item.terminalDisposition !== null || item.terminalAt !== null)) throw new Error(`Invalid engineering work status ${field} active tuple`);
  if (item.executionState === "TERMINAL" && (typeof item.terminalDisposition !== "string" || typeof item.terminalAt !== "string" || Date.parse(item.terminalAt) > observedMs)) throw new Error(`Invalid engineering work status ${field} terminal tuple`);
  if (item.executionState === "BOUND_NOT_PROVEN" && (item.terminalDisposition !== null || item.terminalAt !== null)) throw new Error(`Invalid engineering work status ${field} unproven tuple`);
}

/** Strict parser for the readonly Cloud engineering work-status projection. */
export function parseEngineeringWorkStatusReadback(input: unknown): Record<string, unknown> {
  const result = record(input, "readback");
  exact(result, [...TOP_LEVEL_KEYS], "readback", [...TOP_LEVEL_KEYS].filter(key => key !== "executionJob"));
  if (result.contractVersion !== 1 || result.authority !== "CLOUD_AUTHORITATIVE" || result.source !== "CLOUD_CONTROL_PLANE") throw new Error("Invalid engineering work status authority");
  text(result.observedAt, "observedAt"); timestamp(result.observedAt, "observedAt");
  const observedMs = Date.parse(String(result.observedAt));
  if (!["FRESH", "PARTIAL", "STALE", "UNAVAILABLE", "AMBIGUOUS", "NOT_PROVEN"].includes(String(result.freshness))) throw new Error("Invalid engineering work status freshness");
  const identity = record(result.identity, "identity"); exact(identity, ["organizationId", "workspaceId", "sessionId", "deviceId", "membershipId", "authorityRevision", "sessionStatus"], "identity");
  for (const key of ["organizationId", "workspaceId", "sessionId", "deviceId"]) text(identity[key], `identity.${key}`);
  optionalText(identity.membershipId, "identity.membershipId"); positive(identity.authorityRevision, "identity.authorityRevision");
  if (!["ACTIVE", "CLOSED"].includes(String(identity.sessionStatus))) throw new Error("Invalid engineering work status identity.sessionStatus");
  const goal = record(result.goal, "goal"); exact(goal, ["goalId", "goalRef", "goalVersionId", "goalVersion", "intentId", "intentRevision", "intentRevisionId", "intentState", "frozenScopeDigest", "terminal"], "goal");
  for (const key of ["intentId", "intentRevisionId", "intentState"]) text(goal[key], `goal.${key}`);
  positive(goal.intentRevision, "goal.intentRevision"); optionalText(goal.goalId, "goal.goalId"); optionalText(goal.goalRef, "goal.goalRef"); optionalText(goal.goalVersionId, "goal.goalVersionId"); optionalText(goal.frozenScopeDigest, "goal.frozenScopeDigest");
  if (goal.goalVersion !== null && goal.goalVersion !== undefined) positive(goal.goalVersion, "goal.goalVersion"); if (goal.terminal !== null && goal.terminal !== undefined) booleanValue(goal.terminal, "goal.terminal");
  if (result.providerThread !== null) { const provider = record(result.providerThread, "providerThread"); text(provider.providerGoalId, "providerThread.providerGoalId"); text(provider.providerThreadId, "providerThread.providerThreadId"); executionTuple(provider, "providerThread", false, observedMs); }
  if (!Array.isArray(result.repositoryExecutions)) throw new Error("Invalid engineering work status repositoryExecutions");
  for (const [index, raw] of result.repositoryExecutions.entries()) { const item = record(raw, `repositoryExecutions[${index}]`); for (const key of ["goalId", "goalRef", "goalRepoBindingId", "providerGoalId", "providerThreadBindingId", "providerThreadId"]) text(item[key], `repositoryExecutions[${index}].${key}`); executionTuple(item, `repositoryExecutions[${index}]`, true, observedMs); }
  if (result.executionJob !== undefined && result.executionJob !== null) {
    const job = record(result.executionJob, "executionJob");
    exact(job, ["jobId", "status", "executionRunId", "deviceId", "repositoryId", "repositoryBindingId", "repositoryObservation", "writerLeaseId", "createdAt", "claimedAt", "startedAt", "terminalAt", "terminalResult"], "executionJob");
    for (const key of ["jobId", "deviceId", "repositoryId", "repositoryBindingId"]) text(job[key], `executionJob.${key}`);
    if (!["PENDING", "CLAIMED", "RUNNING", "COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].includes(String(job.status))) throw new Error("Invalid engineering work status executionJob.status");
    optionalText(job.executionRunId, "executionJob.executionRunId"); optionalText(job.writerLeaseId, "executionJob.writerLeaseId");
    timestamp(job.createdAt, "executionJob.createdAt"); timestamp(job.claimedAt, "executionJob.claimedAt"); timestamp(job.startedAt, "executionJob.startedAt"); timestamp(job.terminalAt, "executionJob.terminalAt");
    const observation = job.repositoryObservation;
    if (observation !== null) {
      const item = record(observation, "executionJob.repositoryObservation"); exact(item, ["observationId", "digest", "head", "branch"], "executionJob.repositoryObservation");
      text(item.observationId, "executionJob.repositoryObservation.observationId"); text(item.branch, "executionJob.repositoryObservation.branch");
      if (typeof item.digest !== "string" || !/^[a-f0-9]{64}$/iu.test(item.digest) || typeof item.head !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(item.head)) throw new Error("Invalid engineering work status executionJob.repositoryObservation proof");
    }
    const terminal = job.terminalResult;
    const isTerminal = ["COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].includes(String(job.status));
    if (isTerminal !== (terminal !== null)) throw new Error("Invalid engineering work status executionJob terminal state");
    if (terminal !== null) {
      const item = record(terminal, "executionJob.terminalResult");
      const terminalResultKeys = ["jobId", "executionRunId", "deviceId", "repositoryId", "repositoryBindingId", "status", "finalHead", "changedPaths", "changedPathsDigest", "testSummary", "buildSummary", "failureReason", "terminalProofDigest", "candidateContentDigest", "evidenceReference", "terminalAt"];
      exact(item, terminalResultKeys, "executionJob.terminalResult", terminalResultKeys.filter(key => key !== "candidateContentDigest"));
      for (const key of ["jobId", "executionRunId", "deviceId", "repositoryId", "repositoryBindingId", "status", "evidenceReference"]) text(item[key], `executionJob.terminalResult.${key}`);
      if (item.jobId !== job.jobId || item.executionRunId !== job.executionRunId || item.deviceId !== job.deviceId || item.repositoryId !== job.repositoryId || item.repositoryBindingId !== job.repositoryBindingId || item.status !== job.status) throw new Error("Invalid engineering work status executionJob terminal identity");
      if (typeof item.finalHead !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(item.finalHead)) throw new Error("Invalid engineering work status executionJob final HEAD");
      for (const key of ["changedPathsDigest", "terminalProofDigest"]) if (typeof item[key] !== "string" || !/^[a-f0-9]{64}$/iu.test(item[key])) throw new Error(`Invalid engineering work status executionJob.${key}`);
      optionalText(item.candidateContentDigest, "executionJob.terminalResult.candidateContentDigest");
      if (item.candidateContentDigest !== null && item.candidateContentDigest !== undefined
        && (typeof item.candidateContentDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(item.candidateContentDigest))) {
        throw new Error("Invalid engineering work status executionJob.terminalResult.candidateContentDigest");
      }
      for (const key of ["testSummary", "buildSummary", "failureReason"]) optionalText(item[key], `executionJob.terminalResult.${key}`);
      if (item.changedPaths !== null && (!Array.isArray(item.changedPaths) || item.changedPaths.some(path => typeof path !== "string"))) throw new Error("Invalid engineering work status executionJob changed paths");
      timestamp(item.terminalAt, "executionJob.terminalResult.terminalAt");
      if (item.terminalAt !== job.terminalAt) throw new Error("Invalid engineering work status executionJob terminal timestamp");
    }
    if (["RUNNING", "COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].includes(String(job.status)) && (typeof job.executionRunId !== "string" || typeof job.writerLeaseId !== "string" || job.repositoryObservation === null || typeof job.startedAt !== "string")) throw new Error("Invalid engineering work status executionJob admission chain");
  }
  const coverage = record(result.repositoryExecutionCoverage, "repositoryExecutionCoverage"); exact(coverage, ["completeness", "returnedCount", "truncated"], "repositoryExecutionCoverage");
  if (!["COMPLETE", "PARTIAL"].includes(String(coverage.completeness)) || typeof coverage.returnedCount !== "number" || !Number.isSafeInteger(coverage.returnedCount) || coverage.returnedCount < 0 || coverage.returnedCount !== result.repositoryExecutions.length || typeof coverage.truncated !== "boolean" || (coverage.completeness === "COMPLETE" && coverage.truncated) || (coverage.truncated && coverage.completeness !== "PARTIAL")) throw new Error("Invalid engineering work status execution coverage");
  const repository = record(result.repository, "repository"); exact(repository, ["repositoryId", "repositoryBindingId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "currentBranch", "currentHead", "currentStatusDigest"], "repository");
  for (const key of ["repositoryId", "repositoryBindingId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "currentBranch", "currentHead", "currentStatusDigest"]) optionalText(repository[key], `repository.${key}`);
  const writer = record(result.writer, "writer"); exact(writer, ["status", "writerAuthority", "leaseId", "epoch", "fencingToken", "expiresAt", "reason"], "writer");
  if (!["ACTIVE", "EXPIRED", "SUPERSEDED", "FENCED", "NOT_FOUND", "UNPROVEN"].includes(String(writer.status)) || !["ACTIVE", "RELEASED", "UNPROVEN"].includes(String(writer.writerAuthority))) throw new Error("Invalid engineering work status writer state");
  optionalText(writer.leaseId, "writer.leaseId"); optionalText(writer.expiresAt, "writer.expiresAt"); if (writer.epoch !== null && writer.epoch !== undefined) positive(writer.epoch, "writer.epoch"); if (writer.fencingToken !== null && writer.fencingToken !== undefined) positive(writer.fencingToken, "writer.fencingToken"); text(writer.reason, "writer.reason"); timestamp(writer.expiresAt, "writer.expiresAt");
  const authorityRevision = record(result.authorityRevision, "authorityRevision"); exact(authorityRevision, ["value", "status", "reason"], "authorityRevision"); positive(authorityRevision.value, "authorityRevision.value"); if (!["MATCH", "MISMATCH", "NOT_PROVEN"].includes(String(authorityRevision.status))) throw new Error("Invalid authority revision status"); text(authorityRevision.reason, "authorityRevision.reason");
  const runtime = record(result.runtime, "runtime"); exact(runtime, ["status", "reason"], "runtime"); if (!["BOUND", "NOT_PROVEN"].includes(String(runtime.status))) throw new Error("Invalid runtime status"); text(runtime.reason, "runtime.reason");
  const attestation = record(result.localObservationAttestation, "localObservationAttestation");
  const attestationKeys = ["status", "requestId", "issuedAt", "reason", "proofVersion"] as const;
  for (const key of Object.keys(attestation)) if (!attestationKeys.includes(key as (typeof attestationKeys)[number])) throw new Error("Invalid engineering work status localObservationAttestation shape");
  for (const key of ["status", "requestId", "issuedAt", "reason"] as const) if (!Object.prototype.hasOwnProperty.call(attestation, key)) throw new Error(`Invalid engineering work status localObservationAttestation.${key}`);
  if (!["ATTESTED", "NOT_PROVEN"].includes(String(attestation.status))) throw new Error("Invalid observation attestation status");
  if (attestation.proofVersion !== undefined && attestation.proofVersion !== null && !["V1", "V2"].includes(String(attestation.proofVersion))) throw new Error("Invalid observation attestation proofVersion");
  optionalText(attestation.requestId, "localObservationAttestation.requestId"); timestamp(attestation.issuedAt, "localObservationAttestation.issuedAt"); text(attestation.reason, "localObservationAttestation.reason");
  const localObservation = result.localObservation === undefined ? { observationId: null, observedAt: null, source: "DESKTOP_READONLY_OBSERVATION", coherence: "NOT_PROVEN", worktreeIdentity: "NOT_PROVEN", goalWorktreeBinding: "NOT_PROVEN", statusDigest: null } : record(result.localObservation, "localObservation");
  exact(localObservation, ["observationId", "observedAt", "source", "coherence", "worktreeIdentity", "goalWorktreeBinding", "statusDigest"], "localObservation"); optionalText(localObservation.observationId, "localObservation.observationId"); optionalText(localObservation.statusDigest, "localObservation.statusDigest"); timestamp(localObservation.observedAt, "localObservation.observedAt"); if (!["DESKTOP_READONLY_OBSERVATION", "DESKTOP_ATTESTED_OBSERVATION"].includes(String(localObservation.source))) throw new Error("Invalid local observation source"); if (!["COHERENT", "PARTIAL", "NOT_PROVEN"].includes(String(localObservation.coherence))) throw new Error("Invalid local observation coherence"); if (!["PROVEN", "PARTIAL", "NOT_PROVEN"].includes(String(localObservation.worktreeIdentity)) || !["PROVEN", "PARTIAL", "NOT_PROVEN"].includes(String(localObservation.goalWorktreeBinding))) throw new Error("Invalid local observation identity");
  const evidence = record(result.evidence, "evidence"); exact(evidence, ["applicability", "reasons", "contentDigest"], "evidence"); if (!["REUSABLE", "STALE", "INAPPLICABLE", "NOT_PROVEN"].includes(String(evidence.applicability)) || !Array.isArray(evidence.reasons) || evidence.reasons.some(reason => typeof reason !== "string") || typeof evidence.contentDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(evidence.contentDigest) || engineeringEvidenceApplicabilityDigest(evidence as unknown as EngineeringEvidenceApplicabilityResult) !== String(evidence.contentDigest).toLowerCase()) throw new Error("Invalid engineering work status evidence");
  const ceiling = record(result.evidenceCeiling, "evidenceCeiling"); exact(ceiling, ["level", "reason"], "evidenceCeiling"); if (!["NO_LOCAL_REPO_CLAIM", "IDENTIFIED_ONLY", "PARTIAL_REPO_EVIDENCE", "FRESH_REPO_EVIDENCE", "VERIFIED_EVIDENCE", "EXECUTION_EVIDENCE"].includes(String(ceiling.level))) throw new Error("Invalid evidence ceiling"); text(ceiling.reason, "evidenceCeiling.reason");
  const reconciliation = record(result.reconciliation, "reconciliation"); exact(reconciliation, ["decision", "reasons", "contentDigest"], "reconciliation"); if (!["CONTINUE_ALLOWED", "RECONCILE_AND_CONTINUE", "PM_DECISION_REQUIRED"].includes(String(reconciliation.decision)) || !Array.isArray(reconciliation.reasons) || reconciliation.reasons.some(reason => typeof reason !== "string") || typeof reconciliation.contentDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(reconciliation.contentDigest) || engineeringReconciliationDigest(reconciliation as unknown as EngineeringReconciliationResult) !== String(reconciliation.contentDigest).toLowerCase()) throw new Error("Invalid engineering work status reconciliation");
  if (!Array.isArray(result.provenance)) throw new Error("Invalid engineering work status provenance"); for (const [index, raw] of result.provenance.entries()) { const item = record(raw, `provenance[${index}]`); exact(item, ["field", "source", "observedAt"], `provenance[${index}]`); text(item.field, `provenance[${index}].field`); text(item.source, `provenance[${index}].source`); timestamp(item.observedAt, `provenance[${index}].observedAt`); }
  booleanValue(result.executionAuthority, "executionAuthority"); booleanValue(result.automaticContinuation, "automaticContinuation");
  if (typeof result.contentDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(result.contentDigest)) throw new Error("Invalid engineering work status contentDigest");
  const { contentDigest: _digest, ...withoutDigest } = result; const expected = createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex"); if (expected !== String(result.contentDigest).toLowerCase()) throw new Error("Engineering work status contentDigest mismatch");
  return result;
}
