import { createHash } from "node:crypto";
import type { SubjectHashRehashRequest, SubjectHashRehashResult } from "./stores/prismaMembershipStore.js";

export const DEFAULT_SUBJECT_HASH_REHASH_MAX_TARGETS = 100;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[0-9a-f]{64}$/i;
const MAX_REF = 256;

export type SubjectHashRehashRunMode = "DRY_RUN" | "EXECUTE";
export type SubjectHashRehashPreviewStatus = "OLD_ONLY_PENDING" | "NEW_ONLY" | "NO_MATCH" | "AMBIGUOUS" | "SAME_USER_DUAL_MATCH" | "COLLISION" | "AUTHORITY_UNRESOLVED";
export interface SubjectHashRehashPreviewResult { status: SubjectHashRehashPreviewStatus; }
export interface SubjectHashRehashRunnerTarget { targetRef: string; targetFingerprint: string; request: SubjectHashRehashRequest; }
export interface SubjectHashRehashRunnerContext { operationId: string; organizationId: string; workspaceId: string; actorRef: string; configRevision: string; maxTargets?: number; mode?: SubjectHashRehashRunMode; }
export interface SubjectHashRehashExecutionApproval { approvalRef: string; operationId: string; planDigest: string; approvedAt: string; expiresAt: string; }
export interface SubjectHashRehashPreviewPlan { readonly mode: "DRY_RUN"; readonly operationId: string; readonly scopeDigest: string; readonly targetDigests: readonly string[]; readonly targetSetDigest: string; readonly statuses: readonly SubjectHashRehashPreviewStatus[]; readonly eligibleCount: number; readonly skippedCount: number; readonly planDigest: string; readonly createdAt: string; }
export interface SubjectHashRehashRunnerReport { readonly mode: SubjectHashRehashRunMode; readonly operationId: string; readonly scopeDigest: string; readonly planDigest: string; readonly eligibleCount: number; readonly updatedCount: number; readonly skippedCount: number; readonly collisionCount: number; readonly casFailureCount: number; readonly authorityFailureCount: number; readonly snapshotRef?: string; readonly rollbackProcedureRef?: string; }
export interface SubjectHashRehashAuthorizationRequest { operationId: string; mode: SubjectHashRehashRunMode; actorRef: string; organizationId: string; workspaceId: string; configRevision: string; targetDigests: readonly string[]; targetSetDigest: string; planDigest: string; approvalRef?: string; }
export interface SubjectHashRehashExecutionCapability { capabilityRef: string; expiresAt: string; }
export interface SubjectHashRehashIdempotencyStore { claim(input: { operationId: string; planDigest: string; actorRef: string; organizationId: string; workspaceId: string }): Promise<"CLAIMED" | "REPLAY" | "CONFLICT">; }
export interface SubjectHashRehashSnapshotSink { create(input: { operationId: string; planDigest: string; scopeDigest: string; organizationId: string; workspaceId: string; targetCount: number; targetDigests: readonly string[]; targetRequests: readonly SubjectHashRehashRequest[]; recoverableMappingRequired: true }): Promise<{ snapshotRef: string; recoverable: boolean; rollbackProcedureRef: string; preparedTargetDigests: readonly string[] }>; }
export interface SubjectHashRehashAuditSink { record(event: { operationId: string; mode: "EXECUTE"; outcome: "COMPLETED" | "FAILED"; scopeDigest: string; planDigest: string; eligibleCount: number; updatedCount: number; skippedCount: number; collisionCount: number; casFailureCount: number; authorityFailureCount: number; snapshotRef?: string; rollbackProcedureRef?: string }): Promise<void>; }
export interface SubjectHashRehashRunnerDependencies {
  previewTarget(request: SubjectHashRehashRequest, targetFingerprint: string): Promise<SubjectHashRehashPreviewResult>;
  executeTarget(request: SubjectHashRehashRequest, actor: Pick<SubjectHashRehashAuthorizationRequest, "operationId" | "actorRef" | "organizationId" | "workspaceId" | "configRevision"> & { capabilityRef: string; targetFingerprint: string }): Promise<SubjectHashRehashResult>;
  authorizePreview(request: SubjectHashRehashAuthorizationRequest): Promise<void> | void;
  authorizeExecute(request: SubjectHashRehashAuthorizationRequest): Promise<SubjectHashRehashExecutionCapability> | SubjectHashRehashExecutionCapability;
  idempotency: SubjectHashRehashIdempotencyStore;
  snapshot: SubjectHashRehashSnapshotSink;
  audit: SubjectHashRehashAuditSink;
  clock?: () => string;
}

export class SubjectHashRehashRunnerError extends Error {
  constructor(readonly code: "RUNNER_INVALID_OPERATION_ID" | "RUNNER_INVALID_SCOPE" | "RUNNER_INVALID_BATCH" | "RUNNER_DUPLICATE_TARGET" | "RUNNER_TARGET_SCOPE_MISMATCH" | "RUNNER_TARGET_FAIL_CLOSED" | "RUNNER_PREVIEW_REQUIRED" | "RUNNER_PREVIEW_STALE" | "RUNNER_EXECUTION_REPLAY" | "RUNNER_SNAPSHOT_REQUIRED" | "RUNNER_COLLISION" | "RUNNER_CAS_FAILURE" | "RUNNER_AUTHORITY_FAILURE" | "RUNNER_CONCURRENT_STATE" | "RUNNER_AUDIT_FAILURE" | "RUNNER_UNEXPECTED_STATE", readonly partialReport?: SubjectHashRehashRunnerReport) { super(code); this.name = "SubjectHashRehashRunnerError"; }
}

function opaque(value: string): string { if (typeof value !== "string" || value.length === 0 || value.length > MAX_REF || /\s/.test(value)) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_SCOPE"); return value; }
function digest(value: unknown): string { return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex"); }
function requiredDigest(value: string): string { if (typeof value !== "string" || !DIGEST.test(value)) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_SCOPE"); return value.toLowerCase(); }
function targetDigest(target: SubjectHashRehashRunnerTarget): string { return digest({ targetRef: target.targetRef, targetFingerprint: target.targetFingerprint }); }
function scopeDigest(context: Required<SubjectHashRehashRunnerContext>): string { return digest({ version: 1, operationId: context.operationId, organizationId: context.organizationId, workspaceId: context.workspaceId, actorRef: context.actorRef, configRevision: context.configRevision, maxTargets: context.maxTargets }); }
function targetSetDigest(values: readonly string[]): string { return digest([...values].sort()); }
function planDigest(context: Required<SubjectHashRehashRunnerContext>, targets: readonly string[], statuses: readonly SubjectHashRehashPreviewStatus[]): string { return digest({ version: 1, scope: scopeDigest(context), configRevision: context.configRevision, targetDigests: targets, targetSetDigest: targetSetDigest(targets), statuses }); }
function contextOf(input: SubjectHashRehashRunnerContext): Required<SubjectHashRehashRunnerContext> {
  if (!OPERATION_ID.test(input.operationId)) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_OPERATION_ID");
  const organizationId = opaque(input.organizationId), workspaceId = opaque(input.workspaceId), actorRef = opaque(input.actorRef), configRevision = opaque(input.configRevision);
  const maxTargets = input.maxTargets ?? DEFAULT_SUBJECT_HASH_REHASH_MAX_TARGETS;
  if (!Number.isInteger(maxTargets) || maxTargets < 1 || maxTargets > DEFAULT_SUBJECT_HASH_REHASH_MAX_TARGETS) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_BATCH");
  if (input.mode !== undefined && input.mode !== "DRY_RUN" && input.mode !== "EXECUTE") throw new SubjectHashRehashRunnerError("RUNNER_INVALID_SCOPE");
  return { operationId: input.operationId, organizationId, workspaceId, actorRef, configRevision, maxTargets, mode: input.mode ?? "DRY_RUN" };
}
function validateTargets(context: Required<SubjectHashRehashRunnerContext>, targets: readonly SubjectHashRehashRunnerTarget[]): string[] {
  if (targets.length < 1 || targets.length > context.maxTargets) throw new SubjectHashRehashRunnerError("RUNNER_INVALID_BATCH");
  const refs = targets.map((target) => opaque(target.targetRef));
  if (new Set(refs).size !== refs.length) throw new SubjectHashRehashRunnerError("RUNNER_DUPLICATE_TARGET");
  const fingerprints: string[] = [], digests: string[] = [];
  for (const target of targets) {
    fingerprints.push(requiredDigest(target.targetFingerprint));
    if (target.request.operationId !== context.operationId || target.request.workspaceId !== context.workspaceId || target.request.identity.organizationId !== context.organizationId || !target.request.identity.normalizedIssuer || !target.request.identity.subject) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_SCOPE_MISMATCH");
    digests.push(targetDigest(target));
  }
  if (new Set(fingerprints).size !== fingerprints.length || new Set(digests).size !== digests.length) throw new SubjectHashRehashRunnerError("RUNNER_DUPLICATE_TARGET");
  return digests;
}
const knownStatus = (value: unknown): value is SubjectHashRehashPreviewStatus => value === "OLD_ONLY_PENDING" || value === "NEW_ONLY" || value === "NO_MATCH" || value === "AMBIGUOUS" || value === "SAME_USER_DUAL_MATCH" || value === "COLLISION" || value === "AUTHORITY_UNRESOLVED";
function failClosed(status: SubjectHashRehashPreviewStatus): boolean { return status === "AMBIGUOUS" || status === "SAME_USER_DUAL_MATCH" || status === "COLLISION" || status === "AUTHORITY_UNRESOLVED"; }
function summary(statuses: readonly SubjectHashRehashPreviewStatus[]): { eligibleCount: number; skippedCount: number; collisionCount: number; casFailureCount: number; authorityFailureCount: number } { let eligibleCount = 0, skippedCount = 0, collisionCount = 0, casFailureCount = 0, authorityFailureCount = 0; for (const status of statuses) { if (status === "OLD_ONLY_PENDING") eligibleCount += 1; else skippedCount += 1; if (status === "COLLISION") collisionCount += 1; if (status === "AUTHORITY_UNRESOLVED") authorityFailureCount += 1; } return { eligibleCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount }; }
function executionError(error: unknown): SubjectHashRehashRunnerError["code"] { const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : ""; if (code.includes("COLLISION") || code === "P2002") return "RUNNER_COLLISION"; if (code.includes("CAS")) return "RUNNER_CAS_FAILURE"; if (code.includes("AUTHORITY")) return "RUNNER_AUTHORITY_FAILURE"; if (code.includes("AMBIGUOUS") || code.includes("DUAL")) return "RUNNER_TARGET_FAIL_CLOSED"; return "RUNNER_UNEXPECTED_STATE"; }
function future(value: string, now: number, code: SubjectHashRehashRunnerError["code"]): void { const parsed = Date.parse(value); if (!Number.isFinite(parsed) || parsed <= now) throw new SubjectHashRehashRunnerError(code); }

export class SubjectHashRehashRunner {
  constructor(private readonly dependencies: SubjectHashRehashRunnerDependencies) {}
  async run(input: SubjectHashRehashRunnerContext, targets: readonly SubjectHashRehashRunnerTarget[], approval?: SubjectHashRehashExecutionApproval): Promise<{ report: SubjectHashRehashRunnerReport; preview: SubjectHashRehashPreviewPlan }> {
    const context = contextOf(input), targetDigests = validateTargets(context, targets), preview = await this.preview(context, targets, targetDigests);
    const auth: SubjectHashRehashAuthorizationRequest = { operationId: context.operationId, mode: context.mode, actorRef: context.actorRef, organizationId: context.organizationId, workspaceId: context.workspaceId, configRevision: context.configRevision, targetDigests: preview.targetDigests, targetSetDigest: preview.targetSetDigest, planDigest: preview.planDigest };
    if (context.mode === "DRY_RUN") { await this.dependencies.authorizePreview(auth); return { report: this.previewReport(preview), preview }; }
    const now = Date.parse(this.dependencies.clock?.() ?? new Date().toISOString());
    if (!Number.isFinite(now) || !approval || approval.operationId !== context.operationId || !DIGEST.test(approval.planDigest) || approval.planDigest !== preview.planDigest) throw new SubjectHashRehashRunnerError("RUNNER_PREVIEW_REQUIRED");
    opaque(approval.approvalRef); const approvedAt = Date.parse(approval.approvedAt), expiresAt = Date.parse(approval.expiresAt); if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt) || approvedAt > now || approvedAt >= expiresAt) throw new SubjectHashRehashRunnerError("RUNNER_PREVIEW_REQUIRED"); future(approval.expiresAt, now, "RUNNER_PREVIEW_REQUIRED");
    const capability = await this.dependencies.authorizeExecute({ ...auth, approvalRef: approval.approvalRef }); opaque(capability.capabilityRef); future(capability.expiresAt, now, "RUNNER_AUTHORITY_FAILURE");
    const counts = summary(preview.statuses), scope = preview.scopeDigest; let snapshotRef: string | undefined, rollbackProcedureRef: string | undefined;
    if (counts.eligibleCount > 0) {
      const indexes = preview.statuses.map((status, index) => status === "OLD_ONLY_PENDING" ? index : -1).filter((index) => index >= 0), eligibleDigests = indexes.map((index) => preview.targetDigests[index]);
      const snapshot = await this.dependencies.snapshot.create({ operationId: context.operationId, planDigest: preview.planDigest, scopeDigest: scope, organizationId: context.organizationId, workspaceId: context.workspaceId, targetCount: counts.eligibleCount, targetDigests: eligibleDigests, targetRequests: indexes.map((index) => targets[index].request), recoverableMappingRequired: true });
      const prepared = Array.isArray(snapshot.preparedTargetDigests) ? [...snapshot.preparedTargetDigests].sort() : [], expected = [...eligibleDigests].sort();
      if (!snapshot.recoverable || typeof snapshot.snapshotRef !== "string" || !snapshot.snapshotRef || /\s/.test(snapshot.snapshotRef) || snapshot.snapshotRef.length > MAX_REF || typeof snapshot.rollbackProcedureRef !== "string" || !snapshot.rollbackProcedureRef || /\s/.test(snapshot.rollbackProcedureRef) || snapshot.rollbackProcedureRef.length > MAX_REF || prepared.length !== expected.length || prepared.some((value, index) => value !== expected[index])) throw new SubjectHashRehashRunnerError("RUNNER_SNAPSHOT_REQUIRED");
      snapshotRef = snapshot.snapshotRef; rollbackProcedureRef = snapshot.rollbackProcedureRef;
    }
    const claim = await this.dependencies.idempotency.claim({ operationId: context.operationId, planDigest: preview.planDigest, actorRef: context.actorRef, organizationId: context.organizationId, workspaceId: context.workspaceId }); if (claim !== "CLAIMED") throw new SubjectHashRehashRunnerError("RUNNER_EXECUTION_REPLAY");
    let updatedCount = 0, skippedCount = counts.skippedCount, collisionCount = counts.collisionCount, casFailureCount = counts.casFailureCount, authorityFailureCount = counts.authorityFailureCount;
    try {
      for (let index = 0; index < targets.length; index += 1) {
        if (preview.statuses[index] !== "OLD_ONLY_PENDING") continue;
        let result: SubjectHashRehashResult;
        try { result = await this.dependencies.executeTarget(targets[index].request, { operationId: context.operationId, actorRef: context.actorRef, organizationId: context.organizationId, workspaceId: context.workspaceId, configRevision: context.configRevision, capabilityRef: capability.capabilityRef, targetFingerprint: targets[index].targetFingerprint }); }
        catch (error) { const code = executionError(error); if (code === "RUNNER_COLLISION") collisionCount += 1; if (code === "RUNNER_CAS_FAILURE") casFailureCount += 1; if (code === "RUNNER_AUTHORITY_FAILURE") authorityFailureCount += 1; throw new SubjectHashRehashRunnerError(code, this.partial(context, scope, preview.planDigest, counts.eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef)); }
        if (result.status === "OLD_ONLY_REHASHED") updatedCount += 1; else if (result.status === "NEW_ONLY") throw new SubjectHashRehashRunnerError("RUNNER_CONCURRENT_STATE", this.partial(context, scope, preview.planDigest, counts.eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef)); else throw new SubjectHashRehashRunnerError("RUNNER_UNEXPECTED_STATE", this.partial(context, scope, preview.planDigest, counts.eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef));
      }
    } catch (error) {
      const failure = error instanceof SubjectHashRehashRunnerError ? error : new SubjectHashRehashRunnerError("RUNNER_UNEXPECTED_STATE");
      try { await this.dependencies.audit.record({ operationId: context.operationId, mode: "EXECUTE", outcome: "FAILED", scopeDigest: scope, planDigest: preview.planDigest, eligibleCount: counts.eligibleCount, updatedCount: failure.partialReport?.updatedCount ?? updatedCount, skippedCount: failure.partialReport?.skippedCount ?? skippedCount, collisionCount: failure.partialReport?.collisionCount ?? collisionCount, casFailureCount: failure.partialReport?.casFailureCount ?? casFailureCount, authorityFailureCount: failure.partialReport?.authorityFailureCount ?? authorityFailureCount, snapshotRef, rollbackProcedureRef }); } catch { /* preserve original failure */ }
      throw failure;
    }
    const report: SubjectHashRehashRunnerReport = { mode: "EXECUTE", operationId: context.operationId, scopeDigest: scope, planDigest: preview.planDigest, eligibleCount: counts.eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef };
    try { await this.dependencies.audit.record({ ...report, mode: "EXECUTE", outcome: "COMPLETED" }); } catch { throw new SubjectHashRehashRunnerError("RUNNER_AUDIT_FAILURE", report); }
    return { report, preview };
  }
  private async preview(context: Required<SubjectHashRehashRunnerContext>, targets: readonly SubjectHashRehashRunnerTarget[], targetDigests: readonly string[]): Promise<SubjectHashRehashPreviewPlan> { const statuses: SubjectHashRehashPreviewStatus[] = []; for (const target of targets) { const result = await this.dependencies.previewTarget(target.request, target.targetFingerprint); if (!knownStatus(result.status) || failClosed(result.status)) throw new SubjectHashRehashRunnerError("RUNNER_TARGET_FAIL_CLOSED"); statuses.push(result.status); } const counts = summary(statuses), scope = scopeDigest(context); return { mode: "DRY_RUN", operationId: context.operationId, scopeDigest: scope, targetDigests: [...targetDigests], targetSetDigest: targetSetDigest(targetDigests), statuses, eligibleCount: counts.eligibleCount, skippedCount: counts.skippedCount, planDigest: planDigest(context, targetDigests, statuses), createdAt: this.dependencies.clock?.() ?? new Date().toISOString() }; }
  private previewReport(preview: SubjectHashRehashPreviewPlan): SubjectHashRehashRunnerReport { const counts = summary(preview.statuses); return { mode: "DRY_RUN", operationId: preview.operationId, scopeDigest: preview.scopeDigest, planDigest: preview.planDigest, eligibleCount: counts.eligibleCount, updatedCount: 0, skippedCount: counts.skippedCount, collisionCount: counts.collisionCount, casFailureCount: counts.casFailureCount, authorityFailureCount: counts.authorityFailureCount }; }
  private partial(context: Required<SubjectHashRehashRunnerContext>, scopeDigestValue: string, plan: string, eligibleCount: number, updatedCount: number, skippedCount: number, collisionCount: number, casFailureCount: number, authorityFailureCount: number, snapshotRef?: string, rollbackProcedureRef?: string): SubjectHashRehashRunnerReport { return { mode: "EXECUTE", operationId: context.operationId, scopeDigest: scopeDigestValue, planDigest: plan, eligibleCount, updatedCount, skippedCount, collisionCount, casFailureCount, authorityFailureCount, snapshotRef, rollbackProcedureRef }; }
}
